import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "@strata/core";
import { buildLineage } from "@strata/lineage";
import {
  analyzeRepository,
  buildImportGraph,
  importEdgesAtSeq,
  resolveImport,
} from "../src/index.js";

/** @type {Array<() => void>} */
const cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("resolveImport", () => {
  const files = new Set([
    "src/a.ts",
    "src/b.ts",
    "src/util/index.js",
    "src/c.tsx",
    "lib/x.js",
  ]);
  const exists = (/** @type {string} */ p) => files.has(p);

  it("resolves relative specifiers with extension and index lookup", () => {
    expect(resolveImport("src/a.ts", "./b", exists)).toEqual({
      path: "src/b.ts",
      resolved: true,
    });
    expect(resolveImport("src/a.ts", "./util", exists)).toEqual({
      path: "src/util/index.js",
      resolved: true,
    });
    expect(resolveImport("src/a.ts", "../lib/x.js", exists)).toEqual({
      path: "lib/x.js",
      resolved: true,
    });
  });

  it("maps TypeScript ESM .js specifiers to .ts/.tsx sources", () => {
    expect(resolveImport("src/a.ts", "./b.js", exists)).toEqual({
      path: "src/b.ts",
      resolved: true,
    });
    expect(resolveImport("src/a.ts", "./c.js", exists)).toEqual({
      path: "src/c.tsx",
      resolved: true,
    });
  });

  it("ignores packages and paths outside the repository; flags missing targets", () => {
    expect(resolveImport("src/a.ts", "react", exists)).toBeNull();
    expect(resolveImport("src/a.ts", "@scope/pkg/x", exists)).toBeNull();
    expect(resolveImport("a.ts", "../../etc/passwd", exists)).toBeNull();
    expect(resolveImport("src/a.ts", "./missing", exists)).toEqual({
      path: "src/missing",
      resolved: false,
    });
  });
});

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "strata-imports-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Strata Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "strata@example.com"], {
    cwd: dir,
  });
  return dir;
}

/**
 * @param {string} repo
 * @param {Record<string, string|null>} files null deletes
 * @param {string} message
 */
function commit(repo, files, message) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repo, rel);
    if (content === null) rmSync(abs);
    else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
    }
  }
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", message], { cwd: repo });
}

function memoryDb() {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  return db;
}

/** @param {import("better-sqlite3").Database} db @param {number} seq */
function graphAt(db, seq) {
  return importEdgesAtSeq(db, seq, { includeUnresolved: true }).map(
    (e) => `${e.from_path} -> ${e.to_path}${e.resolved ? "" : " (unresolved)"}`,
  );
}

function buildHistory(/** @type {string} */ repo) {
  commit(
    repo,
    {
      "src/a.ts":
        'import React from "react";\nimport { b } from "./b";\nexport const a = () => b();\n',
      "src/b.ts": 'const fs = require("./fs-shim");\nexport function b() {}\n',
    },
    "c1",
  );
  commit(
    repo,
    {
      "src/a.ts":
        'import { c } from "./c.js";\nexport { b } from "./b";\nexport const a = () => import("./lazy");\n',
      "src/c.ts": "export const c = 1;\n",
      "src/lazy.ts": "export default 1;\n",
    },
    "c2",
  );
  commit(repo, { "src/b.ts": null }, "c3: delete b");
}

describe("import graph (H1)", () => {
  it("records each file's imports with the commit range they exist in", async () => {
    const repo = makeRepo();
    buildHistory(repo);
    const db = memoryDb();
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    const result = buildImportGraph(db, config);
    expect(result.commitsProcessed).toBe(3);

    expect(graphAt(db, 1)).toEqual([
      "src/a.ts -> src/b.ts",
      "src/b.ts -> src/fs-shim (unresolved)",
    ]);
    expect(graphAt(db, 2)).toEqual([
      "src/a.ts -> src/b.ts",
      "src/a.ts -> src/c.ts",
      "src/a.ts -> src/lazy.ts",
      "src/b.ts -> src/fs-shim (unresolved)",
    ]);
    // b.ts deleted: its own imports end; a.ts still imports it (now broken) until
    // a.ts changes.
    expect(graphAt(db, 3)).toEqual([
      "src/a.ts -> src/b.ts",
      "src/a.ts -> src/c.ts",
      "src/a.ts -> src/lazy.ts",
    ]);
    // Default view hides unresolved targets.
    expect(importEdgesAtSeq(db, 1).map((e) => e.to_path)).toEqual(["src/b.ts"]);
  });

  it("extends incrementally to the same graph as a fresh build", async () => {
    const repo = makeRepo();
    commit(
      repo,
      {
        "src/a.ts": 'import "./b";\n',
        "src/b.ts": "export {};\n",
      },
      "c1",
    );
    const db = memoryDb();
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    await analyzeRepository(db, repo, config);

    commit(repo, { "src/a.ts": 'import "./c";\n', "src/c.ts": "" }, "c2");
    execFileSync("git", ["mv", "src/c.ts", "src/d.ts"], { cwd: repo });
    commit(repo, { "src/a.ts": 'import "./d";\n' }, "c3: rename c to d");
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    await analyzeRepository(db, repo, config);

    const fresh = memoryDb();
    await indexRepository(fresh, repo, config);
    buildLineage(fresh, config);
    await analyzeRepository(fresh, repo, config);
    const dump = (/** @type {import("better-sqlite3").Database} */ d) =>
      d
        .prepare(
          "SELECT from_path, to_path, resolved, added_seq, removed_seq FROM import_edges ORDER BY from_path, to_path, added_seq",
        )
        .all();
    expect(dump(db)).toEqual(dump(fresh));
    expect(graphAt(db, 3)).toEqual(["src/a.ts -> src/d.ts"]);
  });
});
