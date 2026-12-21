// @ts-check

// Regression-suspect and SZZ evaluation on pinned real repositories.
//
//   node eval/real/szz.js [--verbose] [--write] [--check] [--dump=<file.json>]
//
// Ground truth (eval/ground-truth/szz-real.json) is a list of real bug fixes whose
// bug-introducing commit is known from the fix's message or a revert: a "regression"
// case names the commit (or PR) that introduced the bug, a "revert" case undoes it. Each
// case also names the symbol the fix changed, by location in the fix's parent commit.
//
// Two questions are measured:
//
//   suspects  "This function is broken; which commits are suspects?" Asked at the fix's
//             parent, with the index built only up to there, so neither the fix nor
//             anything after it can leak into the ranking. Scored by the rank of the
//             introducing commit in `getSuspectsForSymbol`, next to a recency baseline:
//             the commits `git log -L` lists for the symbol's lines, newest first.
//   szz       "Which commits did this fix's changed lines come from?" The SZZ links of
//             the fix commit after indexing the whole history, ranked by blamed lines.
//
// A case is "reachable" when the introducing commit changed the fixed symbol's lines
// (it appears in `git log -L`); symbol-level suspects cannot find the others, whose bug
// was introduced in a different function.
//
// Each repository is indexed into .cache/real-eval-szz/<repo>/index.db, from scratch on
// every run, stopping at each case's checkpoint in history order. `historySince` in the
// ground truth starts a large repository's history at a commit (`history.since`), so
// the run indexes only the years its cases need; every introducer comes after it.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  indexRepository,
  openDatabase,
  parseConfig,
} from "../../packages/core/src/index.js";
import { buildLineage } from "../../packages/lineage/src/index.js";
import {
  analyzeRepository,
  getSuspectsForSymbol,
  isBugFixCommit,
} from "../../packages/analysis/src/index.js";
import { git, pinnedRepos, prepareRepo, rootDir } from "../../bench/repos.js";
import { firstParent, makeResolver } from "./common.js";

const evalDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const groundTruthPath = join(evalDir, "ground-truth", "szz-real.json");
const baselinePath = join(evalDir, "results", "baseline-szz-real.json");
const KS = [1, 3, 5];

/**
 * @typedef {{ fix: string, introducer: string, symbol: string, kind: "regression"|"revert", evidence: string }} SzzCase
 * @typedef {{ repo: string, fix: string, introducer: string, symbol: string, kind: string,
 *   resolved: string|null, reachable: boolean, recognizedAsFix: boolean,
 *   strataRank: number|null, recencyRank: number|null, szzRank: number|null,
 *   suspectCount: number, invariantViolations: number, top: string[],
 *   candidates: Array<{ oid: string, score: number, evidence: Array<{ kind: string, weight: number, detail: string }> }>,
 *   touching: string[] }} CaseResult
 */

/**
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoDir
 * @param {ReturnType<typeof parseConfig>} config
 */
async function pipeline(db, repoDir, config) {
  await indexRepository(db, repoDir, config);
  buildLineage(db, config);
  await analyzeRepository(db, repoDir, config);
}

/**
 * @param {string} repoDir
 * @param {string} ancestor
 * @param {string} oid
 */
function isAncestor(repoDir, ancestor, oid) {
  try {
    git(["merge-base", "--is-ancestor", ancestor, oid], repoDir);
    return true;
  } catch {
    return false;
  }
}

/** @param {string[]} list @param {string} oid */
function rankIn(list, oid) {
  const i = list.indexOf(oid);
  return i < 0 ? null : i + 1;
}

/**
 * @param {string} name
 * @param {SzzCase[]} cases
 * @param {string|null} since first commit of history to index, or null for all of it
 * @returns {Promise<{ results: CaseResult[], labelErrors: string[] }>}
 */
