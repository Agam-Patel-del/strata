// @ts-check

import { gunzipSync } from "node:zlib";
import {
  EXTRACTOR_VERSION,
  collectWithBudget,
  createQueryBudget,
} from "@strata/core";

/**
 * @typedef {object} ResolvedSymbolVersion
 * @property {number} symbolId
 * @property {number} versionId
 * @property {string} path
 * @property {string} qualifiedName
 * @property {string} kind
 * @property {number} startLine
 * @property {number} endLine
 * @property {string|null} commitOid
 * @property {number} commitSeq
 */

/**
 * Resolve symbols enclosing a 1-based line at a path (at HEAD/latest or a given commit OID).
 * @param {import("better-sqlite3").Database} db
 * @param {{ path: string, line: number, commitOid?: string }} query
 * @returns {{ symbol: ResolvedSymbolVersion|null, matches: ResolvedSymbolVersion[] }}
 */
export function resolveSymbolAtLocation(db, query) {
  if (!query.commitOid) {
    const rows =
      /** @type {Array<{ symbol_id: number, version_id: number, path: string, qualified_name: string, kind: string, start_line: number, end_line: number, commit_oid: string, commit_seq: number }>} */ (
        db
          .prepare(
            `
            SELECT ls.symbol_id, ls.version_id, ls.path, ls.qualified_name, ls.kind,
                   ls.start_line, ls.end_line, sv.commit_oid, sv.commit_seq
            FROM lineage_state ls
            JOIN symbol_versions sv ON sv.id = ls.version_id
            WHERE ls.path = ? AND ls.start_line <= ? AND ls.end_line >= ?
            ORDER BY (ls.end_line - ls.start_line) ASC, ls.start_line ASC, ls.symbol_id ASC
            LIMIT 25
          `,
          )
          .all(query.path, query.line, query.line)
      );
    const matches = rows.map((row) => ({
      symbolId: row.symbol_id,
      versionId: row.version_id,
      path: row.path,
      qualifiedName: row.qualified_name,
      kind: row.kind,
      startLine: row.start_line,
      endLine: row.end_line,
      commitOid: row.commit_oid,
      commitSeq: row.commit_seq,
    }));
    return { symbol: matches[0] ?? null, matches };
  }

  const atCommit = getSymbolsAtCommit(db, query.path, query.commitOid);
  if (!atCommit) return { symbol: null, matches: [] };
  const matches = atCommit.symbols
    .filter((sym) => sym.startLine <= query.line && sym.endLine >= query.line)
    .sort(
      (a, b) =>
        a.endLine - a.startLine - (b.endLine - b.startLine) ||
        a.startLine - b.startLine ||
        a.symbolId - b.symbolId,
    )
    .slice(0, 25)
    .map(({ positionSource: _positionSource, ...rest }) => rest);
  return { symbol: matches[0] ?? null, matches };
}

/**
 * @typedef {ResolvedSymbolVersion & { positionSource: "blob"|"version" }} SymbolAtCommit
 */

/**
 * List the symbols alive in `path` at `commitOid` with their line ranges *at that
 * commit*.
 *
 * Symbol identity comes from `symbol_versions` (the latest version of each symbol
 * at or before the commit that lives in `path`). Line ranges come from the parse
 * cache for the file's blob at that commit. A symbol that did not change keeps its
 * old version row, whose lines go stale when code above it moves, but the cached
 * blob snapshot has the exact ranges. Symbols are matched to the snapshot by kind,
 * qualified name and body hash. When no snapshot is available (blob not parsed,
 * e.g. an over-limit commit), the version row's lines are returned and
 * `positionSource` is `"version"`.
 * @param {import("better-sqlite3").Database} db
 * @param {string} path
 * @param {string} commitOid
 * @returns {{ commitOid: string, commitSeq: number, blobOid: string|null, symbols: SymbolAtCommit[] }|null}
 *   `null` when the commit is not indexed.
 */
