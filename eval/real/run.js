// @ts-check

// Lineage evaluation on pinned real repositories.
//
//   node eval/real/run.js [--check]            score every eval/ground-truth/real-*.json
//   node eval/real/run.js --held-out           score the labeled scopes of every
//                                              eval/ground-truth/heldout-*.json (never a
//                                              baseline; see eval/real/LABELING.md)
//   node eval/real/run.js --draft <repo> <commit> [path ...]
//                                              print Strata's output for one commit as a
//                                              labeling draft (to be verified by hand)
//
// Ground truth is labeled per *scope*: one first-parent commit and the files it touches.
// A scope lists every symbol version Strata must produce there: each transition from a
// symbol in the parent commit to a symbol in the commit, with its edge type, and each
// birth (a symbol with no predecessor). Because a scope is complete, both precision and
// recall are defined inside it: an edge Strata draws into a scope file that the labels do
// not list is a false positive.
//
// Edge types are labeled by what the developer did, independent of how the extractor
// names symbols:
//   moved     the file path changed (git rename or a cross-file move);
//   renamed   same path, and the symbol's own declared identifier changed. Anonymous
//             functions have no identifier and are never renamed;
//   modified  same identity otherwise: body edits, reformatting, or a new qualified name
//             only because a parent was renamed or an anonymous ordinal shifted;
//   split / merged  one symbol's code now lives in several / several in one.
//
// A transition marked "optional": true is not required, and drawing it is not a false
// positive. It is used for (a) a symbol whose body did not change but whose positional or
// parent-derived name did, where an ideal extractor records no new version at all, and
// (b) genuine judgement calls, such as a wrapper whose only content moved with its inner
// function. A wrong link for an optional symbol is still a false positive.
//
// Symbols are referenced by location, "path:line" (the line the declaration starts on,
// in the parent commit for `from` and in the commit for `to`), not by Strata's qualified
// names, so labels survive extractor naming changes. "path:line+1" picks the second
// symbol starting on that line (outermost first). Labels that point at no symbol, and
// scopes where Strata produces a version the labels do not mention, are label errors and
// fail the run: the labels are incomplete or the extractor stopped seeing a symbol.
//
// Each repository is indexed into .cache/real-eval/<repo>/index.db (incremental across
// runs; rebuilt automatically when the extractor or lineage config changes).

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  indexRepository,
  openDatabase,
  parseConfig,
} from "../../packages/core/src/index.js";
import { buildLineage } from "../../packages/lineage/src/index.js";
import { git, pinnedRepos, prepareRepo, rootDir } from "../../bench/repos.js";
import { firstParent, makeResolver, resolveCommit } from "./common.js";

const evalDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const groundTruthDir = join(evalDir, "ground-truth");
const baselinePath = join(evalDir, "results", "baseline-real.json");
const EDGE_TYPES = ["modified", "renamed", "moved", "split", "merged"];
/** Allowed F1 drop versus the stored baseline before --check fails. */
const F1_TOLERANCE = 0.01;

/**
 * @typedef {{ from: string, to: string, type: string, optional?: boolean, note?: string }} LabeledTransition
 * @typedef {{ commit: string, paths: string[], note?: string, labeled?: boolean, transitions: LabeledTransition[], births: string[] }} Scope
 * @typedef {{ name: string, sha: string, labeledBy: string, scopes: Scope[] }} RealGroundTruth
 */

/** @param {string} name */
async function openIndexed(name) {
  const repo = pinnedRepos().find((r) => r.name === name);
  if (!repo)
    throw new Error(`no pinned repo named ${name} in bench/repos.json`);
  const repoDir = prepareRepo(repo);
  const workDir = join(rootDir, ".cache", "real-eval", name);
  mkdirSync(workDir, { recursive: true });
  const db = openDatabase(join(workDir, "index.db"));
  const config = parseConfig({});
  await indexRepository(db, repoDir, config);
  buildLineage(db, config);
  return { db, repoDir };
}

/**
 * @param {import("better-sqlite3").Database} db
 * @param {string} commit
 * @param {string[]} paths
 */
