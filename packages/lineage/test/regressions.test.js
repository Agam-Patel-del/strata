import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "@strata/core";
import {
  buildLineage,
  getSymbolHistoryPage,
  getSymbolsAtCommit,
  resolveSymbolAtLocation,
} from "../src/index.js";
import { FixtureRepoBuilder } from "../../../fixtures/build-lineage-fixtures.js";

/** @type {Array<() => void>} */
const cleanups = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** @param {string} prefix */
function setup(prefix) {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const db = openDatabase(":memory:");
  cleanups.push(() => {
    db.close();
    rmSync(repo, { recursive: true, force: true });
  });
  return { repo, db, builder: new FixtureRepoBuilder(repo) };
}

describe("symbol positions at historical commits (H7)", () => {
  it("returns line ranges as of the requested commit for symbols that only shifted", async () => {
    const { repo, db, builder } = setup("strata-lineage-pos-");
    builder.write(
      "lib.js",
      [
        "export function grow(x) {",
        "  return x;",
        "}",
        "export function stay(y) {",
        "  return y * 2;",
        "}",
      ].join("\n") + "\n",
    );
    const c1 = builder.commit("c1");
    builder.write(
      "lib.js",
      [
        "export function grow(x) {",
        "  const a = x + 1;",
        "  const b = a + 1;",
        "  const c = b + 1;",
        "  return c;",
        "}",
        "export function stay(y) {",
        "  return y * 2;",
        "}",
      ].join("\n") + "\n",
    );
    const c2 = builder.commit("c2: grow gets longer, stay only shifts");

    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    // `stay` has no new version at c2, so its stored row still says lines 4-6.
    const atC2 = getSymbolsAtCommit(db, "lib.js", c2);
    const stayAtC2 = atC2?.symbols.find((s) => s.qualifiedName === "stay");
    expect(stayAtC2).toMatchObject({
      startLine: 7,
      endLine: 9,
      positionSource: "blob",
    });

    const resolved = resolveSymbolAtLocation(db, {
      path: "lib.js",
      line: 8,
      commitOid: c2,
    });
    expect(resolved.symbol?.qualifiedName).toBe("stay");

    // At c1 the original ranges apply, and line 8 is outside every symbol.
    const atC1 = getSymbolsAtCommit(db, "lib.js", c1);
    expect(
      atC1?.symbols.map((s) => [s.qualifiedName, s.startLine, s.endLine]),
    ).toEqual([
      ["grow", 1, 3],
      ["stay", 4, 6],
    ]);
    expect(
      resolveSymbolAtLocation(db, { path: "lib.js", line: 8, commitOid: c1 })
        .symbol,
    ).toBeNull();

    // Unknown commit.
    expect(getSymbolsAtCommit(db, "lib.js", "f".repeat(40))).toBeNull();
  });
});

describe("excluded duplicate blobs (C3)", () => {
  it("indexes symbols of a source file whose content first appeared in dist/", async () => {
    const { repo, db, builder } = setup("strata-lineage-excl-");
    const body = "export function shared(x) {\n  return x * 3;\n}\n";
    builder.write("dist/b.js", body);
    builder.commit("build output first");
    builder.write("src/b.js", body);
    builder.commit("source copy");

    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    expect(
      db.prepare("SELECT path, qualified_name FROM lineage_state").all(),
    ).toEqual([{ path: "src/b.js", qualified_name: "shared" }]);
  });
});

