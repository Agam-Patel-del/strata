import { describe, expect, it } from "vitest";
import { migrateDatabase, openDatabase, parseConfig } from "../src/index.js";

describe("foundation", () => {
  it("applies defaults and rejects invalid configuration", () => {
    const config = parseConfig({});

    expect(config.history.mode).toBe("first-parent");
    expect(config.limits.maxBlobBytes).toBe(1_048_576);
    expect(config.lineage.weights).toEqual({
      body: 0.6,
      signature: 0.2,
      position: 0.1,
      context: 0.1,
    });
    expect(() => parseConfig({ pipeline: { queueCapacity: 0 } })).toThrow();
    expect(() => parseConfig({ unexpected: true })).toThrow();
  });

  it("opens a database and applies migrations idempotently", () => {
    const db = openDatabase(":memory:");

    try {
      const applied = /** @type {{ version: number, name: string }[]} */ (
        db.prepare("SELECT version, name FROM schema_migrations").all()
      );
      const tables = /** @type {{ name: string }[]} */ (
        db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
          )
          .all()
      ).map((row) => row.name);

      expect(applied).toEqual([
        { version: 1, name: "initial-schema" },
        { version: 2, name: "lineage-state" },
        { version: 3, name: "analysis-tables" },
        { version: 4, name: "incremental-analysis" },
        { version: 5, name: "lookup-indexes" },
        { version: 6, name: "import-graph" },
        { version: 7, name: "issue-indexes" },
        { version: 8, name: "body-normalized-hash" },
        { version: 9, name: "identifier-hashes" },
        { version: 10, name: "symbols-closed-index" },
      ]);
      expect(tables).toContain("commits");
      expect(tables).toContain("symbol_versions");
      expect(tables).toContain("lineage_state");
      expect(tables).toContain("index_issues");
      expect(tables).toContain("files");
      expect(tables).toContain("szz_links");
      expect(tables).toContain("suspects");

      migrateDatabase(db);
      const migrationCount = /** @type {{ count: number }} */ (
        db.prepare("SELECT COUNT(*) AS count FROM schema_migrations").get()
      ).count;
      expect(migrationCount).toBe(10);
      expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
    } finally {
      db.close();
    }
  });
});
