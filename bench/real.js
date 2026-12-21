// @ts-check

// Scale benchmark on pinned public repositories.
//
//   node bench/real.js [name ...] [--write] [--last=<n>]
//
// Clones each repo in bench/repos.json as a bare repository under .cache/bench-repos
// (once), pins HEAD to the listed SHA, and measures: full index time per stage,
// commits/s, peak RSS (kernel high-water mark, includes parse worker threads), DB size
// relative to the repository's object store, an incremental index of the last 100
// first-parent commits, and query latency (p50/p95) over a sample of symbols at HEAD.
// The incremental index runs in a fresh process, as a later `strata index` does;
// peak RSS is the larger of the two processes'.
// --write stores the report in bench/results/<name>.json as the baseline.
// --last=<n> indexes only the last n first-parent commits (`history.since`), to see
// how time and memory grow with history on a repository too large to index whole;
// only files changed in those commits are indexed. Reports are then never written.

import { spawnSync } from "node:child_process";
import {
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
import { git, pinnedRepos, prepareRepo } from "./repos.js";

const benchDir = dirname(fileURLToPath(import.meta.url));
const rootDir = join(benchDir, "..");
const resultsDir = join(benchDir, "results");

/**
 * Peak RSS of this process since the last `resetPeakRss()`, in MB. On Linux,
 * VmHWM: getrusage's maxrss survives fork and exec, so a child spawned by a large
 * process would report its parent's RSS at spawn time.
 */
function stagePeakRssMb() {
  try {
    const status = readFileSync("/proc/self/status", "utf8");
    const match = /^VmHWM:\s+(\d+) kB/m.exec(status);
    if (match) return Number(match[1]) / 1024;
  } catch {
    // Not Linux.
  }
  return process.resourceUsage().maxRSS / 1024;
}

/** Highest peak of the stages measured so far, which reset the kernel's mark. */
let earlierPeakMb = 0;

/**
 * Start a new peak, so each stage reports its own. Linux resets VmHWM to the
 * current RSS on writing 5 to clear_refs; elsewhere the peak stays cumulative.
 * @returns {boolean} whether the peak was reset
 */
function resetPeakRss() {
  earlierPeakMb = Math.max(earlierPeakMb, stagePeakRssMb());
  try {
    writeFileSync("/proc/self/clear_refs", "5");
    return true;
  } catch {
    return false;
  }
}

/** This process's peak RSS in MB, over every stage. */
function peakRssMb() {
  return Math.max(earlierPeakMb, stagePeakRssMb());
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

/** Peak RSS of each stage of the last pipeline run, in MB (Linux only). */
/** @type {Record<string, number>} */
let stagePeaks = {};

/**
 * Time a synchronous or async step and record it, with its own peak RSS (the
 * stage's high-water mark, which includes memory left over from earlier stages).
 * @template T
 * @param {Record<string, number>} timings
 * @param {string} name
 * @param {() => T|Promise<T>} fn
 * @returns {Promise<T>}
 */
async function timed(timings, name, fn) {
  const reset = resetPeakRss();
  const start = performance.now();
  const result = await fn();
  timings[name] = Number((performance.now() - start).toFixed(1));
  const peak = reset ? Number(stagePeakRssMb().toFixed(1)) : null;
  if (peak !== null) stagePeaks[name] = peak;
  console.error(
    `  ${name}: ${(timings[name] / 1000).toFixed(1)} s` +
      (peak !== null ? `, peak ${peak.toFixed(0)} MB` : ""),
  );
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
  stagePeaks = {};
  const history = await timed(timings, "historyAndSymbols", () =>
    indexRepository(db, repoDir, config),
  );
  const lineage = await timed(timings, "lineage", () =>
    buildLineage(db, config),
  );
  await timed(timings, "classify", () => classifyChanges(db, config));
  await timed(timings, "cochange", () => mineCochange(db, config));
  await timed(timings, "imports", () => buildImportGraph(db, config));
  // SZZ processes at most analysis.szzMaxFixCommits per run; repeat until it has
  // caught up, so "full" means a complete analysis and the incremental run measures
  // only the new commits.
  const szz = await timed(timings, "szz", async () => {
    let total = { fixCommitsScanned: 0, linksCreated: 0, runs: 0 };
    for (;;) {
      const run = await runSzz(db, repoDir, config);
      total = {
        fixCommitsScanned: total.fixCommitsScanned + run.fixCommitsScanned,
        linksCreated: total.linksCreated + run.linksCreated,
        runs: total.runs + 1,
      };
      if (run.remainingCommits === 0 || run.fixCommitsScanned === 0)
        return total;
    }
  });
  await timed(timings, "suspects", () => computeSuspects(db, config));
  // As analyzeRepository (and so `strata index`) ends: refresh the planner's
  // statistics once every table is filled. Without it, the next run's symbol
  // pass re-analyzed the analysis tables (0.75 s of React's incremental run),
  // which a CLI run never does.
  await timed(timings, "optimize", () => {
    db.pragma("optimize");
    db.pragma("analyze");
  });
  return {
    timings,
    stagePeakRssMb: { ...stagePeaks },
    history,
    szz,
    lineageBlobCache: lineage.blobCache,
    lineageMemoryReliefs: lineage.memoryReliefs,
  };
}

/** Commits to index with --last, or 0 for the whole history. */
const lastCommits = Number(
  process.env.STRATA_BENCH_LAST ??
    process.argv.find((a) => a.startsWith("--last="))?.slice(7) ??
    0,
);
if (
  !Number.isInteger(lastCommits) ||
  lastCommits < 0 ||
  (lastCommits > 0 && lastCommits <= 100)
) {
  console.error("--last must be a whole number of commits above 100");
  process.exit(2);
}

/**
 * The benchmark's config: with --last, history starts n first-parent commits
 * before the pinned SHA.
 * @param {{ sha: string }} repo
 * @param {string} repoDir
 */
function benchConfig(repo, repoDir) {
  if (!lastCommits) return parseConfig({});
  const since = git(["rev-parse", `${repo.sha}~${lastCommits}`], repoDir);
  return parseConfig({ history: { since } });
}

/** @param {{ name: string, kind: string, url: string, sha: string }} repo */
async function benchRepo(repo) {
  const repoDir = prepareRepo(repo);
  const workDir = join(rootDir, ".cache", "bench-work", repo.name);
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  const dbPath = join(workDir, "index.db");
  const config = benchConfig(repo, repoDir);

  const totalCommits = Number(git(["rev-list", "--count", "HEAD"], repoDir));
  const fpCommits = Number(
    git(["rev-list", "--count", "--first-parent", "HEAD"], repoDir),
  );
  console.error(
    `[${repo.name}] ${fpCommits} first-parent commits (${totalCommits} total)` +
      (lastCommits ? `; indexing the last ${lastCommits}` : ""),
  );

  // Full index up to 100 first-parent commits before the pinned SHA.
  const baseSha = git(["rev-parse", `${repo.sha}~100`], repoDir);
  git(["update-ref", "--no-deref", "HEAD", baseSha], repoDir);
  const db = openDatabase(dbPath);
  const fullStart = performance.now();
  const full = await fullPipeline(db, repoDir, config);
  const fullMs = performance.now() - fullStart;

  // Incremental: the last 100 first-parent commits, in a fresh process.
  db.close();
  const fullRssMb = peakRssMb();
  git(["update-ref", "--no-deref", "HEAD", repo.sha], repoDir);
  console.error(`[${repo.name}] incremental +100 commits`);
  const incChild = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), repo.name],
    {
      stdio: ["ignore", "pipe", "inherit"],
      encoding: "utf8",
      env: {
        ...process.env,
        STRATA_BENCH_CHILD: "1",
        STRATA_BENCH_INCREMENTAL: dbPath,
      },
    },
  );
  if (incChild.status !== 0) {
    throw new Error(`incremental run failed with status ${incChild.status}`);
  }
  /** @type {{ ms: number, timings: Record<string, number>, stagePeakRssMb: Record<string, number>, history: Awaited<ReturnType<typeof indexRepository>>, maxRssMb: number }} */
  const inc = JSON.parse(incChild.stdout);
  const incMs = inc.ms;
  const reopened = openDatabase(dbPath);

  /** @param {string} sql */
  const count = (sql) =>
    /** @type {{ n: number }} */ (reopened.prepare(sql).get()).n;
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
  const issuesByKind = reopened
    .prepare(
      "SELECT stage, kind, COUNT(*) AS n FROM index_issues GROUP BY stage, kind ORDER BY n DESC",
    )
    .all();
  reopened.pragma("wal_checkpoint(TRUNCATE)");
  reopened.close();
  const maxRssMb = Math.max(fullRssMb, inc.maxRssMb);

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
    history: {
      firstParentCommits: fpCommits,
      totalCommits,
      lastCommits: lastCommits || null,
    },
    full: {
      commits: full.history.commitCount,
      ms: Number(fullMs.toFixed(1)),
      commitsPerSec: Number(
        (full.history.commitCount / (fullMs / 1000)).toFixed(1),
      ),
      stagesMs: full.timings,
      stagePeakRssMb: full.stagePeakRssMb,
      blobs: full.history.symbolIndex,
      szzFixCommits: full.szz.fixCommitsScanned,
      lineageBlobCache: full.lineageBlobCache,
      lineageMemoryReliefs: full.lineageMemoryReliefs,
    },
    incremental100: {
      commits: inc.history.commitCount,
      ms: Number(incMs.toFixed(1)),
      stagesMs: inc.timings,
      stagePeakRssMb: inc.stagePeakRssMb,
      blobs: inc.history.symbolIndex,
    },
    peakRssMb: Number(maxRssMb.toFixed(1)),
    peakRssMbByRun: {
      full: Number(fullRssMb.toFixed(1)),
      incremental: Number(inc.maxRssMb.toFixed(1)),
    },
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
/** @type {{ repos: Array<{ name: string, kind: string, url: string, sha: string, stress?: boolean }> }} */
const pinned = { repos: pinnedRepos() };
const selected = names.length
  ? pinned.repos.filter((r) => names.includes(r.name))
  : pinned.repos.filter((r) => !r.stress);