export function getSymbolsAtCommit(db, path, commitOid) {
  const commitRow = /** @type {{ seq: number }|undefined} */ (
    db.prepare("SELECT seq FROM commits WHERE oid = ?").get(commitOid)
  );
  if (!commitRow) return null;
  const seq = commitRow.seq;

  const rows =
    /** @type {Array<{ symbol_id: number, id: number, path: string, qualified_name: string, kind: string, start_line: number, end_line: number, body_hash: string, commit_oid: string, commit_seq: number }>} */ (
      db
        .prepare(
          `
          SELECT sv.symbol_id, sv.id, sv.path, sv.qualified_name, sv.kind,
                 sv.start_line, sv.end_line, sv.body_hash, sv.commit_oid, sv.commit_seq
          FROM symbol_versions sv
          JOIN symbols s ON s.id = sv.symbol_id
          WHERE sv.path = ?
            AND sv.commit_seq <= ?
            AND sv.commit_seq = (
              SELECT MAX(sv2.commit_seq)
              FROM symbol_versions sv2
              WHERE sv2.symbol_id = sv.symbol_id AND sv2.commit_seq <= ?
            )
            AND (s.last_commit_seq IS NULL OR s.last_commit_seq > ?)
          ORDER BY sv.start_line ASC, sv.symbol_id ASC
        `,
        )
        .all(path, seq, seq, seq)
    );

  const blobRow = /** @type {{ new_blob: string|null }|undefined} */ (
    db
      .prepare(
        `
        SELECT fc.new_blob
        FROM file_changes fc
        JOIN commits c ON c.oid = fc.commit_oid
        WHERE fc.path = ? AND c.seq <= ?
        ORDER BY c.seq DESC
        LIMIT 1
      `,
      )
      .get(path, seq)
  );
  const blobOid = blobRow?.new_blob ?? null;
  const snapshot = blobOid ? loadBlobSnapshot(db, blobOid) : null;

  /** @type {Map<string, Array<{ startLine: number, endLine: number }>>} */
  const positions = new Map();
  for (const sym of snapshot ?? []) {
    const key = `${sym.kind}\u0000${sym.qualifiedName}\u0000${sym.bodyHash}`;
    let list = positions.get(key);
    if (!list) {
      list = [];
      positions.set(key, list);
    }
    list.push({ startLine: sym.startLine, endLine: sym.endLine });
  }

  /** @type {SymbolAtCommit[]} */
  const symbols = rows.map((row) => {
    const key = `${row.kind}\u0000${row.qualified_name}\u0000${row.body_hash}`;
    const position = positions.get(key)?.shift();
    return {
      symbolId: row.symbol_id,
      versionId: row.id,
      path: row.path,
      qualifiedName: row.qualified_name,
      kind: row.kind,
      startLine: position ? position.startLine : row.start_line,
      endLine: position ? position.endLine : row.end_line,
      commitOid: row.commit_oid,
      commitSeq: row.commit_seq,
      positionSource: position ? "blob" : "version",
    };
  });
  symbols.sort((a, b) => a.startLine - b.startLine || a.symbolId - b.symbolId);
  return { commitOid, commitSeq: seq, blobOid, symbols };
}

/**
 * Decode the cached symbol snapshot of a blob, or `null` if it was not parsed.
 * @param {import("better-sqlite3").Database} db
 * @param {string} blobOid
 * @returns {Array<{ qualifiedName: string, kind: string, startLine: number, endLine: number, bodyHash: string }>|null}
 */
function loadBlobSnapshot(db, blobOid) {
  const row =
    /** @type {{ status: string, symbols_json: Buffer|null }|undefined} */ (
      db
        .prepare(
          "SELECT status, symbols_json FROM blob_symbols WHERE blob_oid = ? AND extractor_version = ?",
        )
        .get(blobOid, EXTRACTOR_VERSION)
    );
  if (!row || !row.symbols_json) return null;
  if (row.status !== "ok" && row.status !== "partial") return null;
  return JSON.parse(gunzipSync(row.symbols_json).toString("utf8"));
}