function strataScope(db, commit, paths) {
  const inPaths = paths.map(() => "?").join(",");
  const versions =
    /** @type {Array<{ id: number, path: string, qualified_name: string }>} */ (
      db
        .prepare(
          `SELECT id, path, qualified_name FROM symbol_versions
         WHERE commit_oid = ? AND path IN (${inPaths}) ORDER BY path, start_line, qualified_name`,
        )
        .all(commit, ...paths)
    );
  const edges =
    /** @type {Array<{ to_id: number, from_path: string, from_name: string, to_path: string, to_name: string, type: string }>} */ (
      db
        .prepare(
          `SELECT dst.id AS to_id, src.path AS from_path, src.qualified_name AS from_name,
                dst.path AS to_path, dst.qualified_name AS to_name, e.type
         FROM lineage_edges e
         JOIN symbol_versions dst ON dst.id = e.to_version
         JOIN symbol_versions src ON src.id = e.from_version
         WHERE dst.commit_oid = ? AND dst.path IN (${inPaths})
         ORDER BY dst.path, dst.start_line, src.path, src.qualified_name`,
        )
        .all(commit, ...paths)
    );
  return { versions, edges };
}

/** @param {string} p @param {string} n */
const symKey = (p, n) => `${p}\u0000${n}`;
/** @param {string} fp @param {string} fn @param {string} tp @param {string} tn */
const pairKey = (fp, fn, tp, tn) => `${symKey(fp, fn)}\u0001${symKey(tp, tn)}`;

async function draft() {
  const [name, commitArg, ...pathArgs] = process.argv.slice(3);
  if (!name || !commitArg) {
    console.error("usage: run.js --draft <repo> <commit> [path ...]");
    process.exit(2);
  }
  const { db, repoDir } = await openIndexed(name);
  const commit = resolveCommit(repoDir, commitArg);
  const paths =
    pathArgs.length > 0
      ? pathArgs
      : /** @type {Array<{ path: string }>} */ (
          db
            .prepare(
              "SELECT DISTINCT path FROM symbol_versions WHERE commit_oid = ? ORDER BY path",
            )
            .all(commit)
        ).map((r) => r.path);
  const { versions, edges } = strataScope(db, commit, paths);
  const linked = new Set(edges.map((e) => e.to_id));
  const resolver = makeResolver(db, repoDir);
  const parent = firstParent(repoDir, commit);
  /** @type {Scope & { names: Record<string, string> }} */
  const scope = {
    commit,
    paths,
    note: git(["log", "-1", "--format=%s", commit], repoDir),
    transitions: edges.map((e) => ({
      from: resolver.refFor(parent, e.from_path, e.from_name),
      to: resolver.refFor(commit, e.to_path, e.to_name),
      type: e.type,
    })),
    births: versions
      .filter((v) => !linked.has(v.id))
      .map((v) => resolver.refFor(commit, v.path, v.qualified_name)),
    // Strata's names for the references, to help the labeler; not scored.
    names: Object.fromEntries([
      ...edges.map((e) => [
        `${resolver.refFor(parent, e.from_path, e.from_name)} -> ${resolver.refFor(commit, e.to_path, e.to_name)}`,
        `${e.from_name} -> ${e.to_name}`,
      ]),
    ]),
  };
  console.log(JSON.stringify(scope, null, 2));
  db.close();
}

/**
 * Where `git log -L` says a symbol's lines in `commit` came from in its first parent:
 * the pre-image path and line range of the commit's own hunk for those lines, or the
 * same path and lines when the commit did not touch them.
 * @param {string} repoDir
 * @param {string} commit
 * @param {string} path
 * @param {{ startLine: number, endLine: number }} sym
 * @returns {{ path: string, start: number, end: number }|null}
 */
function gitLogLOrigin(repoDir, commit, path, sym) {
  let out;
  try {
    out = git(
      [
        "log",
        "-n1",
        "--format=commit %H",
        `-L${sym.startLine},${sym.endLine}:${path}`,
        commit,
      ],
      repoDir,
    );
  } catch {
    return null;
  }
  if (!out.startsWith(`commit ${commit}`)) {
    return { path, start: sym.startLine, end: sym.endLine };
  }
  const oldPath = out.match(/^--- (?:a\/(.*)|\/dev\/null)$/m);
  if (!oldPath || oldPath[1] === undefined) return null; // the lines are new
  const hunk = out.match(/^@@ -(\d+)(?:,(\d+))? /m);
  if (!hunk) return null;
  const start = Number(hunk[1]);
  const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
  if (count === 0) return null;
  return { path: oldPath[1], start, end: start + count - 1 };
}

/**
 * File renames git detects between a commit and its first parent (`--follow`'s view).
 * @param {string} repoDir
 * @param {string} parent
 * @param {string} commit
 * @returns {Map<string, string>} new path -> old path
 */
