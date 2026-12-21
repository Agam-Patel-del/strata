import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  indexRepository,
  openDatabase,
  openReadOnlyDatabase,
  parseConfig,
} from "@strata/core";
import { buildLineage } from "@strata/lineage";
import { analyzeRepository } from "@strata/analysis";
import { FixtureRepoBuilder } from "../../../fixtures/build-lineage-fixtures.js";
import { startServer } from "../src/index.js";

/** @type {Array<() => Promise<void>|void>} */
const cleanups = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("GET /api/file at a historical commit (H7)", () => {
  it("returns symbol ranges for that commit's content, not HEAD's", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-srv-file-"));
    const dbDir = mkdtempSync(join(tmpdir(), "strata-srv-file-db-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    cleanups.push(() => rmSync(dbDir, { recursive: true, force: true }));

    const builder = new FixtureRepoBuilder(repo);
    builder.write("lib.js", "export function stay(y) {\n  return y * 2;\n}\n");
    const c1 = builder.commit("c1");
    builder.write(
      "lib.js",
      "export function added() {\n  return 0;\n}\nexport function stay(y) {\n  return y * 2;\n}\n",
    );
    const c2 = builder.commit("c2: prepend a function");

    const dbPath = join(dbDir, "index.db");
    const db = openDatabase(dbPath);
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    db.close();

    const handle = await startServer({ dbPath, repoPath: repo, port: 0 });
    cleanups.push(() => handle.close());
    const base = `http://127.0.0.1:${handle.port}`;

    const atC1 = await (
      await fetch(`${base}/api/file?path=lib.js&commit=${c1}`)
    ).json();
    expect(atC1.content).toBe(
      "export function stay(y) {\n  return y * 2;\n}\n",
    );
    expect(
      atC1.symbols.map((/** @type {any} */ s) => [
        s.qualifiedName,
        s.startLine,
        s.endLine,
      ]),
    ).toEqual([["stay", 1, 3]]);

    const atC2 = await (
      await fetch(`${base}/api/file?path=lib.js&commit=${c2}`)
    ).json();
    expect(
      atC2.symbols.map((/** @type {any} */ s) => [
        s.qualifiedName,
        s.startLine,
        s.endLine,
      ]),
    ).toEqual([
      ["added", 1, 3],
      ["stay", 4, 6],
    ]);

    const missing = await fetch(
      `${base}/api/file?path=lib.js&commit=${"a".repeat(40)}`,
    );
    expect(missing.status).toBe(404);
  });
});

describe("GET /api/symbol/:id/history issue surfacing (H10)", () => {
  it("counts stale-state issues from commits skipped for symbol indexing", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-srv-skip-"));
    const dbDir = mkdtempSync(join(tmpdir(), "strata-srv-skip-db-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    cleanups.push(() => rmSync(dbDir, { recursive: true, force: true }));

    const builder = new FixtureRepoBuilder(repo);
    builder.write("b.js", "export function stale() {\n  return 1;\n}\n");
    builder.commit("c1");
    // Over the file cap: skipped for symbol indexing, b.js's new blob never parsed.
    builder.write("b.js", "export function stale() {\n  return 2;\n}\n");
    builder.write("x.js", "export const x = 1;\n");
    builder.write("y.js", "export const y = 1;\n");
    builder.commit("c2 mass commit");

    const dbPath = join(dbDir, "index.db");
    const db = openDatabase(dbPath);
    const config = parseConfig({ limits: { maxFilesPerCommitForSymbols: 2 } });
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    const symbolId = /** @type {{ symbol_id: number }} */ (
      db
        .prepare(
          "SELECT symbol_id FROM symbol_versions WHERE qualified_name = 'stale'",
        )
        .get()
    ).symbol_id;
    db.close();

    const handle = await startServer({ dbPath, repoPath: repo, port: 0 });
    cleanups.push(() => handle.close());
    const history = await (
      await fetch(
        `http://127.0.0.1:${handle.port}/api/symbol/${symbolId}/history`,
      )
    ).json();
    // Only one version row (c1), but the skipped c2 left it stale: flagged.
    expect(history.totalVersions).toBe(1);
    expect(history.issueCount).toBeGreaterThanOrEqual(1);
    expect(history.partial).toBe(true);
  });
});

describe("GET /api/graph/dependencies (H1)", () => {
  it("serves the import graph extracted from the repository at each commit", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-srv-deps-"));
    const dbDir = mkdtempSync(join(tmpdir(), "strata-srv-deps-db-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    cleanups.push(() => rmSync(dbDir, { recursive: true, force: true }));

    const builder = new FixtureRepoBuilder(repo);
    builder.write("src/app.js", 'import { util } from "./util.js";\nutil();\n');
    builder.write("src/util.js", "export function util() {}\n");
    const c1 = builder.commit("c1");
    builder.write(
      "src/app.js",
      'import { util } from "./util.js";\nimport { log } from "./log.js";\nutil();\nlog();\n',
    );
    builder.write("src/log.js", "export function log() {}\n");
    const c2 = builder.commit("c2");

    const dbPath = join(dbDir, "index.db");
    const db = openDatabase(dbPath);
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    await analyzeRepository(db, repo, config);
    db.close();

    const handle = await startServer({ dbPath, repoPath: repo, port: 0 });
    cleanups.push(() => handle.close());
    const base = `http://127.0.0.1:${handle.port}/api/graph/dependencies`;
    const edgesAt = async (/** @type {string} */ query) =>
      (await (await fetch(`${base}?${query}`)).json()).edges.map(
        (/** @type {any} */ e) => `${e.from}->${e.to}`,
      );

    expect(await edgesAt(`commit=${c1}`)).toEqual(["src/app.js->src/util.js"]);
    expect(await edgesAt(`commit=${c2}`)).toEqual([
      "src/app.js->src/log.js",
      "src/app.js->src/util.js",
    ]);
    // Keyset pagination: one edge per page.
    const page1 = await (await fetch(`${base}?limit=1`)).json();
    expect(page1.hasMore).toBe(true);
    const page2 = await (
      await fetch(`${base}?limit=1&cursor=${page1.nextCursor}`)
    ).json();
    expect([...page1.edges, ...page2.edges].map((e) => e.to)).toEqual([
      "src/log.js",
      "src/util.js",
    ]);
    expect((await fetch(`${base}?cursor=not-a-cursor`)).status).toBe(400);
  });
});

describe("errors are JSON (M17)", () => {
  it("answers unknown API routes and unexpected failures with JSON", async () => {
    const { createApp } = await import("../src/index.js");
    const dbDir = mkdtempSync(join(tmpdir(), "strata-srv-err-"));
    cleanups.push(() => rmSync(dbDir, { recursive: true, force: true }));
    const db = openDatabase(join(dbDir, "index.db"));
    const app = createApp({ db });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    cleanups.push(() => new Promise((r) => server.close(() => r(undefined))));
    const addr = /** @type {import("node:net").AddressInfo} */ (
      server.address()
    );
    const base = `http://127.0.0.1:${addr.port}`;

    const missing = await fetch(`${base}/api/nope`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "Not found" });

    db.close(); // every query now throws
    const broken = await fetch(`${base}/api/status`);
    expect(broken.status).toBe(500);
    expect(broken.headers.get("content-type")).toMatch(/application\/json/);
    expect((await broken.json()).error).toBe("Internal error");
  });
});

describe("GET /api/overview off the main thread", () => {
  it("answers pending within the budget, then the overview once the worker is done", async () => {
    const { createApp } = await import("../src/index.js");
    const { computeOverview } = await import("../src/overview.js");
    const repo = mkdtempSync(join(tmpdir(), "strata-srv-ov-"));
    const dbDir = mkdtempSync(join(tmpdir(), "strata-srv-ov-db-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    cleanups.push(() => rmSync(dbDir, { recursive: true, force: true }));

    const builder = new FixtureRepoBuilder(repo);
    builder.write("lib.js", "export function f(a) {\n  return a;\n}\n");
    builder.commit("c1");
    builder.write("lib.js", "export function f(a) {\n  return a + 1;\n}\n");
    builder.commit("c2");
    const dbPath = join(dbDir, "index.db");
    const rw = openDatabase(dbPath);
    const config = parseConfig({});
    await indexRepository(rw, repo, config);
    buildLineage(rw, config);
    await analyzeRepository(rw, repo, config);
    const expected = computeOverview(rw).body;
    rw.close();

    const db = openReadOnlyDatabase(dbPath);
    cleanups.push(() => {
      db.close();
    });
    // A zero budget: the first request cannot wait for the worker.
    const app = createApp({ db, queryBudgetMs: 0 });
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    cleanups.push(() => new Promise((r) => server.close(() => r(undefined))));
    const base = `http://127.0.0.1:${/** @type {import("node:net").AddressInfo} */ (server.address()).port}`;

    const first = await fetch(`${base}/api/overview`);
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ pending: true, partial: true });

    let body = null;
    for (let i = 0; i < 200 && body === null; i += 1) {
      const res = await fetch(`${base}/api/overview`);
      if (res.status === 200) body = await res.json();
      else await new Promise((r) => setTimeout(r, 25));
    }
    expect(body).toEqual(expected);
    expect(/** @type {any} */ (body).totals.commits).toBe(2);
  });
});

describe("source text read from git", () => {
  it("says whether a file was read whole, cut by the byte cap, missing or too slow", async () => {
    const { readFileLinesFromGit } = await import("../src/index.js");
    const repo = mkdtempSync(join(tmpdir(), "strata-srv-read-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    const builder = new FixtureRepoBuilder(repo);
    builder.write("a.js", "one\ntwo\nthree\n");
    builder.write("big.js", "x".repeat(4_000_000));
    const oid = builder.commit("c1");

    expect(await readFileLinesFromGit(repo, oid, "a.js")).toEqual({
      status: "complete",
      lines: ["one", "two", "three", ""],
    });
    // The cap falls inside "two": that line is dropped, not returned cut.
    expect(
      await readFileLinesFromGit(repo, oid, "a.js", { maxBytes: 6 }),
    ).toEqual({ status: "truncated", lines: ["one"] });
    expect(await readFileLinesFromGit(repo, oid, "nope.js")).toEqual({
      status: "missing",
      lines: null,
    });
    expect(
      await readFileLinesFromGit(repo, oid, "big.js", {
        maxBytes: 8_000_000,
        timeoutMs: 1,
      }),
    ).toEqual({ status: "timeout", lines: null });
  });

  it("marks /api/file partial when the file is over the read cap", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-srv-bigfile-"));
    const dbDir = mkdtempSync(join(tmpdir(), "strata-srv-bigfile-db-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    cleanups.push(() => rmSync(dbDir, { recursive: true, force: true }));
    const builder = new FixtureRepoBuilder(repo);
    builder.write("small.js", "export function f() {\n  return 1;\n}\n");
    builder.write("big.js", "// filler line\n".repeat(80_000)); // 1.2 MB
    builder.commit("c1");
    const dbPath = join(dbDir, "index.db");
    const db = openDatabase(dbPath);
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    db.close();

    const handle = await startServer({ dbPath, repoPath: repo, port: 0 });
    cleanups.push(() => handle.close());
    const base = `http://127.0.0.1:${handle.port}`;

    const big = await (await fetch(`${base}/api/file?path=big.js`)).json();
    expect(big.partial).toBe(true);
    expect(big.contentIncomplete).toBe(true);
    const lines = big.content.split("\n");
    expect(lines.length).toBeLessThan(80_000);
    expect(
      lines.every((/** @type {string} */ l) => l === "// filler line"),
    ).toBe(true);

    const small = await (await fetch(`${base}/api/file?path=small.js`)).json();
    expect(small.partial).toBe(false);
    expect(small.contentIncomplete).toBe(false);
  });
});

describe("keyset pagination and literal search (M12)", () => {
  it("pages symbols, files and commits by key and matches % and _ literally", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-srv-page-"));
    const dbDir = mkdtempSync(join(tmpdir(), "strata-srv-page-db-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    cleanups.push(() => rmSync(dbDir, { recursive: true, force: true }));

    const builder = new FixtureRepoBuilder(repo);
    const files = ["a_b.js", "axb.js", "p100%.js", "z.js"];
    for (const [i, f] of files.entries()) {
      builder.write(
        f,
        `export function f${i}a() {\n  return ${i};\n}\nexport function f${i}b() {\n  return ${i};\n}\n`,
      );
      builder.commit(`add ${f}`);
    }
    const dbPath = join(dbDir, "index.db");
    const db = openDatabase(dbPath);
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    db.close();

    const handle = await startServer({ dbPath, repoPath: repo, port: 0 });
    cleanups.push(() => handle.close());
    const base = `http://127.0.0.1:${handle.port}`;

    /**
     * @param {string} path @param {string} key
     * @returns {Promise<any[]>}
     */
    const pageAll = async (path, key) => {
      /** @type {any[]} */
      const seen = [];
      let cursor = "0";
      for (let guard = 0; guard < 50 && cursor !== null; guard++) {
        const sep = path.includes("?") ? "&" : "?";
        const page = await (
          await fetch(`${base}${path}${sep}limit=1&cursor=${cursor}`)
        ).json();
        seen.push(...page[key]);
        cursor = page.nextCursor;
      }
      expect(cursor).toBeNull();
      return seen;
    };

    expect((await pageAll("/api/files", "items")).map((f) => f.path)).toEqual(
      files,
    );
    const symbols = await pageAll("/api/symbols", "items");
    expect(symbols.map((s) => s.qualifiedName)).toEqual(
      files.flatMap((_, i) => [`f${i}a`, `f${i}b`]),
    );
    const commits = await pageAll("/api/commits", "commits");
    expect(commits.map((c) => c.seq)).toEqual([1, 2, 3, 4]);

    // "_" and "%" are literal, not LIKE wildcards.
    const underscore = await (await fetch(`${base}/api/files?q=a_b`)).json();
    expect(underscore.items.map((/** @type {any} */ f) => f.path)).toEqual([
      "a_b.js",
    ]);
    const percent = await (
      await fetch(`${base}/api/symbols?q=${encodeURIComponent("100%")}`)
    ).json();
    expect(percent.items.map((/** @type {any} */ s) => s.path)).toEqual([
      "p100%.js",
      "p100%.js",
    ]);

    expect((await fetch(`${base}/api/files?cursor=bogus`)).status).toBe(400);
    expect((await fetch(`${base}/api/symbols?cursor=WzFd`)).status).toBe(400);
  });
});
