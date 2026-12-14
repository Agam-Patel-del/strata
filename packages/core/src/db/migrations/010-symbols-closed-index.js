// @ts-check

/**
 * Index symbols by the commit that deleted them. A commit's summary lists the
 * symbols it deleted (`last_commit_seq = ?`), which otherwise scans every symbol.
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_symbols_last_commit
      ON symbols(last_commit_seq) WHERE last_commit_seq IS NOT NULL;
  `);
}