describe("long symbol histories (H6)", () => {
  it("pages through every version, oldest-first and newest-first", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-long-history-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    const builder = new FixtureRepoBuilder(repo);
    for (let i = 0; i < 260; i += 1) {
      builder.write(
        "lib.js",
        `export function hot(x) {\n  return x + ${i};\n}\n`,
      );
      builder.commit(`c${i}`);
    }
    const db = openDatabase(":memory:");
    cleanups.push(() => db.close());
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    const symbolId = /** @type {{ id: number }} */ (
      db.prepare("SELECT id FROM symbols").get()
    ).id;

    for (const order of /** @type {const} */ (["asc", "desc"])) {
      /** @type {number[]} */
      const seqs = [];
      /** @type {string|null} */
      let cursor = null;
      let pages = 0;
      do {
        const page =
          /** @type {NonNullable<ReturnType<typeof getSymbolHistoryPage>>} */ (
            getSymbolHistoryPage(db, symbolId, { cursor, limit: 100, order })
          );
        expect(page.totalVersions).toBe(260);
        expect(page.partial).toBe(false);
        for (const v of page.versions)
          seqs.push(/** @type {number} */ (v.commit_seq));
        // Every version after the first has its incoming edge on the same page.
        expect(page.edges.length).toBeGreaterThanOrEqual(
          page.versions.length - 1,
        );
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor);
      expect(pages).toBe(3);
      expect(seqs).toHaveLength(260);
      const sorted = [...seqs].sort((a, b) => a - b);
      expect(seqs).toEqual(order === "asc" ? sorted : sorted.reverse());
    }
  }, 120_000);

  it("returns partial results instead of running past the budget", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-budget-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    const builder = new FixtureRepoBuilder(repo);
    builder.write("lib.js", "export function f() {\n  return 1;\n}\n");
    builder.commit("c1");
    const db = openDatabase(":memory:");
    cleanups.push(() => db.close());
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    const symbolId = /** @type {{ id: number }} */ (
      db.prepare("SELECT id FROM symbols").get()
    ).id;
    const page = getSymbolHistoryPage(db, symbolId, { budgetMs: -1 });
    expect(page?.partial).toBe(true);
    expect(page?.hasMore).toBe(true);
  });
});

describe("rename detection (M1, aliases)", () => {
  /** @param {import("better-sqlite3").Database} db */
  const edges = (db) =>
    /** @type {Array<{ type: string, reason: string, from_name: string, to_name: string }>} */ (
      db
        .prepare(
          `SELECT e.type, e.reason, a.qualified_name AS from_name,
                  b.qualified_name AS to_name
           FROM lineage_edges e
           JOIN symbol_versions a ON a.id = e.from_version
           JOIN symbol_versions b ON b.id = e.to_version
           WHERE a.qualified_name <> b.qualified_name`,
        )
        .all()
    );

  it("matches a renamed declaration with an unchanged body by its body hash", async () => {
    const { repo, db, builder } = setup("strata-lineage-rename-");
    const body = "(a, b) {\n  const total = a + b;\n  return total * 2;\n}\n";
    builder.write("lib.js", `export function sum${body}`);
    builder.commit("c1");
    builder.write("lib.js", `export function addTwice${body}`);
    builder.commit("c2: rename");
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    const renamed = edges(db);
    expect(renamed).toHaveLength(1);
    expect(renamed[0]).toMatchObject({
      type: "renamed",
      from_name: "sum",
      to_name: "addTwice",
    });
    expect(renamed[0].reason).toContain("identical body hash");
  });

  it("follows a rename that keeps the old name as an alias, even with a new body", async () => {
    const { repo, db, builder } = setup("strata-lineage-alias-");
    builder.write(
      "req.js",
      "req.acceptsEncoding = function (encoding) {\n  return !!~this.accepted.indexOf(encoding);\n};\n",
    );
    builder.commit("c1");
    builder.write(
      "req.js",
      "req.acceptsEncoding = // backwards compatibility\nreq.acceptsEncodings = function () {\n  var accept = accepts(this);\n  return accept.encodings.apply(accept, arguments);\n};\n",
    );
    builder.commit("c2: rename, keep alias");
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    const renamed = edges(db);
    expect(renamed).toHaveLength(1);
    expect(renamed[0]).toMatchObject({
      type: "renamed",
      from_name: "req.acceptsEncoding",
      to_name: "req.acceptsEncodings",
    });
    expect(renamed[0].reason).toContain("kept as an alias");
  });
});
