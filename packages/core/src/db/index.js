// @ts-check

import Database from "better-sqlite3";
import { migrations } from "./migrations/index.js";

export { resetDerivedData, resetHistoryIndex } from "./reset.js";

/**
 * Open a Strata SQLite database and apply any pending numbered migrations.
 * @param {string} filename
 * @returns {import("better-sqlite3").Database}
 */
export function openDatabase(filename) {
  const db = new Database(filename);

  try {
    db.pragma("foreign_keys = ON");
    db.pragma("busy_timeout = 5000");
    db.pragma("journal_mode = WAL");
    db.pragma("synchronous = NORMAL");
    // Sampled ANALYZE, so refreshing planner statistics stays cheap on big tables.
    db.pragma("analysis_limit = 1000");
    migrateDatabase(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Open an existing Strata SQLite database in read-only mode (for API server and read-only queries).
 * @param {string} filename
 * @returns {import("better-sqlite3").Database}
 */
export function openReadOnlyDatabase(filename) {
  const db = new Database(filename, { readonly: true, fileMustExist: true });
  try {
    db.pragma("busy_timeout = 5000");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * Apply pending migrations atomically and reject databases newer than this code.
 * @param {import("better-sqlite3").Database} db
 */
export function migrateDatabase(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    )
  `);

  const currentVersion =
    /** @type {{ version: number | undefined }} */ (
      db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()
    ).version ?? 0;
  const latestVersion = migrations.at(-1)?.version ?? 0;

  if (currentVersion > latestVersion) {
    throw new Error(
      `Database schema version ${currentVersion} is newer than supported version ${latestVersion}`,
    );
  }

  for (const migration of migrations) {
    if (migration.version <= currentVersion) {
      continue;
    }

    const applyMigration = db.transaction(() => {
      migration.up(db);
      db.prepare(
        "INSERT INTO schema_migrations (version, name) VALUES (?, ?)",
      ).run(migration.version, migration.name);
    });
    applyMigration();
  }
}
