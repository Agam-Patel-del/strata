// @ts-check

/**
 * Create the initial Strata index schema.
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    CREATE TABLE meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE commits (
      oid TEXT PRIMARY KEY,
      seq INTEGER NOT NULL UNIQUE,
      author_name TEXT,
      author_email TEXT,
      authored_at INTEGER NOT NULL,
      committed_at INTEGER NOT NULL,
      message TEXT,
      is_merge INTEGER NOT NULL DEFAULT 0,
      file_count INTEGER NOT NULL DEFAULT 0,
      skipped_reason TEXT
    );

    CREATE TABLE commit_parents (
      commit_oid TEXT NOT NULL REFERENCES commits(oid),
      parent_oid TEXT NOT NULL,
      ord INTEGER NOT NULL,
      PRIMARY KEY (commit_oid, ord)
    );

    CREATE TABLE file_changes (
      commit_oid TEXT NOT NULL REFERENCES commits(oid),
      path TEXT NOT NULL,
      old_path TEXT,
      status TEXT NOT NULL,
      similarity INTEGER,
      old_blob TEXT,
      new_blob TEXT,
      PRIMARY KEY (commit_oid, path)
    );

    CREATE TABLE blob_symbols (
      blob_oid TEXT NOT NULL,
      extractor_version INTEGER NOT NULL,
      language TEXT NOT NULL,
      status TEXT NOT NULL,
      symbols_json BLOB,
      PRIMARY KEY (blob_oid, extractor_version)
    );

    CREATE TABLE symbols (
      id INTEGER PRIMARY KEY,
      kind TEXT NOT NULL,
      first_commit_seq INTEGER NOT NULL,
      last_commit_seq INTEGER
    );

    CREATE TABLE symbol_versions (
      id INTEGER PRIMARY KEY,
      symbol_id INTEGER NOT NULL REFERENCES symbols(id),
      commit_oid TEXT NOT NULL REFERENCES commits(oid),
      commit_seq INTEGER NOT NULL,
      path TEXT NOT NULL,
      qualified_name TEXT NOT NULL,
      kind TEXT NOT NULL,
      start_line INTEGER,
      end_line INTEGER,
      signature_hash TEXT,
      body_hash TEXT,
      normalized_hash TEXT,
      change_class TEXT
    );

    CREATE TABLE lineage_edges (
      from_version INTEGER REFERENCES symbol_versions(id),
      to_version INTEGER NOT NULL REFERENCES symbol_versions(id),
      type TEXT NOT NULL,
      score REAL NOT NULL,
      reason TEXT NOT NULL,
      PRIMARY KEY (from_version, to_version, type)
    );

    CREATE TABLE cochange (
      a INTEGER REFERENCES symbols(id),
      b INTEGER REFERENCES symbols(id),
      level TEXT,
      support INTEGER,
      confidence_ab REAL,
      confidence_ba REAL,
      weight REAL,
      PRIMARY KEY (a, b, level)
    );

    CREATE TABLE import_edges (
      commit_seq INTEGER,
      from_path TEXT,
      to_path TEXT
    );

    CREATE TABLE index_issues (
      id INTEGER PRIMARY KEY,
      commit_oid TEXT REFERENCES commits(oid),
      path TEXT,
      blob_oid TEXT,
      stage TEXT,
      kind TEXT,
      detail TEXT
    );

    CREATE INDEX idx_sv_symbol ON symbol_versions(symbol_id, commit_seq);
    CREATE INDEX idx_sv_path ON symbol_versions(path, commit_seq);
    CREATE INDEX idx_sv_commit ON symbol_versions(commit_seq);
    CREATE INDEX idx_fc_path ON file_changes(path);
  `);
}