/**
 * Retrieve version timeline and bounded recursive lineage edges for a symbol.
 * @param {import("better-sqlite3").Database} db
 * @param {number} symbolId
 * @param {{ maxDepth?: number, limit?: number }} [options]
 */
export function getSymbolHistory(db, symbolId, options = {}) {
  const maxDepth = options.maxDepth ?? 100;
  const limit = options.limit ?? 500;

  const symbol =
    /** @type {{ id: number, kind: string, first_commit_seq: number, last_commit_seq: number|null }|undefined} */ (
      db
        .prepare(
          "SELECT id, kind, first_commit_seq, last_commit_seq FROM symbols WHERE id = ?",
        )
        .get(symbolId)
    );
  if (!symbol) return null;

  const versions =
    /** @type {Array<{ id: number, symbol_id: number, commit_oid: string, commit_seq: number, path: string, qualified_name: string, kind: string, start_line: number, end_line: number, signature_hash: string, body_hash: string, normalized_hash: string, change_class: string|null, author_name: string|null, authored_at: number, message: string|null }>} */ (
      db
        .prepare(
          `
          SELECT sv.*, c.author_name, c.authored_at, c.message
          FROM symbol_versions sv
          JOIN commits c ON c.oid = sv.commit_oid
          WHERE sv.symbol_id = ?
          ORDER BY sv.commit_seq ASC, sv.id ASC
          LIMIT ?
        `,
        )
        .all(symbolId, limit)
    );

  // Bounded recursive walk of ancestors and descendants with explicit cycle guard
  const edges =
    /** @type {Array<{ from_version: number, to_version: number, type: string, score: number, reason: string, direction: string, depth: number }>} */ (
      db
        .prepare(
          `
          WITH RECURSIVE
            seed(version_id) AS (
              SELECT id FROM symbol_versions WHERE symbol_id = ?
            ),
            ancestors(from_version, to_version, type, score, reason, depth, visited) AS (
              SELECT e.from_version, e.to_version, e.type, e.score, e.reason, 1,
                     ',' || e.to_version || ',' || e.from_version || ','
              FROM lineage_edges e
              JOIN seed s ON e.to_version = s.version_id
              WHERE e.from_version IS NOT NULL AND 1 <= ?
              UNION ALL
              SELECT e.from_version, e.to_version, e.type, e.score, e.reason, a.depth + 1,
                     a.visited || e.from_version || ','
              FROM lineage_edges e
              JOIN ancestors a ON e.to_version = a.from_version
              WHERE e.from_version IS NOT NULL
                AND a.depth < ?
                AND instr(a.visited, ',' || e.from_version || ',') = 0
            ),
            descendants(from_version, to_version, type, score, reason, depth, visited) AS (
              SELECT e.from_version, e.to_version, e.type, e.score, e.reason, 1,
                     ',' || e.from_version || ',' || e.to_version || ','
              FROM lineage_edges e
              JOIN seed s ON e.from_version = s.version_id
              WHERE 1 <= ?
              UNION ALL
              SELECT e.from_version, e.to_version, e.type, e.score, e.reason, d.depth + 1,
                     d.visited || e.to_version || ','
              FROM lineage_edges e
              JOIN descendants d ON e.from_version = d.to_version
              WHERE d.depth < ?
                AND instr(d.visited, ',' || e.to_version || ',') = 0
            ),
            combined AS (
              SELECT from_version, to_version, type, score, reason, 'ancestor' AS direction, MIN(depth) AS depth
              FROM ancestors
              GROUP BY from_version, to_version, type
              UNION ALL
              SELECT from_version, to_version, type, score, reason, 'descendant' AS direction, MIN(depth) AS depth
              FROM descendants
              GROUP BY from_version, to_version, type
            )
          SELECT from_version, to_version, type, score, reason, direction, MIN(depth) AS depth
          FROM combined
          GROUP BY from_version, to_version, type
          ORDER BY to_version ASC, from_version ASC, type ASC
          LIMIT ?
        `,
        )
        .all(symbolId, maxDepth, maxDepth, maxDepth, maxDepth, limit)
    );

  return { symbol, versions, edges };
}

