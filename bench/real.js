// @ts-check

// Scale benchmark on pinned public repositories.
//
//   node bench/real.js [name ...] [--write]
//
// Clones each repo in bench/repos.json as a bare repository under .cache/bench-repos
// (once), pins HEAD to the listed SHA, and measures: full index time per stage,
// commits/s, peak RSS (kernel high-water mark, includes parse worker threads), DB size
// relative to the repository's object store, an incremental index of the last 100
// first-parent commits, and query latency (p50/p95) over a sample of symbols at HEAD.
// --write stores the report in bench/results/<name>.json as the baseline.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cpus, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  indexRepository,
  openDatabase,
  openReadOnlyDatabase,
  parseConfig,
} from "../packages/core/src/index.js";
import {
  buildLineage,
  getSymbolHistoryPage,
  resolveSymbolAtLocation,
} from "../packages/lineage/src/index.js";
import {
  buildImportGraph,
  classifyChanges,
  computeSuspects,
  getCochangeForSymbol,
  getSuspectsForSymbol,
  importEdgesAtSeq,
  mineCochange,
  runSzz,
} from "../packages/analysis/src/index.js";

const benchDir = dirname(fileURLToPath(import.meta.url));
const rootDir = join(benchDir, "..");
const cacheDir = join(rootDir, ".cache", "bench-repos");
const resultsDir = join(benchDir, "results");

/**
 * @param {string[]} args
 * @param {string} [cwd]
 */
function git(args, cwd) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  }
  return res.stdout.trim();
}

/** @param {string} dir */
function dirSize(dir) {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(p);
    else if (entry.isFile()) total += statSync(p).size;
  }
  return total;
}

/**
 * @param {number[]} values
 * @param {number} p
 */
function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/** @param {number[]} values */
function latency(values) {
  return {
    p50: Number(percentile(values, 0.5).toFixed(3)),
    p95: Number(percentile(values, 0.95).toFixed(3)),
    max: Number(percentile(values, 1).toFixed(3)),
  };
}

/** @param {{ name: string, url: string, sha: string }} repo */
function prepareRepo(repo) {
  const dir = join(cacheDir, `${repo.name}.git`);
  if (!existsSync(dir)) {
    mkdirSync(cacheDir, { recursive: true });
    console.error(`[${repo.name}] cloning ${repo.url} ...`);
    git(["clone", "--quiet", "--bare", repo.url, dir]);
  }
  const has = spawnSync("git", ["cat-file", "-e", `${repo.sha}^{commit}`], {
    cwd: dir,
  });
  if (has.status !== 0) git(["fetch", "--quiet", "origin", repo.sha], dir);
  git(["update-ref", "--no-deref", "HEAD", repo.sha], dir);
  return dir;
}

/**
 * Time a synchronous or async step and record it.
 * @template T
 * @param {Record<string, number>} timings
 * @param {string} name
 * @param {() => T|Promise<T>} fn
 * @returns {Promise<T>}
 */
async function timed(timings, name, fn) {
  const start = performance.now();
  const result = await fn();
  timings[name] = Number((performance.now() - start).toFixed(1));
  console.error(`  ${name}: ${(timings[name] / 1000).toFixed(1)} s`);
  return result;
}

/**
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoDir
 * @param {import("../packages/core/src/config/index.js").StrataConfig} config
 */
async function fullPipeline(db, repoDir, config) {
  /** @type {Record<string, number>} */
  const timings = {};
  const history = await timed(timings, "historyAndSymbols", () =>
    indexRepository(db, repoDir, config),
  );
  await timed(timings, "lineage", () => buildLineage(db, config));
  await timed(timings, "classify", () => classifyChanges(db, config));
  await timed(timings, "cochange", () => mineCochange(db, config));
  await timed(timings, "imports", () => buildImportGraph(db, config));
  const szz = await timed(timings, "szz", () => runSzz(db, repoDir, config));
  await timed(timings, "suspects", () => computeSuspects(db, config));
  return { timings, history, szz };
}

