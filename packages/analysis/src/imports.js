// @ts-check

import { posix } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  collectWithBudget,
  createQueryBudget,
  EXTRACTOR_VERSION,
  isExcluded,
  languageForPath,
  runStepsSync,
} from "@strata/core";

const COMMIT_CHUNK_SIZE = 500;
const RESOLVE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
];
/** TypeScript ESM style: `import "./x.js"` refers to `x.ts` on disk. */
const JS_TO_TS = /** @type {Record<string, string[]>} */ ({
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
});

/**
 * Resolve an import specifier written in `fromPath` to a repository path.
 * Only relative specifiers (`./`, `../`) are resolved; package imports return null.
 * @param {string} fromPath
 * @param {string} specifier
 * @param {(path: string) => boolean} exists
 * @returns {{ path: string, resolved: boolean }|null}
 */
export function resolveImport(fromPath, specifier, exists) {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return null;
  const clean = specifier.split(/[?#]/)[0];
  const joined = posix.normalize(posix.join(posix.dirname(fromPath), clean));
  if (joined.startsWith("../") || joined === "..") return null;
  const target = joined.replace(/\/$/, "");

  /** @type {string[]} */
  const candidates = [target];
  const ext = posix.extname(target);
  for (const tsExt of JS_TO_TS[ext] ?? []) {
    candidates.push(target.slice(0, -ext.length) + tsExt);
  }
  for (const e of RESOLVE_EXTENSIONS) candidates.push(target + e);
  for (const e of RESOLVE_EXTENSIONS) candidates.push(`${target}/index${e}`);
  for (const candidate of candidates) {
    if (exists(candidate)) return { path: candidate, resolved: true };
  }
  return { path: target, resolved: false };
}

/**
 * Settings that change the stored graph: rebuilt from the start when they change.
 * @param {import("@strata/core/config").StrataConfig} config
 */
function importGraphKey(config) {
  return JSON.stringify({
    extractorVersion: EXTRACTOR_VERSION,
    exclude: config.exclude,
    resolver: 1,
  });
}

/**
 * Build the file import graph across indexed commits.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ stopAfterSeq?: number }} [options]
 */
export function buildImportGraph(db, config, options = {}) {
  return runStepsSync(buildImportGraphSteps(db, config, options));
}

/**
 * The import graph pass as a generator that yields after each committed chunk.
 *
 * Each edge is stored once with the commit range it exists in. When a file changes,
 * its imports are read from the blob cache (the symbol pass extracts them), resolved
 * against the files present after the commit, and compared with the file's open
 * edges: removed ones are closed at this commit, new ones opened. If the file's blob
 * was not parsed (e.g. a commit skipped for symbol indexing), its edges are kept.
 *
 * Bounded: one chunk of commits per transaction; in memory only the set of paths
 * present at the current commit. Resumable from `meta.imports_last_seq`; on resume
 * the path set is rebuilt from `file_changes`. Runs only up to the commits the
 * symbol pass has finished (`symbols_last_seq`).
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ stopAfterSeq?: number }} [options]
 * @returns {Generator<void, { commitsProcessed: number, edgesAdded: number, edgesRemoved: number, unresolved: number, lastSeq: number }, void>}
 */
export function* buildImportGraphSteps(db, config, options = {}) {
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  /** @param {string} key */
  const meta = (key) =>
    /** @type {{ value: string }|undefined} */ (getMeta.get(key))?.value;

  const key = importGraphKey(config);
  if (meta("imports_graph_key") !== key) {
    db.transaction(() => {
      db.prepare("DELETE FROM import_edges").run();
      setMeta.run("imports_last_seq", "0");
      setMeta.run("imports_graph_key", key);
    })();
  }
  let lastSeq = Number(meta("imports_last_seq") ?? "0");
  const parsedUpTo = Number(meta("symbols_last_seq") ?? "0");
  const stopAt = Math.min(parsedUpTo, options.stopAfterSeq ?? Infinity);

  const selectChangesUpTo = db.prepare(`
    SELECT fc.path, fc.old_path, fc.status
    FROM commits c
    JOIN file_changes fc ON fc.commit_oid = c.oid
    WHERE c.seq <= ?
    ORDER BY c.seq ASC, fc.path ASC
  `);
  const selectCommits = db.prepare(`
    SELECT oid, seq FROM commits WHERE seq > ? AND seq <= ? ORDER BY seq ASC LIMIT ?
  `);
  const selectChanges = db.prepare(`
    SELECT path, old_path, status, new_blob FROM file_changes
    WHERE commit_oid = ? ORDER BY path ASC
  `);
  const selectBlobImports = db.prepare(`
    SELECT status, imports_json FROM blob_symbols
    WHERE blob_oid = ? AND extractor_version = ?
  `);
  const selectOpenEdges = db.prepare(`
    SELECT id, to_path FROM import_edges
    WHERE from_path = ? AND removed_seq IS NULL
  `);
  const closeEdge = db.prepare(
    "UPDATE import_edges SET removed_seq = ? WHERE id = ?",
  );
  const closeAllFrom = db.prepare(
    "UPDATE import_edges SET removed_seq = ? WHERE from_path = ? AND removed_seq IS NULL",
  );
  const openEdge = db.prepare(`
    INSERT INTO import_edges (from_path, to_path, resolved, added_seq, removed_seq)
    VALUES (?, ?, ?, ?, NULL)
  `);

  /** Paths present at `lastSeq`. Rebuilt from history on resume. */
  const present = new Set();
  /**
   * @param {{ path: string, old_path: string|null, status: string }} change
   */
  const applyToPresent = (change) => {
    if (change.status === "D") present.delete(change.path);
    else {
      if (change.status === "R" && change.old_path)
        present.delete(change.old_path);
      present.add(change.path);
    }
  };
  if (lastSeq > 0) {
    for (const change of /** @type {Iterable<{ path: string, old_path: string|null, status: string }>} */ (
      selectChangesUpTo.iterate(lastSeq)
    )) {
      applyToPresent(change);
    }
  }

  let commitsProcessed = 0;
  let edgesAdded = 0;
  let edgesRemoved = 0;
  let unresolved = 0;

  /** @param {string} path */
  const tracked = (path) =>
    languageForPath(path) !== null && !isExcluded(path, config.exclude);

  while (lastSeq < stopAt) {
    const commits = /** @type {Array<{ oid: string, seq: number }>} */ (
      selectCommits.all(lastSeq, stopAt, COMMIT_CHUNK_SIZE)
    );
    if (commits.length === 0) break;

    db.transaction(() => {
      for (const commit of commits) {
        const changes =
          /** @type {Array<{ path: string, old_path: string|null, status: string, new_blob: string|null }>} */ (
            selectChanges.all(commit.oid)
          );
        // Resolve against the files present after this commit.
        for (const change of changes) applyToPresent(change);

        for (const change of changes) {
          if (change.status === "D" || !tracked(change.path)) {
            edgesRemoved += closeAllFrom.run(commit.seq, change.path).changes;
          }
          if (change.status === "R" && change.old_path) {
            edgesRemoved += closeAllFrom.run(
              commit.seq,
              change.old_path,
            ).changes;
          }
          if (
            change.status === "D" ||
            !tracked(change.path) ||
            change.new_blob === null
          ) {
            continue;
          }

          const row =
            /** @type {{ status: string, imports_json: Buffer|null }|undefined} */ (
              selectBlobImports.get(change.new_blob, EXTRACTOR_VERSION)
            );
          if (!row || (row.status !== "ok" && row.status !== "partial")) {
            // Not parsed (or unparseable): keep the file's previous edges.
            continue;
          }
          /** @type {string[]} */
          const specifiers = row.imports_json
            ? JSON.parse(gunzipSync(row.imports_json).toString("utf8"))
            : [];
          /** @type {Map<string, boolean>} */
          const desired = new Map();
          for (const specifier of specifiers) {
            const target = resolveImport(change.path, specifier, (p) =>
              present.has(p),
            );
            if (!target || target.path === change.path) continue;
            if (!desired.has(target.path) || target.resolved) {
              desired.set(target.path, target.resolved);
            }
          }

          const open = /** @type {Array<{ id: number, to_path: string }>} */ (
            selectOpenEdges.all(change.path)
          );
          const openTargets = new Set();
          for (const edge of open) {
            if (desired.has(edge.to_path)) openTargets.add(edge.to_path);
            else {
              closeEdge.run(commit.seq, edge.id);
              edgesRemoved += 1;
            }
          }
          for (const [toPath, resolved] of [...desired].sort((a, b) =>
            a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
          )) {
            if (openTargets.has(toPath)) continue;
            openEdge.run(change.path, toPath, resolved ? 1 : 0, commit.seq);
            edgesAdded += 1;
            if (!resolved) unresolved += 1;
          }
        }
        commitsProcessed += 1;
        lastSeq = commit.seq;
      }
      setMeta.run("imports_last_seq", String(lastSeq));
    })();
    yield;
  }

  return { commitsProcessed, edgesAdded, edgesRemoved, unresolved, lastSeq };
}

/**
 * The import graph at a commit: edges present at `seq`, keyset-paginated by
 * `(from_path, to_path)`.
 * @param {import("better-sqlite3").Database} db
 * @param {number} seq
 * @param {{ after?: { from: string, to: string }|null, limit?: number, includeUnresolved?: boolean, budget?: ReturnType<typeof createQueryBudget> }} [options]
 *   stops at the budget (`budget.exceeded` is then true) with the rows read so far;
 *   the scan follows the primary key, so each step is short
 */
export function importEdgesAtSeq(db, seq, options = {}) {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 1000));
  const after = options.after ?? null;
  return /** @type {{ rows: Array<{ from_path: string, to_path: string, resolved: number, added_seq: number }>, partial: boolean }} */ (
    collectWithBudget(
      db.prepare(
        `
        SELECT from_path, to_path, resolved, added_seq
        FROM import_edges
        WHERE added_seq <= ? AND (removed_seq IS NULL OR removed_seq > ?)
          AND (? = 1 OR resolved = 1)
          AND (from_path, to_path) > (?, ?)
        ORDER BY from_path ASC, to_path ASC
        LIMIT ?
      `,
      ),
      [
        seq,
        seq,
        options.includeUnresolved ? 1 : 0,
        after?.from ?? "",
        after?.to ?? "",
        limit,
      ],
      { maxRows: limit, budget: options.budget ?? createQueryBudget(Infinity) },
    )
  ).rows;
}

