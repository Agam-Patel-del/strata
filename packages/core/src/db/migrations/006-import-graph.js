// @ts-check

/**
 * Import graph storage.
 *
 * - `blob_symbols.imports_json`: gzip JSON array of a blob's import specifiers
 *   (extractor version 3).
 * - `import_edges` is replaced. The old table held one row per edge per commit
 *   (a full snapshot per commit) and was never populated. Edges are now stored
 *   once with the commit range they exist in: an edge is present at commit
 *   `seq` when `added_seq <= seq` and (`removed_seq` is null or `removed_seq > seq`).
 *   `resolved = 0` marks a relative import whose target file did not exist at
 *   `added_seq` (`to_path` is then the normalized specifier).
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    ALTER TABLE blob_symbols ADD COLUMN imports_json BLOB;

    DROP TABLE import_edges;
    CREATE TABLE import_edges (
      id INTEGER PRIMARY KEY,
      from_path TEXT NOT NULL,
      to_path TEXT NOT NULL,
      resolved INTEGER NOT NULL,
      added_seq INTEGER NOT NULL,
      removed_seq INTEGER
    );
    CREATE INDEX idx_import_edges_open ON import_edges(from_path, removed_seq);
    CREATE INDEX idx_import_edges_from ON import_edges(from_path, to_path, added_seq);
    CREATE INDEX idx_import_edges_to ON import_edges(to_path, added_seq);
  `);
}
