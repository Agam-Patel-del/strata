// @ts-check

/**
 * Index issues by commit and by blob. Stages look issues up by commit (co-change
 * deduplication) and by blob (lineage reads a skipped blob's reason); without these
 * indexes each lookup scans the whole table, which is quadratic when a commit
 * records an issue per file (a skipped 100,000-file commit).
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_issues_commit ON index_issues(commit_oid, stage, kind);
    CREATE INDEX IF NOT EXISTS idx_issues_blob ON index_issues(blob_oid, stage);
  `);
}
