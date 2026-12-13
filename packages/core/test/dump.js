// @ts-check

// Test helper shared across packages (not a test file).

/**
 * Every table and every row, sorted by all columns, so two databases compare equal
 * exactly when they hold the same data (meta and checkpoints included).
 * @param {import("better-sqlite3").Database} db
 */
export function dumpDatabase(db) {
  /** @type {Record<string, unknown[]>} */
  const dump = {};
  const tables = /** @type {Array<{ name: string }>} */ (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
  );
  for (const { name } of tables) {
    const columns = /** @type {Array<{ name: string }>} */ (
      db.prepare(`PRAGMA table_info(${name})`).all()
    ).map((c) => c.name);
    dump[name] = db
      .prepare(`SELECT * FROM ${name} ORDER BY ${columns.join(", ")}`)
      .all();
  }
  return dump;
}
