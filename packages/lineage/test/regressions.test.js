import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "@strata/core";
import {
  buildLineage,
  getSymbolHistoryPage,
  getSymbolIssueSummary,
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

describe("name evidence for rewritten symbols", () => {
  /** @param {import("better-sqlite3").Database} db */
  const links = (db) =>
    /** @type {Array<{ type: string, reason: string, from: string, to: string }>} */ (
      db
        .prepare(
          `SELECT e.type, e.reason,
                  a.path || ':' || a.qualified_name AS "from",
                  b.path || ':' || b.qualified_name AS "to"
           FROM lineage_edges e
           JOIN symbol_versions a ON a.id = e.from_version
           JOIN symbol_versions b ON b.id = e.to_version
           ORDER BY b.commit_seq, b.path, b.start_line`,
        )
        .all()
    );
  /** @param {string} repo @param {import("better-sqlite3").Database} db */
  const run = async (repo, db) => {
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    return links(db);
  };

  it("follows a helper moved to a new file and rewritten, with its callback", async () => {
    const { repo, db, builder } = setup("strata-lineage-namemove-");
    builder.write(
      "time.js",
      [
        "export const timeout = (ms) => ms * 2;",
        "",
        "export const delay = async (ms) => new Promise((resolve) => {",
        "  setTimeout(resolve, ms);",
        "});",
        "",
      ].join("\n"),
    );
    builder.commit("c1");
    builder.write("time.js", "export const timeout = (ms) => ms * 2;\n");
    builder.write(
      "delay.js",
      [
        "export default async function delay(ms, { signal }) {",
        "  return new Promise((resolve, reject) => {",
        "    if (signal && signal.aborted) {",
        "      reject(new Error('aborted'));",
        "      return;",
        "    }",
        "    const id = setTimeout(() => {",
        "      signal?.removeEventListener('abort', onAbort);",
        "      resolve();",
        "    }, ms);",
        "    function onAbort() {",
        "      clearTimeout(id);",
        "      reject(new Error('aborted'));",
        "    }",
        "    signal?.addEventListener('abort', onAbort, { once: true });",
        "  });",
        "}",
        "",
      ].join("\n"),
    );
    builder.commit("c2: move delay and support abort signals");
    const all = await run(repo, db);
    expect(all).toContainEqual(
      expect.objectContaining({
        type: "moved",
        from: "time.js:delay",
        to: "delay.js:delay",
      }),
    );
    expect(all.find((e) => e.to === "delay.js:delay")?.reason).toContain(
      "only delay deleted and only delay added",
    );
    expect(all).toContainEqual(
      expect.objectContaining({
        type: "moved",
        from: "time.js:<anon@delay:1>",
        to: "delay.js:<anon@delay:1>",
      }),
    );
  });

  it("follows a rename with a rewrite when callers switch to the new name", async () => {
    const { repo, db, builder } = setup("strata-lineage-refswitch-");
    builder.write(
      "accept.js",
      [
        "function quality(str) {",
        "  var parts = str.split(';');",
        "  var q = parts[1] ? parseFloat(parts[1].split('=')[1]) : 1;",
        "  return { value: parts[0], quality: q };",
        "}",
        "",
        "export function parse(str) {",
        "  return str.split(',').map(quality).filter(function (obj) {",
        "    return obj.quality;",
        "  });",
        "}",
        "",
      ].join("\n"),
    );
    builder.commit("c1");
    builder.write(
      "accept.js",
      [
        "function acceptParams(str) {",
        "  var parts = str.split(';');",
        "  var ret = { value: parts[0], quality: 1, params: {} };",
        "  for (var i = 1; i < parts.length; ++i) {",
        "    var pms = parts[i].split('=');",
        "    if (pms[0] === 'q') ret.quality = parseFloat(pms[1]);",
        "    else ret.params[pms[0]] = pms[1];",
        "  }",
        "  return ret;",
        "}",
        "",
        "export function parse(str) {",
        "  return str.split(',').map(acceptParams).filter(function (obj) {",
        "    return obj.quality;",
        "  });",
        "}",
        "",
      ].join("\n"),
    );
    builder.commit("c2: accept params");
    const all = await run(repo, db);
    const edge = all.find((e) => e.to === "accept.js:acceptParams");
    expect(edge).toMatchObject({
      type: "renamed",
      from: "accept.js:quality",
    });
    expect(edge?.reason).toContain(
      "references switched from quality to acceptParams in parse",
    );
  });

  it("does not link a replaced method to an unrelated new one in the same class", async () => {
    const { repo, db, builder } = setup("strata-lineage-replace-");
    builder.write(
      "box.js",
      [
        "export class Box {",
        "  size() {",
        "    return this.items.length;",
        "  }",
        "  clear() {",
        "    this.items = [];",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    builder.commit("c1");
    builder.write(
      "box.js",
      [
        "export class Box {",
        "  render(target) {",
        "    for (const item of this.items) {",
        "      target.append(String(item));",
        "    }",
        "    return target;",
        "  }",
        "  clear() {",
        "    this.items = [];",
        "  }",
        "}",
        "",
      ].join("\n"),
    );
    builder.commit("c2: drop size, add render");
    const all = await run(repo, db);
    expect(all.some((e) => e.from === "box.js:Box.size")).toBe(false);
  });

  it("does not guess when several names switched and the names do not tell", async () => {
    const { repo, db, builder } = setup("strata-lineage-ambiguous-");
    builder.write(
      "ops.js",
      [
        "function alpha(x) { return x + 1; }",
        "function beta(x) { return x * 2; }",
        "export function run(x) { return alpha(x) + beta(x); }",
        "",
      ].join("\n"),
    );
    builder.commit("c1");
    builder.write(
      "ops.js",
      [
        "function gamma(list) { return list.map((v) => v - 3).join(','); }",
        "function delta(text) { return text.trim().toUpperCase(); }",
        "export function run(x) { return gamma(x) + delta(x); }",
        "",
      ].join("\n"),
    );
    builder.commit("c2: new helpers");
    const all = await run(repo, db);
    // (The merge tier may still relate these tiny bodies by shared tokens; name
    // evidence alone must not pick a pairing.)
    expect(all.filter((e) => e.reason.includes("references switched"))).toEqual(
      [],
    );
  });

  it("breaks a tie by the words two names share", async () => {
    const { repo, db, builder } = setup("strata-lineage-tiebreak-");
    builder.write(
      "client.js",
      [
        "const cloneRetryOptions = (retry) => ({ ...retry, methods: [...retry.methods] });",
        "const cloneSearchParametersForInitHook = (params) => Array.isArray(params) ? params.map((p) => [...p]) : params;",
        "export function cloneInit(options) {",
        "  return { retry: cloneRetryOptions(options.retry), searchParams: cloneSearchParametersForInitHook(options.searchParams) };",
        "}",
        "",
      ].join("\n"),
    );
    builder.commit("c1");
    builder.write(
      "client.js",
      [
        "import { cloneSearchParameters } from './merge.js';",
        "export function cloneInit(options) {",
        "  return { retry: options.retry, searchParams: cloneSearchParameters(options.searchParams) };",
        "}",
        "",
      ].join("\n"),
    );
    builder.write(
      "merge.js",
      [
        "export const cloneSearchParameters = (value) => {",
        "  if (!Array.isArray(value)) return value instanceof URLSearchParams ? new URLSearchParams(value) : value;",
        "  const copy = [];",
        "  for (const pair of value) copy.push([pair[0], pair[1]]);",
        "  return copy;",
        "};",
        "",
      ].join("\n"),
    );
    builder.commit("c2: shared clone helper");
    const all = await run(repo, db);
    expect(all).toContainEqual(
      expect.objectContaining({
        type: "moved",
        from: "client.js:cloneSearchParametersForInitHook",
        to: "merge.js:cloneSearchParameters",
      }),
    );
    expect(all.some((e) => e.from === "client.js:cloneRetryOptions")).toBe(
      false,
    );
  });
});

describe("issues touching a symbol's history", () => {
  /** @param {import("better-sqlite3").Database} db @param {string} name */
  const symbolNamed = (db, name) =>
    /** @type {{ id: number, first_commit_seq: number, last_commit_seq: number|null }} */ (
      db
        .prepare(
          `SELECT s.id, s.first_commit_seq, s.last_commit_seq FROM symbols s
           WHERE s.id = (SELECT symbol_id FROM symbol_versions WHERE qualified_name = ? LIMIT 1)`,
        )
        .get(name)
    );

  it("counts a cross-file lineage limit where the symbol appeared, not elsewhere", async () => {
    const { repo, db, builder } = setup("strata-lineage-issues-x-");
    builder.write("a.js", "export function one() {\n  return 1;\n}\n");
    builder.commit("c1");
    builder.write("b.js", "export function two() {\n  return 2;\n}\n");
    builder.commit("c2");
    builder.write("c.js", "export function three() {\n  return 3;\n}\n");
    builder.commit("c3");
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    const two = symbolNamed(db, "two");
    const c2 = /** @type {{ oid: string }} */ (
      db
        .prepare("SELECT oid FROM commits WHERE seq = ?")
        .get(two.first_commit_seq)
    ).oid;
    db.prepare(
      `INSERT INTO index_issues (commit_oid, path, blob_oid, stage, kind, detail)
       VALUES (?, '(cross-file)', NULL, 'lineage', 'candidate_limit_exceeded', 'test')`,
    ).run(c2);

    expect(getSymbolIssueSummary(db, two).kinds).toEqual([
      { kind: "candidate_limit_exceeded", count: 1 },
    ]);
    expect(getSymbolIssueSummary(db, symbolNamed(db, "one")).count).toBe(0);
    expect(getSymbolIssueSummary(db, symbolNamed(db, "three")).count).toBe(0);
  });
});
