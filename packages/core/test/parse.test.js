import { gunzipSync } from "node:zlib";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
  EXTRACTOR_VERSION,
  indexRepository,
  openDatabase,
  parseConfig,
} from "../src/index.js";

/** @type {Array<{ repo: string, db: import("better-sqlite3").Database }>} */
const resources = [];

afterEach(() => {
  for (const resource of resources.splice(0)) {
    resource.db.close();
    rmSync(resource.repo, { recursive: true, force: true });
  }
});

/**
 * @param {string} repo
 * @param {string[]} args
 */
function git(repo, args) {
  const result = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

/** @returns {string} */
function createRepo() {
  const repo = mkdtempSync(join(tmpdir(), "strata-parse-"));
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.name", "Parser Test"]);
  git(repo, ["config", "user.email", "parser@example.com"]);
  return repo;
}

/**
 * @param {string} repo
 * @param {string} message
 */
function commitAll(repo, message) {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message]);
}

describe("TypeScript and JavaScript symbol extraction", () => {
  it("flushes cache batches while walking large commit and file lists", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    mkdirSync(join(repo, "src"), { recursive: true });
    for (let index = 0; index < 501; index += 1) {
      writeFileSync(
        join(repo, "src", `file-${index}.js`),
        `export function sample${index}() { return ${index}; }\n`,
      );
      if (index === 299) commitAll(repo, "first batch");
    }
    commitAll(repo, "second batch");

    const result = await indexRepository(
      db,
      repo,
      parseConfig({ pipeline: { workers: 2, queueCapacity: 32 } }),
    );
    const cacheCount = /** @type {{ count: number }} */ (
      db.prepare("SELECT COUNT(*) AS count FROM blob_symbols").get()
    ).count;

    expect(result.symbolIndex).toMatchObject({
      parsed: 501,
      failed: 0,
      partial: 0,
    });
    expect(cacheCount).toBe(501);
    // Parses 501 real files (it must cross the 500-row cache flush), which takes
    // ~2 s on a fast machine but over 15 s on a shared 2-vCPU CI runner.
  }, 60_000);

  it("extracts declarations and caches compressed results by blob", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    writeFileSync(
      join(repo, "src.ts"),
      [
        "export function greet(person: string): string { return `hi ${person}`; }",
        "export class User {",
        "  greet() { return 'hello'; }",
        "}",
        "export const square = (n: number) => n * n;",
        "const helper = function () { return true; };",
        "export const count = 3;",
        "export const values = [1].map((item) => item);",
      ].join("\n"),
    );
    commitAll(repo, "add symbols");

    const result = await indexRepository(db, repo, parseConfig({}));
    const cache = /** @type {{ status: string, symbols_json: Buffer }} */ (
      db
        .prepare(
          "SELECT status, symbols_json FROM blob_symbols WHERE extractor_version = ?",
        )
        .get(EXTRACTOR_VERSION)
    );
    const symbols = JSON.parse(gunzipSync(cache.symbols_json).toString("utf8"));
    const names = symbols.map(
      (/** @type {{ qualifiedName: string }} */ symbol) => symbol.qualifiedName,
    );

    expect(result.symbolIndex).toMatchObject({
      parsed: 1,
      failed: 0,
      partial: 0,
    });
    expect(cache.status).toBe("ok");
    expect(names).toEqual(
      expect.arrayContaining([
        "greet",
        "User",
        "User.greet",
        "square",
        "helper",
        "count",
        "values",
        "<anon@values:1>",
      ]),
    );
    expect(symbols[0].bodyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(symbols[0].signatureHash).toMatch(/^[a-f0-9]{64}$/);
    expect(symbols[0].normalizedHash).toMatch(/^[a-f0-9]{64}$/);
    expect(symbols[0].sketch).toHaveLength(64);

    const secondRun = await indexRepository(db, repo, parseConfig({}));
    expect(secondRun.symbolIndex.parsed).toBe(0);
  });

  it("names functions assigned to member paths and object properties", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    writeFileSync(
      join(repo, "app.js"),
      [
        "var app = exports = module.exports = {};",
        "app.listen = function listen() { return 1; };",
        "app.render = function () { return 2; };",
        "exports.parse = (s) => s.trim();",
        "Foo.prototype.bar = function () { this.x = function () {}; };",
        "module.exports.utils = { escape: function (s) { return s; }, 'trim': (s) => s };",
        "var api = { get: () => 1, [key]: () => 2 };",
        "handlers[name] = function () {};",
        "a?.b = 1;",
      ].join("\n"),
    );
    commitAll(repo, "add commonjs");

    await indexRepository(db, repo, parseConfig({}));
    const cache = /** @type {{ symbols_json: Buffer }} */ (
      db
        .prepare(
          "SELECT symbols_json FROM blob_symbols WHERE extractor_version = ?",
        )
        .get(EXTRACTOR_VERSION)
    );
    const names = JSON.parse(
      gunzipSync(cache.symbols_json).toString("utf8"),
    ).map(
      (/** @type {{ qualifiedName: string }} */ symbol) => symbol.qualifiedName,
    );
    expect(names).toEqual([
      "app.listen",
      "app.render",
      "exports.parse",
      "Foo.prototype.bar",
      "Foo.prototype.bar.this.x",
      "module.exports.utils.escape",
      "module.exports.utils.trim",
      "<anon@api:1>",
      "api.get",
      "<anon@<module>:1>",
    ]);
  });

  it("names class fields and callbacks passed after a string argument", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    writeFileSync(
      join(repo, "spec.ts"),
      [
        "class Box { optional = () => 1; #hidden = function () {}; size = 3; }",
        "describe('Box', () => {",
        "  it('opens a.b', () => {});",
        "  it('opens a.b', () => {});",
        '  it(`say "hi"`, function () {});',
        "});",
        "req.__defineGetter__('protocol', function () { return 1; });",
        "setTimeout(() => {}, 10);",
      ].join("\n"),
    );
    commitAll(repo, "add spec");

    await indexRepository(db, repo, parseConfig({}));
    const cache = /** @type {{ symbols_json: Buffer }} */ (
      db
        .prepare(
          "SELECT symbols_json FROM blob_symbols WHERE extractor_version = ?",
        )
        .get(EXTRACTOR_VERSION)
    );
    const names = JSON.parse(
      gunzipSync(cache.symbols_json).toString("utf8"),
    ).map(
      (/** @type {{ qualifiedName: string }} */ symbol) => symbol.qualifiedName,
    );
    expect(names).toEqual([
      "Box",
      "Box.#hidden",
      "Box.optional",
      'describe("Box")',
      'describe("Box").it("opens a.b")',
      'describe("Box").it("opens a.b")#2',
      'describe("Box").it("say \\"hi\\"")',
      'req.__defineGetter__("protocol")',
      "<anon@<module>:1>",
    ]);
  });

  it("records oversized, binary, and LFS blobs instead of parsing them", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    writeFileSync(join(repo, "large.js"), "const value = 1;\n".repeat(100));
    writeFileSync(join(repo, "binary.js"), Buffer.from([0, 1, 2, 3]));
    writeFileSync(
      join(repo, "asset.js"),
      "version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 10\n",
    );
    commitAll(repo, "add skipped inputs");

    await indexRepository(
      db,
      repo,
      parseConfig({ limits: { maxBlobBytes: 128 } }),
    );

    const issues = /** @type {{ kind: string }[]} */ (
      db
        .prepare(
          "SELECT kind FROM index_issues WHERE stage = 'symbol-index' ORDER BY kind",
        )
        .all()
    ).map((row) => row.kind);
    expect(issues).toEqual(["binary", "blob_too_large", "lfs_pointer"]);
    const skippedCount = /** @type {{ count: number }} */ (
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM blob_symbols WHERE status = 'skipped'",
        )
        .get()
    ).count;
    expect(skippedCount).toBe(3);
  });

  it("keeps recoverable symbols from malformed source and records partial parsing", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    writeFileSync(
      join(repo, "broken.js"),
      "function valid() { return 1; }\nfunction unfinished( {",
    );
    commitAll(repo, "add malformed source");

    const result = await indexRepository(db, repo, parseConfig({}));
    const cache = /** @type {{ status: string, symbols_json: Buffer }} */ (
      db.prepare("SELECT status, symbols_json FROM blob_symbols").get()
    );
    const symbols = JSON.parse(gunzipSync(cache.symbols_json).toString("utf8"));

    expect(result.symbolIndex.partial).toBe(1);
    expect(cache.status).toBe("partial");
    expect(
      symbols.map(
        (/** @type {{ qualifiedName: string }} */ symbol) =>
          symbol.qualifiedName,
      ),
    ).toContain("valid");
    expect(
      db
        .prepare("SELECT kind FROM index_issues WHERE stage = 'symbol-index'")
        .get(),
    ).toEqual({ kind: "parse_partial" });
  });

  it("normalizes identifier names while preserving exact body hashes", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    writeFileSync(
      join(repo, "alpha.js"),
      "function alpha(value) { return value + 1; }\n",
    );
    writeFileSync(
      join(repo, "beta.js"),
      "function beta(item) { return item + 1; }\n",
    );
    commitAll(repo, "add equivalent functions");

    await indexRepository(db, repo, parseConfig({}));
    const rows = /** @type {Array<{ symbols_json: Buffer }>} */ (
      db
        .prepare("SELECT symbols_json FROM blob_symbols ORDER BY blob_oid")
        .all()
    );
    const alpha = JSON.parse(
      gunzipSync(rows[0].symbols_json).toString("utf8"),
    )[0];
    const beta = JSON.parse(
      gunzipSync(rows[1].symbols_json).toString("utf8"),
    )[0];

    expect(alpha.bodyHash).not.toBe(beta.bodyHash);
    expect(alpha.normalizedHash).toBe(beta.normalizedHash);
    expect(alpha.signatureHash).not.toBe(beta.signatureHash);
    expect(alpha.sketch).toEqual(beta.sketch);
  });

  it("recycles the worker pool at the configured parse count", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    writeFileSync(join(repo, "one.js"), "export const one = () => 1;\n");
    writeFileSync(join(repo, "two.js"), "export const two = () => 2;\n");
    commitAll(repo, "add files");

    const result = await indexRepository(
      db,
      repo,
      parseConfig({ pipeline: { workerRecycleAfter: 1 } }),
    );

    expect(result.symbolIndex.parsed).toBe(2);
    expect(result.symbolIndex.failed).toBe(0);
    expect(
      /** @type {{ count: number }} */ (
        db.prepare("SELECT COUNT(*) AS count FROM blob_symbols").get()
      ).count,
    ).toBe(2);
  });
});
