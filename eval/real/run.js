// @ts-check

// Lineage evaluation on pinned real repositories.
//
//   node eval/real/run.js [--check]            score every eval/ground-truth/real-*.json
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
import { gunzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXTRACTOR_VERSION,
  indexRepository,
  openDatabase,
  parseConfig,
} from "../../packages/core/src/index.js";
import { buildLineage } from "../../packages/lineage/src/index.js";
import { git, pinnedRepos, prepareRepo, rootDir } from "../../bench/repos.js";

const evalDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const groundTruthDir = join(evalDir, "ground-truth");
const baselinePath = join(evalDir, "results", "baseline-real.json");
const EDGE_TYPES = ["modified", "renamed", "moved", "split", "merged"];
/** Allowed F1 drop versus the stored baseline before --check fails. */
const F1_TOLERANCE = 0.01;

/**
 * @typedef {{ from: string, to: string, type: string, optional?: boolean, note?: string }} LabeledTransition
 * @typedef {{ commit: string, paths: string[], note?: string, transitions: LabeledTransition[], births: string[] }} Scope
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

/**
 * @param {string} repoDir
 * @param {string} commit
 */
function resolveCommit(repoDir, commit) {
  return git(["rev-parse", `${commit}^{commit}`], repoDir);
}

/**
 * Resolves "path:line[+k]" references to extracted symbols of the blob at a commit.
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoDir
 */
function makeResolver(db, repoDir) {
  const selectBlob = db.prepare(
    "SELECT status, symbols_json FROM blob_symbols WHERE blob_oid = ? AND extractor_version = ?",
  );
  /** @type {Map<string, Array<{ qualifiedName: string, startLine: number, endLine: number }>|null>} */
  const cache = new Map();
  /** @param {string} commit @param {string} path */
  const symbolsAt = (commit, path) => {
    const key = `${commit}:${path}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    let symbols = null;
    try {
      const blob = git(["rev-parse", `${commit}:${path}`], repoDir);
      const row =
        /** @type {{ status: string, symbols_json: Buffer|null }|undefined} */ (
          selectBlob.get(blob, EXTRACTOR_VERSION)
        );
      if (row?.symbols_json) {
        symbols = JSON.parse(gunzipSync(row.symbols_json).toString("utf8"));
      }
    } catch {
      symbols = null;
    }
    cache.set(key, symbols);
    return symbols;
  };
  return {
    symbolsAt,
    /**
     * @param {string} commit
     * @param {string} ref "path:line" or "path:line+k"
     * @returns {string|null} qualified name, or null when nothing starts there
     */
    resolve(commit, ref) {
      const m = ref.match(/^(.*):(\d+)(?:\+(\d+))?$/);
      if (!m) return null;
      const [, path, line, nth] = m;
      const symbols = symbolsAt(commit, path);
      if (!symbols) return null;
      const here = symbols
        .filter((s) => s.startLine === Number(line))
        .sort(
          (a, b) =>
            b.endLine - a.endLine ||
            (a.qualifiedName < b.qualifiedName
              ? -1
              : a.qualifiedName > b.qualifiedName
                ? 1
                : 0),
        );
      return here[Number(nth ?? 0)]?.qualifiedName ?? null;
    },
    /**
     * Inverse of resolve: the reference for a qualified name in the blob at a commit.
     * @param {string} commit @param {string} path @param {string} name
     */
    refFor(commit, path, name) {
      const symbols = symbolsAt(commit, path);
      const sym = symbols?.find((s) => s.qualifiedName === name);
      if (!symbols || !sym) return `${path}:?${name}`;
      const here = symbols
        .filter((s) => s.startLine === sym.startLine)
        .sort(
          (a, b) =>
            b.endLine - a.endLine ||
            (a.qualifiedName < b.qualifiedName
              ? -1
              : a.qualifiedName > b.qualifiedName
                ? 1
                : 0),
        );
      const k = here.indexOf(sym);
      return `${path}:${sym.startLine}${k > 0 ? `+${k}` : ""}`;
    },
  };
}

/** @param {string} repoDir @param {string} commit */
function firstParent(repoDir, commit) {
  return git(["rev-parse", `${commit}^1`], repoDir);
}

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

async function score() {
  const files = readdirSync(groundTruthDir)
    .filter((f) => f.startsWith("real-") && f.endsWith(".json"))
    .sort();
  /** @type {Record<string, { tp: number, fp: number, fn: number }>} */
  const byType = Object.fromEntries(
    EDGE_TYPES.map((t) => [t, { tp: 0, fp: 0, fn: 0 }]),
  );
  const total = { tp: 0, fp: 0, fn: 0 };
  /** identity right, edge type wrong */
  let typeMismatches = 0;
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
    console.error(`[${gt.name}] indexing ...`);
    const { db, repoDir } = await openIndexed(gt.name);
    const resolver = makeResolver(db, repoDir);
    const repoTotals = { tp: 0, fp: 0, fn: 0, scopes: gt.scopes.length };
    for (const scope of gt.scopes) {
      const tag = `${gt.name}@${scope.commit.slice(0, 10)}`;
      const { versions, edges } = strataScope(db, scope.commit, scope.paths);
      const produced = new Set(
        versions.map((v) => symKey(v.path, v.qualified_name)),
      );
      const parent = firstParent(repoDir, scope.commit);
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
        if (!labeledTo.has(symKey(v.path, v.qualified_name))) {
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
    repos,
  };

  const fmt = (
    /** @type {{ precision: number, recall: number, f1: number }} */ m,
  ) =>
    `P=${m.precision.toFixed(3)} R=${m.recall.toFixed(3)} F1=${m.f1.toFixed(3)}`;
  console.log(
    `Real-repo lineage (${report.labeledSymbols} labeled symbols, ${report.scopes} scopes)`,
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