/** @param {{ name: string, kind: string, url: string, sha: string }} repo */
async function benchRepo(repo) {
  const repoDir = prepareRepo(repo);
  const workDir = join(rootDir, ".cache", "bench-work", repo.name);
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  const dbPath = join(workDir, "index.db");
  const config = parseConfig({});

  const totalCommits = Number(git(["rev-list", "--count", "HEAD"], repoDir));
  const fpCommits = Number(
    git(["rev-list", "--count", "--first-parent", "HEAD"], repoDir),
  );
  console.error(
    `[${repo.name}] ${fpCommits} first-parent commits (${totalCommits} total)`,
  );

  // Full index up to 100 first-parent commits before the pinned SHA.
  const baseSha = git(["rev-parse", `${repo.sha}~100`], repoDir);
  git(["update-ref", "--no-deref", "HEAD", baseSha], repoDir);
  const db = openDatabase(dbPath);
  const fullStart = performance.now();
  const full = await fullPipeline(db, repoDir, config);
  const fullMs = performance.now() - fullStart;

  // Incremental: the last 100 first-parent commits.
  git(["update-ref", "--no-deref", "HEAD", repo.sha], repoDir);
  console.error(`[${repo.name}] incremental +100 commits`);
  const incStart = performance.now();
  const inc = await fullPipeline(db, repoDir, config);
  const incMs = performance.now() - incStart;

  /** @param {string} sql */
  const count = (sql) => /** @type {{ n: number }} */ (db.prepare(sql).get()).n;
  const counts = {
    commits: count("SELECT COUNT(*) AS n FROM commits"),
    fileChanges: count("SELECT COUNT(*) AS n FROM file_changes"),
    blobsCached: count("SELECT COUNT(*) AS n FROM blob_symbols"),
    symbols: count("SELECT COUNT(*) AS n FROM symbols"),
    versions: count("SELECT COUNT(*) AS n FROM symbol_versions"),
    lineageEdges: count("SELECT COUNT(*) AS n FROM lineage_edges"),
    importEdges: count("SELECT COUNT(*) AS n FROM import_edges"),
    cochangePairs: count("SELECT COUNT(*) AS n FROM cochange"),
    szzLinks: count("SELECT COUNT(*) AS n FROM szz_links"),
    suspects: count("SELECT COUNT(*) AS n FROM suspects"),
    issues: count("SELECT COUNT(*) AS n FROM index_issues"),
  };
  const issuesByKind = db
    .prepare(
      "SELECT stage, kind, COUNT(*) AS n FROM index_issues GROUP BY stage, kind ORDER BY n DESC",
    )
    .all();
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.close();
  const maxRssMb = process.resourceUsage().maxRSS / 1024;

  // Queries on a read-only connection, as the server uses.
  const ro = openReadOnlyDatabase(dbPath);
  const sample =
    /** @type {Array<{ symbol_id: number, path: string, start_line: number }>} */ (
      ro
        .prepare(
          // Deterministic sample spread over the symbol space, plus the symbols
          // with the longest histories (worst case for history queries).
          `SELECT symbol_id, path, start_line FROM lineage_state
         WHERE symbol_id % 37 = 0 ORDER BY symbol_id LIMIT 150`,
        )
        .all()
    );
  const busiest = /** @type {Array<{ symbol_id: number }>} */ (
    ro
      .prepare(
        "SELECT symbol_id FROM symbol_versions GROUP BY symbol_id ORDER BY COUNT(*) DESC LIMIT 50",
      )
      .all()
  );
  const headSeq = /** @type {{ s: number }} */ (
    ro.prepare("SELECT MAX(seq) AS s FROM commits").get()
  ).s;
  /** @type {Record<string, number[]>} */
  const lat = {
    resolve: [],
    historyPage: [],
    historyPageBusiest: [],
    cochange: [],
    suspects: [],
    dependencies: [],
  };
  /** @param {string} key @param {() => unknown} fn */
  const measure = (key, fn) => {
    const t = performance.now();
    fn();
    lat[key].push(performance.now() - t);
  };
  for (const s of sample) {
    measure("resolve", () =>
      resolveSymbolAtLocation(ro, { path: s.path, line: s.start_line }),
    );
    measure("historyPage", () =>
      getSymbolHistoryPage(ro, s.symbol_id, { limit: 50, order: "desc" }),
    );
    measure("cochange", () =>
      getCochangeForSymbol(ro, s.symbol_id, { limit: 50 }),
    );
    measure("suspects", () => getSuspectsForSymbol(ro, s.symbol_id));
  }
  for (const b of busiest) {
    measure("historyPageBusiest", () =>
      getSymbolHistoryPage(ro, b.symbol_id, { limit: 200, order: "desc" }),
    );
  }
  for (let i = 0; i < 50; i += 1) {
    const seq = Math.max(1, Math.floor((headSeq * (i + 1)) / 50));
    measure("dependencies", () => importEdgesAtSeq(ro, seq, { limit: 200 }));
  }
  ro.close();

  const dbBytes = statSync(dbPath).size;
  const repoBytes = dirSize(join(repoDir, "objects"));
  const report = {
    name: repo.name,
    kind: repo.kind,
    url: repo.url,
    sha: repo.sha,
    measuredAt: new Date().toISOString(),
    machine: {
      cpus: cpus().length,
      cpuModel: cpus()[0]?.model ?? "unknown",
      memoryGb: Number((totalmem() / 1024 ** 3).toFixed(1)),
      node: process.version,
      platform: process.platform,
    },
    history: { firstParentCommits: fpCommits, totalCommits },
    full: {
      commits: full.history.commitCount,
      ms: Number(fullMs.toFixed(1)),
      commitsPerSec: Number(
        (full.history.commitCount / (fullMs / 1000)).toFixed(1),
      ),
      stagesMs: full.timings,
      blobs: full.history.symbolIndex,
      szzFixCommits: full.szz.fixCommitsScanned,
    },
    incremental100: {
      commits: inc.history.commitCount,
      ms: Number(incMs.toFixed(1)),
      stagesMs: inc.timings,
    },
    peakRssMb: Number(maxRssMb.toFixed(1)),
    dbSizeMb: Number((dbBytes / 1024 ** 2).toFixed(1)),
    repoObjectsMb: Number((repoBytes / 1024 ** 2).toFixed(1)),
    dbToRepoRatio: Number((dbBytes / repoBytes).toFixed(2)),
    counts,
    issuesByKind,
    queryMs: Object.fromEntries(
      Object.entries(lat).map(([k, v]) => [k, latency(v)]),
    ),
  };
  return report;
}