/**
 * Resolved import edges present at `seq` that start or end at `path`: what the
 * file imports and what imports it. Both directions use their index
 * (idx_import_edges_from, idx_import_edges_to); at most `limit` edges, sorted.
 * @param {import("better-sqlite3").Database} db
 * @param {number} seq
 * @param {string} path
 * @param {{ limit?: number, budget?: ReturnType<typeof createQueryBudget> }} [options]
 * @returns {Array<{ from_path: string, to_path: string, resolved: number, added_seq: number }>}
 */
export function importEdgesOfPathAtSeq(db, seq, path, options = {}) {
  const limit = Math.max(1, Math.min(options.limit ?? 100, 1000));
  return /** @type {{ rows: Array<{ from_path: string, to_path: string, resolved: number, added_seq: number }>, partial: boolean }} */ (
    collectWithBudget(
      db.prepare(
        `
        SELECT from_path, to_path, resolved, added_seq FROM (
          SELECT from_path, to_path, resolved, added_seq FROM import_edges
          WHERE from_path = ? AND added_seq <= ?
            AND (removed_seq IS NULL OR removed_seq > ?) AND resolved = 1
          UNION
          SELECT from_path, to_path, resolved, added_seq FROM import_edges
          WHERE to_path = ? AND added_seq <= ?
            AND (removed_seq IS NULL OR removed_seq > ?) AND resolved = 1
        )
        ORDER BY from_path ASC, to_path ASC
        LIMIT ?
      `,
      ),
      [path, seq, seq, path, seq, seq, limit],
      { maxRows: limit, budget: options.budget ?? createQueryBudget(Infinity) },
    )
  ).rows;
}
