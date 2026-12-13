// @ts-check

/**
 * Store a normalized hash of each version's body alone (the `body` field, without
 * the signature), so classification can tell a signature-only change from one that
 * also changed the body. Versions written before this migration have NULL, and
 * classification falls back to its previous rule for them.
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    ALTER TABLE symbol_versions ADD COLUMN body_normalized_hash TEXT;
  `);
}
