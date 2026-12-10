// @ts-check

/**
 * Add checkpointed current-symbol lineage state storage.
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    CREATE TABLE lineage_state (
      symbol_id INTEGER PRIMARY KEY REFERENCES symbols(id),
      version_id INTEGER NOT NULL REFERENCES symbol_versions(id),
      path TEXT NOT NULL,
      qualified_name TEXT NOT NULL,
      kind TEXT NOT NULL,
      start_line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      signature_hash TEXT NOT NULL,
      body_hash TEXT NOT NULL,
      normalized_hash TEXT NOT NULL,
      sketch BLOB NOT NULL,
      token_count INTEGER NOT NULL
    );

    CREATE INDEX idx_lineage_state_path ON lineage_state(path);
  `);
}
