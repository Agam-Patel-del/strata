// @ts-check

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

  const commitRow = /** @type {{ seq: number }|undefined} */ (
    db.prepare("SELECT seq FROM commits WHERE oid = ?").get(query.commitOid)
  );
  if (!commitRow) return { symbol: null, matches: [] };

  const seq = commitRow.seq;
  const rows =
    /** @type {Array<{ symbol_id: number, id: number, path: string, qualified_name: string, kind: string, start_line: number, end_line: number, commit_oid: string, commit_seq: number }>} */ (
      db
        .prepare(
          `
          SELECT sv.symbol_id, sv.id, sv.path, sv.qualified_name, sv.kind,
                 sv.start_line, sv.end_line, sv.commit_oid, sv.commit_seq
          FROM symbol_versions sv
          JOIN symbols s ON s.id = sv.symbol_id
          WHERE sv.commit_seq = (
            SELECT MAX(sv2.commit_seq)
            FROM symbol_versions sv2
            WHERE sv2.symbol_id = sv.symbol_id AND sv2.commit_seq <= ?
          )
          AND sv.path = ?
          AND s.first_commit_seq <= ?
          AND (s.last_commit_seq IS NULL OR s.last_commit_seq > ?)
          AND sv.start_line <= ?
          AND sv.end_line >= ?
          ORDER BY (sv.end_line - sv.start_line) ASC, sv.start_line ASC, sv.symbol_id ASC
          LIMIT 25
        `,
        )
        .all(seq, query.path, seq, seq, query.line, query.line)
    );

  const matches = rows.map((row) => ({
    symbolId: row.symbol_id,
    versionId: row.id,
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