/**
 * Parse a history cursor: `"<commit_seq>:<version_id>"` (keyset), or empty/`"0"`
 * for the first page.
 * @param {string|undefined|null} cursor
 * @returns {{ seq: number, id: number }|null}
 */
export function parseHistoryCursor(cursor) {
  if (!cursor || cursor === "0") return null;
  const match = /^(\d+):(\d+)$/.exec(cursor);
  if (!match) throw new Error(`Invalid history cursor: ${cursor}`);
  return { seq: Number(match[1]), id: Number(match[2]) };
}

/**
 * One page of a symbol's version timeline, keyset-paginated by `(commit_seq, id)`
 * so every page costs the same however long the history is, plus the lineage edges
 * that enter or leave the page's versions (with their evidence).
 *
 * Bounded: at most `limit` versions and `4 * limit` edges, read with `stmt.iterate`
 * under `budgetMs`; if the budget runs out, the rows gathered so far are returned
 * with `partial: true` and `nextCursor` continues from the last returned version.
 * @param {import("better-sqlite3").Database} db
 * @param {number} symbolId
 * @param {{ cursor?: string|null, limit?: number, order?: "asc"|"desc", budgetMs?: number }} [options]
 */
export function getSymbolHistoryPage(db, symbolId, options = {}) {
  const limit = Math.max(1, Math.min(options.limit ?? 50, 1000));
  const order = options.order === "desc" ? "desc" : "asc";
  const budget = createQueryBudget(options.budgetMs ?? 2_000);
  const after = parseHistoryCursor(options.cursor);

  const symbol =
    /** @type {{ id: number, kind: string, first_commit_seq: number, last_commit_seq: number|null }|undefined} */ (
      db
        .prepare(
          "SELECT id, kind, first_commit_seq, last_commit_seq FROM symbols WHERE id = ?",
        )
        .get(symbolId)
    );
  if (!symbol) return null;

  const totalVersions = /** @type {{ n: number }} */ (
    db
      .prepare("SELECT COUNT(*) AS n FROM symbol_versions WHERE symbol_id = ?")
      .get(symbolId)
  ).n;

  const cmp = order === "asc" ? ">" : "<";
  const dir = order === "asc" ? "ASC" : "DESC";
  const versionsStmt = db.prepare(`
    SELECT sv.*, c.author_name, c.authored_at, c.message
    FROM symbol_versions sv
    JOIN commits c ON c.oid = sv.commit_oid
    WHERE sv.symbol_id = ? AND (sv.commit_seq, sv.id) ${cmp} (?, ?)
    ORDER BY sv.commit_seq ${dir}, sv.id ${dir}
    LIMIT ?
  `);
  const page =
    /** @type {{ rows: Array<{ id: number, commit_seq: number } & Record<string, unknown>>, partial: boolean }} */ (
      collectWithBudget(
        versionsStmt,
        [
          symbolId,
          after?.seq ?? (order === "asc" ? -1 : Number.MAX_SAFE_INTEGER),
          after?.id ?? (order === "asc" ? -1 : Number.MAX_SAFE_INTEGER),
          limit + 1,
        ],
        { maxRows: limit + 1, budget },
      )
    );
  const hasMore = page.rows.length > limit || page.partial;
  const versions = page.rows.slice(0, limit);
  const last = versions[versions.length - 1];
  const nextCursor = hasMore && last ? `${last.commit_seq}:${last.id}` : null;

  /** @type {Array<Record<string, unknown>>} */
  let edges = [];
  let edgesPartial = false;
  if (versions.length > 0) {
    const ids = versions.map((v) => v.id);
    const placeholders = ids.map(() => "?").join(", ");
    const edgeStmt = db.prepare(`
      SELECT from_version, to_version, type, score, reason, 'incoming' AS direction
      FROM lineage_edges WHERE to_version IN (${placeholders})
      UNION ALL
      SELECT from_version, to_version, type, score, reason, 'outgoing' AS direction
      FROM lineage_edges
      WHERE from_version IN (${placeholders})
        AND to_version NOT IN (${placeholders})
      ORDER BY to_version ASC, from_version ASC, type ASC
    `);
    const edgeRows = collectWithBudget(edgeStmt, [...ids, ...ids, ...ids], {
      maxRows: limit * 4,
      budget,
    });
    edges = /** @type {Array<Record<string, unknown>>} */ (edgeRows.rows);
    edgesPartial = edgeRows.partial;
  }

  return {
    symbol,
    versions,
    edges,
    totalVersions,
    order,
    nextCursor,
    hasMore,
    partial: page.partial || edgesPartial,
  };
}