if (selected.length === 0) {
  console.error(`No pinned repo matches: ${names.join(", ")}`);
  process.exit(2);
}
const incrementalDb = process.env.STRATA_BENCH_INCREMENTAL;
if (incrementalDb && selected.length === 1) {
  // Child for the incremental run: index the repo's HEAD into the existing DB and
  // report timings and this process's peak RSS on stdout.
  const repoDir = prepareRepo(selected[0]);
  const db = openDatabase(incrementalDb);
  const start = performance.now();
  const run = await fullPipeline(
    db,
    repoDir,
    benchConfig(selected[0], repoDir),
  );
  const ms = Number((performance.now() - start).toFixed(1));
  db.close();
  console.log(
    JSON.stringify({
      ms,
      timings: run.timings,
      stagePeakRssMb: run.stagePeakRssMb,
      history: run.history,
      maxRssMb: peakRssMb(),
    }),
  );
  process.exit(0);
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
        env: {
          ...process.env,
          STRATA_BENCH_CHILD: "1",
          STRATA_BENCH_LAST: String(lastCommits),
        },
      },
    );
    if (child.status !== 0) process.exit(child.status ?? 1);
  }
  process.exit(0);
}
for (const repo of selected) {
  const report = await benchRepo(repo);
  console.log(JSON.stringify(report, null, 2));
  if (write && !lastCommits) {
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(
      join(resultsDir, `${repo.name}.json`),
      JSON.stringify(report, null, 2) + "\n",
    );
  }
}