async function evaluateRepo(name, cases, since) {
  const repo = pinnedRepos().find((r) => r.name === name);
  if (!repo)
    throw new Error(`no pinned repo named ${name} in bench/repos.json`);
  const repoDir = prepareRepo(repo);
  const workDir = join(rootDir, ".cache", "real-eval-szz", name);
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(workDir, { recursive: true });
  const db = openDatabase(join(workDir, "index.db"));
  // One run must finish SZZ (the per-run budget would otherwise leave a backlog).
  const config = parseConfig({
    history: { since },
    analysis: { szzMaxFixCommits: 1_000_000 },
  });
  const resolver = makeResolver(db, repoDir);

  const order = new Map(
    git(["rev-list", "--first-parent", "--reverse", repo.sha], repoDir)
      .split("\n")
      .map((oid, i) => [oid, i]),
  );
  /** @type {string[]} */
  const labelErrors = [];
  /** @type {CaseResult[]} */
  const results = [];
  for (const c of cases) {
    if (since && !isAncestor(repoDir, since, c.introducer))
      labelErrors.push(
        `${name} ${c.introducer}: introducer predates historySince ${since}`,
      );
    if (!order.has(c.fix))
      labelErrors.push(`${name} ${c.fix}: fix is not a first-parent commit`);
    if (!order.has(c.introducer))
      labelErrors.push(
        `${name} ${c.introducer}: introducer is not a first-parent commit`,
      );
  }
  const sorted = cases
    .filter((c) => order.has(c.fix) && order.has(c.introducer))
    .sort((a, b) => (order.get(a.fix) ?? 0) - (order.get(b.fix) ?? 0));

  try {
    for (const c of sorted) {
      const parent = firstParent(repoDir, c.fix);
      git(["update-ref", "--no-deref", "HEAD", parent], repoDir);
      await pipeline(db, repoDir, config);

      const path = c.symbol.replace(/:\d+(\+\d+)?$/, "");
      const resolved = resolver.resolve(parent, c.symbol);
      // The symbol starting at the case's line: TypeScript declaration merging
      // gives an interface and a function (or class) in one file the same name, so
      // the name alone is ambiguous; the kind tells them apart.
      const line = Number(/:(\d+)(?:\+\d+)?$/.exec(c.symbol)?.[1]);
      const sym = resolved
        ? resolver
            .symbolsAt(parent, path)
            ?.find((s) => s.qualifiedName === resolved && s.startLine === line)
        : undefined;
      const state = sym
        ? /** @type {{ symbol_id: number }|undefined} */ (
            db
              .prepare(
                "SELECT symbol_id FROM lineage_state WHERE path = ? AND qualified_name = ? AND kind = ?",
              )
              .get(path, sym.qualifiedName, sym.kind)
          )
        : undefined;
      if (!sym || !state) {
        labelErrors.push(
          `${name} ${c.fix.slice(0, 10)}: ${c.symbol} resolves to no indexed symbol`,
        );
        continue;
      }

      const suspects = getSuspectsForSymbol(db, state.symbol_id, {
        limit: 100,
      }).suspects;
      const invariantViolations = suspects.filter(
        (s) =>
          s.label !== "suspect" ||
          !Array.isArray(s.evidence) ||
          s.evidence.length === 0,
      ).length;
      const touching = git(
        [
          "log",
          "--first-parent",
          "--no-patch",
          "--format=%H",
          `-L${sym.startLine},${sym.endLine}:${path}`,
          parent,
        ],
        repoDir,
      )
        .split("\n")
        .filter((l) => /^[0-9a-f]{40}$/.test(l));
      const recencyRank = rankIn(touching, c.introducer);

      results.push({
        repo: name,
        fix: c.fix,
        introducer: c.introducer,
        symbol: c.symbol,
        kind: c.kind,
        resolved,
        reachable: recencyRank !== null,
        recognizedAsFix: isBugFixCommit(
          git(["log", "-1", "--format=%B", c.fix], repoDir),
          config.analysis.bugFixKeywords,
        ),
        strataRank: rankIn(
          suspects.map((s) => s.commitOid),
          c.introducer,
        ),
        recencyRank,
        szzRank: null,
        suspectCount: suspects.length,
        // The leading suspects and their evidence kinds, for --verbose.
        top: suspects
          .slice(0, 3)
          .map(
            (s) =>
              `${s.commitOid === c.introducer ? "*" : ""}${s.commitOid.slice(0, 8)}=${s.score.toFixed(2)}[${s.evidence.map((e) => e.kind.replace(/_.*/, "")).join(",")}]`,
          ),
        invariantViolations,
        // Every candidate with its evidence, for --dump (offline weight studies).
        candidates: suspects.map((s) => ({
          oid: s.commitOid,
          score: s.score,
          evidence: s.evidence.map((e) => ({
            kind: e.kind,
            weight: e.weight,
            detail: e.detail,
          })),
        })),
        touching,
      });
    }

    // SZZ: index the whole pinned history, then rank each fix's linked commits.
    git(["update-ref", "--no-deref", "HEAD", repo.sha], repoDir);
    await pipeline(db, repoDir, config);
    const selectLinks = db.prepare(`
      SELECT suspect_commit_oid AS oid, SUM(blamed_lines) AS lines, MAX(suspect_commit_seq) AS seq
      FROM szz_links WHERE fix_commit_oid = ?
      GROUP BY suspect_commit_oid
      ORDER BY lines DESC, seq DESC, oid ASC
    `);
    for (const r of results) {
      const linked = /** @type {Array<{ oid: string }>} */ (
        selectLinks.all(r.fix)
      ).map((l) => l.oid);
      r.szzRank = rankIn(linked, r.introducer);
    }
  } finally {
    git(["update-ref", "--no-deref", "HEAD", repo.sha], repoDir);
    db.close();
  }
  return { results, labelErrors };
}

/**
 * @param {CaseResult[]} results
 * @param {(r: CaseResult) => number|null} rankOf
 */
