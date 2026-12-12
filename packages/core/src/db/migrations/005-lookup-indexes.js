// @ts-check

/**
 * - Index lineage edges by target version. Incoming-edge lookups (classification,
 *   symbol history pages) otherwise scan the whole edge table.
 * - Index issues by path, so a symbol's history can count the issues recorded on
 *   its paths during its lifetime (including commits with no version row, such as
 *   commits skipped for symbol indexing).
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_edges_to ON lineage_edges(to_version);
    CREATE INDEX IF NOT EXISTS idx_issues_path ON index_issues(path, commit_oid);
  `);
}
