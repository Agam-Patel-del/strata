// @ts-check

/**
 * Store identifier-preserving hashes per version: `exact_token_hash` (identifiers
 * kept) and `alpha_hash` (identifiers used two or more times numbered by first use).
 * The normalized hash maps every identifier to one token, so `a + b` -> `a + c` or
 * `g()` -> `h()` looked like formatting; these tell such edits from formatting and
 * from consistent local renames. NULL for versions indexed before this migration.
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    ALTER TABLE symbol_versions ADD COLUMN exact_token_hash TEXT;
    ALTER TABLE symbol_versions ADD COLUMN alpha_hash TEXT;
  `);
}