function gitRenames(repoDir, parent, commit) {
  /** @type {Map<string, string>} */
  const renames = new Map();
  for (const line of git(
    ["diff", "-M", "--name-status", parent, commit],
    repoDir,
  ).split("\n")) {
    const [status, from, to] = line.split("\t");
    if (status?.startsWith("R") && from && to) renames.set(to, from);
  }
  return renames;
}

/**
 * The held-out set (`heldout-*.json`) was sampled by eval/real/sample.js and is
 * labeled by someone who did not work on the matcher. Only scopes marked
 * `"labeled": true` are scored. Since its labels are independent, a version Strata
 * produces that they do not mention is reported as an extra (an edge into it is a
 * false positive), not as a label error.
 */
const heldOut = process.argv.includes("--held-out");

async function score() {
  const files = readdirSync(groundTruthDir)
    .filter(
      (f) =>
        f.startsWith(heldOut ? "heldout-" : "real-") && f.endsWith(".json"),
    )
    .sort();
  let unlabeledScopes = 0;
  /** @type {Record<string, { tp: number, fp: number, fn: number }>} */
  const byType = Object.fromEntries(
    EDGE_TYPES.map((t) => [t, { tp: 0, fp: 0, fn: 0 }]),
  );
  const total = { tp: 0, fp: 0, fn: 0 };
  /** identity right, edge type wrong */
  let typeMismatches = 0;
  /**
   * Identity recall on required transitions (edge type ignored), for Strata and for
   * what git alone recovers: `git log -L` on the symbol's lines, and file-level
   * `--follow` rename detection (same path or a detected rename counts).
   * @type {Record<string, { n: number, strata: number, gitLogL: number, gitFollow: number }>}
   */
  const identity = Object.fromEntries(
    EDGE_TYPES.map((t) => [t, { n: 0, strata: 0, gitLogL: 0, gitFollow: 0 }]),
  );
  let labeledSymbols = 0;
  /** @type {string[]} */
  const labelErrors = [];
  /** @type {string[]} */
  const misses = [];
  /** @type {Array<object>} */
  const repos = [];

  for (const file of files) {
    const gt = /** @type {RealGroundTruth} */ (
      JSON.parse(readFileSync(join(groundTruthDir, file), "utf8"))
    );
    const pinned = pinnedRepos().find((r) => r.name === gt.name);
    if (!pinned || pinned.sha !== gt.sha) {
      throw new Error(
        `${file}: labeled at ${gt.sha}, but bench/repos.json pins ${pinned?.sha ?? "nothing"}`,
      );
    }
    const scopes = heldOut
      ? gt.scopes.filter((scope) => scope.labeled === true)
      : gt.scopes;
    unlabeledScopes += gt.scopes.length - scopes.length;
    if (scopes.length === 0) continue;
    console.error(`[${gt.name}] indexing ...`);
    const { db, repoDir } = await openIndexed(gt.name);
    const resolver = makeResolver(db, repoDir);
    const repoTotals = { tp: 0, fp: 0, fn: 0, scopes: scopes.length };
    for (const scope of scopes) {
      const tag = `${gt.name}@${scope.commit.slice(0, 10)}`;
      const { versions, edges } = strataScope(db, scope.commit, scope.paths);
      const produced = new Set(
        versions.map((v) => symKey(v.path, v.qualified_name)),
      );
      const parent = firstParent(repoDir, scope.commit);
      const renames = gitRenames(repoDir, parent, scope.commit);
      /** @param {string} commit @param {string} ref */
      const toKey = (commit, ref) => {
        const name = resolver.resolve(commit, ref);
        if (name === null) {
          labelErrors.push(
            `${tag}: no symbol starts at ${ref} in ${commit.slice(0, 10)}`,
          );
          return null;
        }
        return symKey(ref.replace(/:\d+(\+\d+)?$/, ""), name);
      };
      /** @type {Array<{ type: string, fromKey: string, toKey: string, label: LabeledTransition }>} */
      const transitions = [];
      for (const t of scope.transitions) {
        const fromKey = toKey(parent, t.from);
        const toKeyValue = toKey(scope.commit, t.to);
        if (fromKey && toKeyValue)
          transitions.push({
            type: t.type,
            fromKey,
            toKey: toKeyValue,
            label: t,
          });
      }
      /** @type {string[]} */
      const births = [];
      for (const b of scope.births) {
        const key = toKey(scope.commit, b);
        if (key) births.push(key);
      }
      const labeledTo = new Set([
        ...transitions.map((t) => t.toKey),
        ...births,
      ]);
      labeledSymbols += labeledTo.size;
      const optionalTo = new Set(
        transitions.filter((t) => t.label.optional).map((t) => t.toKey),
      );
      for (const key of labeledTo) {
        if (!produced.has(key) && !optionalTo.has(key)) {
          // Labeled as changed, but Strata recorded no new version (it saw no change).
          misses.push(
            `${tag}: no version for labeled ${key.replace("\u0000", " ")}`,
          );
        }
      }
      for (const v of versions) {
        if (heldOut && !labeledTo.has(symKey(v.path, v.qualified_name))) {
          misses.push(
            `${tag}: extra version ${resolver.refFor(scope.commit, v.path, v.qualified_name)} (${v.qualified_name}) not in the labels`,
          );
        } else if (!labeledTo.has(symKey(v.path, v.qualified_name))) {
          labelErrors.push(
            `${tag}: produced symbol not labeled: ${resolver.refFor(scope.commit, v.path, v.qualified_name)} (${v.qualified_name})`,
          );
        }
      }

      /** @type {Map<string, string>} */
      const actual = new Map(
        edges.map((e) => [
          pairKey(e.from_path, e.from_name, e.to_path, e.to_name),
          e.type,
        ]),
      );
      /** @type {Set<string>} */
      const expected = new Set();
      /** Optional links: not required, and not penalized when drawn. */
      const optional = new Set(
        transitions
          .filter((t) => t.label.optional)
          .map((t) => `${t.fromKey}\u0001${t.toKey}`),
      );
      for (const t of transitions) {
        if (!EDGE_TYPES.includes(t.type)) {
          labelErrors.push(`${tag}: unknown edge type ${t.type}`);
          continue;
        }
        const key = `${t.fromKey}\u0001${t.toKey}`;
        if (t.label.optional) continue;
        expected.add(key);
        const got = actual.get(key);
        {
          const [fromPath, fromName] = t.fromKey.split("\u0000");
          const [toPath, toName] = t.toKey.split("\u0000");
          const from = resolver
            .symbolsAt(parent, fromPath)
            ?.find((x) => x.qualifiedName === fromName);
          const to = resolver
            .symbolsAt(scope.commit, toPath)
            ?.find((x) => x.qualifiedName === toName);
          const id = identity[t.type];
          id.n += 1;
          if (got !== undefined) id.strata += 1;
          const origin = to
            ? gitLogLOrigin(repoDir, scope.commit, toPath, to)
            : null;
          if (
            from &&
            origin &&
            origin.path === fromPath &&
            origin.start <= from.endLine &&
            origin.end >= from.startLine
          ) {
            id.gitLogL += 1;
          }
          if (fromPath === toPath || renames.get(toPath) === fromPath)
            id.gitFollow += 1;
        }
        if (got === t.type) {
          byType[t.type].tp += 1;
          total.tp += 1;
          repoTotals.tp += 1;
        } else {
          if (got !== undefined) typeMismatches += 1;
          byType[t.type].fn += 1;
          total.fn += 1;
          repoTotals.fn += 1;
          misses.push(
            `${tag}: FN ${t.type} ${t.label.from} -> ${t.label.to}${got ? ` (Strata: ${got})` : ""}`,
          );
        }
      }
      for (const e of edges) {
        const key = pairKey(e.from_path, e.from_name, e.to_path, e.to_name);
        if (optional.has(key)) continue;
        const labeledType = transitions.find(
          (t) => `${t.fromKey}\u0001${t.toKey}` === key,
        )?.type;
        if (!expected.has(key) || labeledType !== e.type) {
          const type = EDGE_TYPES.includes(e.type) ? e.type : "modified";
          byType[type].fp += 1;
          total.fp += 1;
          repoTotals.fp += 1;
          if (!expected.has(key)) {
            misses.push(
              `${tag}: FP ${e.type} ${resolver.refFor(parent, e.from_path, e.from_name)} -> ${resolver.refFor(scope.commit, e.to_path, e.to_name)} (${e.from_name} -> ${e.to_name})`,
            );
          }
        }
      }
    }
    repos.push({
      name: gt.name,
      sha: gt.sha,
      ...repoTotals,
      ...prf(repoTotals),
    });
    db.close();
  }

  const report = {
    labeledSymbols,
    scopes: repos.reduce((n, r) => n + /** @type {any} */ (r).scopes, 0),
    overall: { ...total, ...prf(total) },
    renameMove: (() => {
      const rm = {
        tp: byType.renamed.tp + byType.moved.tp,
        fp: byType.renamed.fp + byType.moved.fp,
        fn: byType.renamed.fn + byType.moved.fn,
      };
      return { ...rm, ...prf(rm) };
    })(),
    byType: Object.fromEntries(
      Object.entries(byType).map(([t, c]) => [t, { ...c, ...prf(c) }]),
    ),
    typeMismatches,
    identityRecall: Object.fromEntries(
      Object.entries(identity)
        .filter(([, c]) => c.n > 0)
        .map(([t, c]) => [
          t,
          {
            n: c.n,
            strata: Number((c.strata / c.n).toFixed(4)),
            gitLogL: Number((c.gitLogL / c.n).toFixed(4)),
            gitFollow: Number((c.gitFollow / c.n).toFixed(4)),
          },
        ]),
    ),
    repos,
  };

  if (heldOut && repos.length === 0) {
    console.log(
      `No labeled held-out scopes yet (${unlabeledScopes} sampled and waiting for labels; see eval/real/LABELING.md).`,
    );
    return;
  }

  const fmt = (
    /** @type {{ precision: number, recall: number, f1: number }} */ m,
  ) =>
    `P=${m.precision.toFixed(3)} R=${m.recall.toFixed(3)} F1=${m.f1.toFixed(3)}`;
  console.log(
    `${heldOut ? "Held-out" : "Real-repo"} lineage (${report.labeledSymbols} labeled symbols, ${report.scopes} scopes${heldOut ? `, ${unlabeledScopes} not yet labeled` : ""})`,
  );
  console.log(
    `  Overall   : ${fmt(report.overall)} (TP=${total.tp}, FP=${total.fp}, FN=${total.fn})`,
  );
  console.log(`  Rename/Mv : ${fmt(report.renameMove)}`);
  for (const [t, m] of Object.entries(report.byType)) {
    if (m.tp + m.fn + m.fp > 0) {
      console.log(
        `  ${t.padEnd(10)}: ${fmt(m)} (TP=${m.tp}, FP=${m.fp}, FN=${m.fn})`,
      );
    }
  }
  for (const r of /** @type {any[]} */ (repos)) {
    console.log(`  [${r.name}] ${fmt(r)} over ${r.scopes} scopes`);
  }
  console.log(
    "  Identity recall vs git (required transitions, edge type ignored): Strata / git log -L / --follow",
  );
  for (const [t, m] of Object.entries(report.identityRecall)) {
    console.log(
      `    ${t.padEnd(9)} n=${String(m.n).padStart(3)}  ${m.strata.toFixed(3)} / ${m.gitLogL.toFixed(3)} / ${m.gitFollow.toFixed(3)}`,
    );
  }
  if (misses.length > 0) {
    console.log("Errors:");
    for (const m of misses) console.log(`  ${m}`);
  }

  if (labelErrors.length > 0) {
    console.error("Label errors (fix the ground truth):");
    for (const e of labelErrors) console.error(`  ${e}`);
    process.exit(1);
  }
  const args = new Set(process.argv.slice(2));
  if (heldOut && (args.has("--write") || args.has("--check"))) {
    console.error(
      "The held-out set has no baseline: it measures, and is never used to tune or gate.",
    );
    process.exit(2);
  }
  if (args.has("--write")) {
    writeFileSync(baselinePath, JSON.stringify(report, null, 2) + "\n");
  }
  if (args.has("--check")) {
    const base = JSON.parse(readFileSync(baselinePath, "utf8"));
    /** @type {string[]} */
    const failures = [];
    if (report.overall.f1 < base.overall.f1 - F1_TOLERANCE) {
      failures.push(
        `overall F1 ${report.overall.f1.toFixed(3)} < ${base.overall.f1.toFixed(3)}`,
      );
    }
    for (const t of EDGE_TYPES) {
      const b = base.byType[t];
      if (b && b.tp + b.fn > 0 && report.byType[t].f1 < b.f1 - F1_TOLERANCE) {
        failures.push(
          `${t} F1 ${report.byType[t].f1.toFixed(3)} < ${b.f1.toFixed(3)}`,
        );
      }
    }
    if (failures.length > 0) {
      console.error("Real-repo evaluation regressed:");
      for (const f of failures) console.error(`  - ${f}`);
      process.exit(1);
    }
  }
}

/** @param {{ tp: number, fp: number, fn: number }} c */
function prf(c) {
  const precision = c.tp + c.fp > 0 ? c.tp / (c.tp + c.fp) : 1;
  const recall = c.tp + c.fn > 0 ? c.tp / (c.tp + c.fn) : 1;
  const f1 =
    precision + recall > 0
      ? (2 * precision * recall) / (precision + recall)
      : 0;
  return { precision, recall, f1 };
}

if (process.argv[2] === "--draft") await draft();
else await score();