const args = process.argv.slice(2);
const write = args.includes("--write");
const names = args.filter((a) => !a.startsWith("--"));
/** @type {{ repos: Array<{ name: string, kind: string, url: string, sha: string }> }} */
const pinned = JSON.parse(readFileSync(join(benchDir, "repos.json"), "utf8"));
const selected = names.length
  ? pinned.repos.filter((r) => names.includes(r.name))
  : pinned.repos;
if (selected.length === 0) {
  console.error(`No pinned repo matches: ${names.join(", ")}`);
  process.exit(2);
}
if (selected.length > 1 || !process.env.STRATA_BENCH_CHILD) {
  // One process per repo, so peak RSS is that repo's alone.
  for (const repo of selected) {
    const child = spawnSync(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        repo.name,
        ...(write ? ["--write"] : []),
      ],
      {
        stdio: "inherit",
        env: { ...process.env, STRATA_BENCH_CHILD: "1" },
      },
    );
    if (child.status !== 0) process.exit(child.status ?? 1);
  }
  process.exit(0);
}
for (const repo of selected) {
  const report = await benchRepo(repo);
  console.log(JSON.stringify(report, null, 2));
  if (write) {
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(
      join(resultsDir, `${repo.name}.json`),
      JSON.stringify(report, null, 2) + "\n",
    );
  }
}