/**
 * Summarize stored symbol and lineage edge counts.
 * @param {import("better-sqlite3").Database} db
 */
export function getLineageStats(db) {
  const symbols = /** @type {{ count: number }} */ (
    db.prepare("SELECT COUNT(*) AS count FROM symbols").get()
  ).count;
  const aliveSymbols = /** @type {{ count: number }} */ (
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM symbols WHERE last_commit_seq IS NULL",
      )
      .get()
  ).count;
  const versions = /** @type {{ count: number }} */ (
    db.prepare("SELECT COUNT(*) AS count FROM symbol_versions").get()
  ).count;
  const stateCount = /** @type {{ count: number }} */ (
    db.prepare("SELECT COUNT(*) AS count FROM lineage_state").get()
  ).count;
  const edgeRows = /** @type {Array<{ type: string, count: number }>} */ (
    db
      .prepare(
        "SELECT type, COUNT(*) AS count FROM lineage_edges GROUP BY type ORDER BY type ASC",
      )
      .all()
  );
  /** @type {Record<string, number>} */
  const edgesByType = {};
  let edges = 0;
  for (const row of edgeRows) {
    edgesByType[row.type] = row.count;
    edges += row.count;
  }
  const lastSeqRow = /** @type {{ value: string }|undefined} */ (
    db.prepare("SELECT value FROM meta WHERE key = 'lineage_last_seq'").get()
  );

  return {
    symbols,
    aliveSymbols,
    versions,
    edges,
    edgesByType,
    activeStateCount: stateCount,
    lastSeq: lastSeqRow ? Number(lastSeqRow.value) : 0,
  };
}

/**
 * Index issues that touch a symbol's history, by kind (at most 1,000 counted):
 * issues on a path it lived at during its lifetime (skipped commits leave no
 * version row, so this covers them too); cross-file lineage limits at the commit
 * where it appeared or disappeared, where a missed move would split its
 * history.
 * @param {import("better-sqlite3").Database} db
 * @param {{ id: number, first_commit_seq: number, last_commit_seq: number|null }} symbol
 * @returns {{ count: number, kinds: Array<{ kind: string, count: number }> }}
 */
export function getSymbolIssueSummary(db, symbol) {
  const kinds = /** @type {Array<{ kind: string, count: number }>} */ (
    db
      .prepare(
        `
        SELECT kind, COUNT(*) AS count FROM (
          SELECT ii.kind
          FROM index_issues ii
          JOIN commits c ON c.oid = ii.commit_oid
          WHERE ii.path IN (
              SELECT DISTINCT path FROM symbol_versions WHERE symbol_id = @id
            )
            AND c.seq >= @first
            AND (@last IS NULL OR c.seq <= @last)
          UNION ALL
          SELECT ii.kind
          FROM index_issues ii
          JOIN commits c ON c.oid = ii.commit_oid
          WHERE ii.path = '(cross-file)'
            AND (c.seq = @first OR c.seq = @last)
          LIMIT 1000
        )
        GROUP BY kind
        ORDER BY count DESC, kind ASC
        `,
      )
      .all({
        id: symbol.id,
        first: symbol.first_commit_seq,
        last: symbol.last_commit_seq,
      })
  );
  return { count: kinds.reduce((sum, k) => sum + k.count, 0), kinds };
}