function hitRates(results, rankOf) {
  /** @type {Record<string, number>} */
  const out = {};
  for (const k of KS) {
    const hits = results.filter((r) => {
      const rank = rankOf(r);
      return rank !== null && rank <= k;
    }).length;
    out[`top${k}`] =
      results.length > 0 ? Number((hits / results.length).toFixed(4)) : 0;
  }
  return out;
}

/** @param {CaseResult[]} results */
function summarize(results) {
  const reachable = results.filter((r) => r.reachable);
  return {
    cases: results.length,
    reachable: reachable.length,
    recognizedAsFix: results.filter((r) => r.recognizedAsFix).length,
    suspects: hitRates(results, (r) => r.strataRank),
    suspectsReachable: hitRates(reachable, (r) => r.strataRank),
    recencyBaseline: hitRates(results, (r) => r.recencyRank),
    szz: hitRates(results, (r) => r.szzRank),
  };
}

/** @param {Record<string, number>} h */
const fmt = (h) => KS.map((k) => h[`top${k}`].toFixed(2)).join(" / ");

async function main() {
  const args = new Set(process.argv.slice(2));
  const gt =
    /** @type {{ repos: Record<string, SzzCase[]>, historySince?: Record<string, string> }} */ (
      JSON.parse(readFileSync(groundTruthPath, "utf8"))
    );
  /** @type {CaseResult[]} */
  const all = [];
  /** @type {string[]} */
  const labelErrors = [];
  const only = process.argv.find((a) => a.startsWith("--repo="))?.slice(7);
  for (const [name, cases] of Object.entries(gt.repos)) {
    if (only && name !== only) continue;
    console.error(`[${name}] ${cases.length} cases`);
    const r = await evaluateRepo(name, cases, gt.historySince?.[name] ?? null);
    all.push(...r.results);
    labelErrors.push(...r.labelErrors);
  }

  const report = {
    overall: summarize(all),
    regression: summarize(all.filter((r) => r.kind === "regression")),
    revert: summarize(all.filter((r) => r.kind === "revert")),
    invariantViolations: all.reduce((n, r) => n + r.invariantViolations, 0),
    cases: all.map((r) => ({
      repo: r.repo,
      fix: r.fix.slice(0, 10),
      kind: r.kind,
      reachable: r.reachable,
      strataRank: r.strataRank,
      recencyRank: r.recencyRank,
      szzRank: r.szzRank,
    })),
  };

  console.log(
    "Regression suspects on real repositories (top-1 / top-3 / top-5)",
  );
  for (const group of /** @type {const} */ ([
    "overall",
    "regression",
    "revert",
  ])) {
    const s = report[group];
    console.log(
      `  ${group.padEnd(10)} n=${String(s.cases).padStart(2)}  suspects ${fmt(s.suspects)}` +
        `   git log -L recency ${fmt(s.recencyBaseline)}   SZZ links ${fmt(s.szz)}` +
        `   (reachable ${s.reachable}, suspects on reachable ${fmt(s.suspectsReachable)}; fix keyword matched ${s.recognizedAsFix})`,
    );
  }
  if (args.has("--verbose")) {
    for (const r of all) {
      console.log(
        `  ${r.repo.padEnd(8)} ${r.fix.slice(0, 10)} ${r.kind.padEnd(10)} suspects=${r.strataRank ?? "-"}/${r.suspectCount}` +
          ` recency=${r.recencyRank ?? "-"} szz=${r.szzRank ?? "-"} ${r.reachable ? "" : "(unreachable)"} ${r.symbol}\n      ${r.top.join("  ")}`,
      );
    }
  }

  if (labelErrors.length > 0) {
    console.error("Label errors:");
    for (const e of labelErrors) console.error(`  - ${e}`);
    process.exit(1);
  }
  if (report.invariantViolations > 0) {
    console.error(
      `${report.invariantViolations} suspect(s) without the "suspect" label or evidence`,
    );
    process.exit(1);
  }
  const dumpPath = process.argv
    .find((a) => a.startsWith("--dump="))
    ?.slice("--dump=".length);
  if (dumpPath) writeFileSync(dumpPath, JSON.stringify(all, null, 2) + "\n");
  if (args.has("--write")) {
    writeFileSync(baselinePath, JSON.stringify(report, null, 2) + "\n");
  }
  if (args.has("--check")) {
    const base = JSON.parse(readFileSync(baselinePath, "utf8"));
    /** @type {string[]} */
    const failures = [];
    // Deterministic, so any drop is a regression.
    for (const metric of /** @type {const} */ (["suspects", "szz"])) {
      for (const k of KS) {
        const key = `top${k}`;
        const now = report.overall[metric][key];
        const was = base.overall[metric][key];
        if (now < was)
          failures.push(
            `${metric} ${key} ${now.toFixed(3)} < ${was.toFixed(3)}`,
          );
      }
    }
    if (failures.length > 0) {
      console.error("Real-repo suspect evaluation regressed:");
      for (const f of failures) console.error(`  - ${f}`);
      process.exit(1);
    }
  }
}

await main();
