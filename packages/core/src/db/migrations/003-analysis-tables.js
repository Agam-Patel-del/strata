// @ts-check

/**
 * Add analysis tables for file-level co-change, SZZ links, and regression suspects.
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    CREATE TABLE files (
      id INTEGER PRIMARY KEY,
      path TEXT NOT NULL UNIQUE
    );

    DROP TABLE cochange;
    CREATE TABLE cochange (
      a INTEGER NOT NULL,
      b INTEGER NOT NULL,
      level TEXT NOT NULL,
      support INTEGER NOT NULL,
      confidence_ab REAL NOT NULL,
      confidence_ba REAL NOT NULL,
      weight REAL NOT NULL,
      PRIMARY KEY (a, b, level)
    );
    CREATE INDEX idx_cochange_a ON cochange(level, a, weight DESC);
    CREATE INDEX idx_cochange_b ON cochange(level, b, weight DESC);

    CREATE TABLE cochange_counts (
      item_id INTEGER NOT NULL,
      level TEXT NOT NULL,
      commit_count INTEGER NOT NULL,
      PRIMARY KEY (item_id, level)
    );

    CREATE TABLE cochange_pairs (
      a INTEGER NOT NULL,
      b INTEGER NOT NULL,
      level TEXT NOT NULL,
      support INTEGER NOT NULL,
      decayed_support REAL NOT NULL,
      PRIMARY KEY (a, b, level)
    );

    CREATE TABLE szz_links (
      id INTEGER PRIMARY KEY,
      fix_commit_oid TEXT NOT NULL REFERENCES commits(oid),
      fix_commit_seq INTEGER NOT NULL,
      suspect_commit_oid TEXT NOT NULL REFERENCES commits(oid),
      suspect_commit_seq INTEGER NOT NULL,
      symbol_id INTEGER REFERENCES symbols(id),
      path TEXT NOT NULL,
      blamed_lines INTEGER NOT NULL,
      evidence_json TEXT NOT NULL
    );
    CREATE UNIQUE INDEX idx_szz_unique
      ON szz_links(fix_commit_oid, suspect_commit_oid, path, COALESCE(symbol_id, 0));
    CREATE INDEX idx_szz_symbol ON szz_links(symbol_id, suspect_commit_seq);
    CREATE INDEX idx_szz_suspect ON szz_links(suspect_commit_oid);

    CREATE TABLE suspects (
      symbol_id INTEGER NOT NULL REFERENCES symbols(id),
      commit_oid TEXT NOT NULL REFERENCES commits(oid),
      commit_seq INTEGER NOT NULL,
      score REAL NOT NULL,
      rank INTEGER NOT NULL,
      label TEXT NOT NULL DEFAULT 'suspect',
      evidence_json TEXT NOT NULL,
      PRIMARY KEY (symbol_id, commit_oid)
    );
    CREATE INDEX idx_suspects_symbol ON suspects(symbol_id, rank ASC);
  `);
}
