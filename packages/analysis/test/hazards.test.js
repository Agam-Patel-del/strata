// Hazard fixtures (spec §12): repository content that breaks naive indexers. Each
// fixture runs the whole pipeline and checks that it completes, stays within its
// bounds, and records what it skipped.

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "@strata/core";
import { buildLineage } from "@strata/lineage";
import { analyzeRepository } from "../src/index.js";

/** @type {string[]} */
const cleanups = [];
afterEach(() => {
  while (cleanups.length > 0) {
    rmSync(/** @type {string} */ (cleanups.pop()), {
      recursive: true,
      force: true,
    });
  }
});

let clock = 1_703_000_000;
/** @param {string} repo @param {string[]} args @param {string} [input] */
function git(repo, args, input) {
  clock += 60;
  return execFileSync("git", args, {
    cwd: repo,
    input,
    maxBuffer: 256 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: `${clock} +0000`,
      GIT_COMMITTER_DATE: `${clock} +0000`,
    },
  });
}

function makeRepo() {
  const repo = mkdtempSync(join(tmpdir(), "strata-hazard-"));
  cleanups.push(repo);
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Hazard"]);
  git(repo, ["config", "user.email", "hazard@example.com"]);
  return repo;
}

/** @param {string} repo @param {Record<string, string|Buffer>} files @param {string} message */
function commit(repo, files, message) {
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), content);
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "--allow-empty", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]).toString().trim();
}

/** @param {string} repo @param {object} [overrides] */
async function pipeline(repo, overrides = {}) {
  const db = openDatabase(":memory:");
  const config = parseConfig(overrides);
  const history = await indexRepository(db, repo, config);
  buildLineage(db, config);
  const analysis = await analyzeRepository(db, repo, config);
  expect(analysis.interrupted).toBe(false);
  return { db, history };
}

/** @param {import("better-sqlite3").Database} db @param {string} path */
function versionsAt(db, path) {
  return /** @type {Array<{ qualified_name: string, start_line: number, end_line: number, change_class: string|null, commit_oid: string }>} */ (
    db
      .prepare(
        "SELECT qualified_name, start_line, end_line, change_class, commit_oid FROM symbol_versions WHERE path = ? ORDER BY commit_seq, start_line",
      )
      .all(path)
  );
}

/** @param {import("better-sqlite3").Database} db */
function issueKinds(db) {
  return /** @type {Array<{ kind: string, path: string|null }>} */ (
    db.prepare("SELECT kind, path FROM index_issues ORDER BY kind, path").all()
  );
}

describe("hazard fixtures", () => {
  it("skips a submodule without failing, and indexes the files around it", async () => {
    const sub = makeRepo();
    commit(sub, { "lib.js": "export function inner() { return 1; }\n" }, "sub");
    const repo = makeRepo();
    commit(repo, { "src/a.js": "export function a() { return 1; }\n" }, "a");
    git(repo, [
      "-c",
      "protocol.file.allow=always",
      "submodule",
      "add",
      "-q",
      sub,
      "vendor/sub",
    ]);
    git(repo, ["commit", "-q", "-m", "add submodule"]);
    commit(
      repo,
      { "src/a.js": "export function a() { return 2; }\n" },
      "fix: a",
    );

    const { db } = await pipeline(repo);
    const paths = /** @type {Array<{ path: string }>} */ (
      db.prepare("SELECT DISTINCT path FROM file_changes ORDER BY path").all()
    ).map((r) => r.path);
    // The gitlink is not a file Strata can read; .gitmodules and the sources are.
    expect(paths).toEqual([".gitmodules", "src/a.js"]);
    expect(versionsAt(db, "src/a.js").map((v) => v.change_class)).toEqual([
      "add",
      "behavior",
    ]);
    expect(
      issueKinds(db).filter((i) => i.kind !== "szz_blame_lines_dropped"),
    ).toEqual([]);
  });

  it("reads CRLF and BOM sources with correct lines, and a line-ending-only change is a format change", async () => {
    const lf =
      "export function one(x) {\n  return x + 1;\n}\n\nexport function two(x) {\n  return x * 2;\n}\n";
    const crlf = "﻿" + lf.replace(/\n/g, "\r\n");
    const repo = makeRepo();
    commit(repo, { "src/w.js": crlf }, "windows file");
    commit(repo, { "src/w.js": lf }, "normalize line endings");

    const { db } = await pipeline(repo);
    const v = versionsAt(db, "src/w.js");
    const first = v.filter((x) => x.change_class === "add");
    expect(
      first.map((x) => [x.qualified_name, x.start_line, x.end_line]),
    ).toEqual([
      ["one", 1, 3],
      ["two", 5, 7],
    ]);
    // Dropping the BOM and CRLF changes no behavior.
    for (const x of v.filter((y) => y.change_class !== "add")) {
      expect(x.change_class).toBe("format");
    }
    expect(issueKinds(db)).toEqual([]);
  });

  it("indexes a minified single-line bundle within the symbol cap", async () => {
    const parts = [];
    for (let i = 0; i < 3_000; i++)
      parts.push(`function m${i}(a){return a*${i}+1}`);
    const bundle = parts.join(";") + ";";
    const repo = makeRepo();
    commit(
      repo,
      { "src/bundle.js": bundle, "dist/app.min.js": bundle },
      "bundle",
    );

    const { db } = await pipeline(repo);
    const v = versionsAt(db, "src/bundle.js");
    expect(v.length).toBe(3_000);
    expect(v.every((x) => x.start_line === 1 && x.end_line === 1)).toBe(true);
    // Built output is excluded by default and never parsed.
    expect(versionsAt(db, "dist/app.min.js")).toEqual([]);
  });

  it("records a 10 MB generated file as too large instead of reading it", async () => {
    const line =
      "export const value = 'xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx';\n";
    const big = line.repeat(Math.ceil((10 * 1024 * 1024) / line.length));
    const repo = makeRepo();
    commit(
      repo,
      {
        "src/generated.js": big,
        "src/ok.js": "export function ok() { return 1; }\n",
      },
      "generated",
    );

    const { db } = await pipeline(repo);
    expect(issueKinds(db)).toEqual([
      { kind: "blob_too_large", path: "src/generated.js" },
    ]);
    expect(versionsAt(db, "src/ok.js").map((x) => x.qualified_name)).toEqual([
      "ok",
    ]);
    expect(versionsAt(db, "src/generated.js")).toEqual([]);
  });

  it("stores a 100,000-file commit but skips its symbols and co-change, within bounded time", async () => {
    const repo = makeRepo();
    commit(repo, { "src/a.js": "export function a() { return 1; }\n" }, "a");
    // One commit adding 100k files, built with fast-import (all share one blob).
    const parent = git(repo, ["rev-parse", "HEAD"]).toString().trim();
    const content = "export function f() { return 1; }\n";
    let stream = `blob\nmark :1\ndata ${Buffer.byteLength(content)}\n${content}\n`;
    stream += `commit refs/heads/main\ncommitter Hazard <hazard@example.com> ${clock} +0000\ndata 9\nhuge drop\nfrom ${parent}\n`;
    const lines = [];
    for (let i = 0; i < 100_000; i++)
      lines.push(`M 100644 :1 gen/d${i % 100}/f${i}.js`);
    stream += lines.join("\n") + "\n\n";
    git(repo, ["fast-import", "--quiet"], stream);
    git(repo, ["reset", "-q", "--hard", "main"]);
    commit(
      repo,
      { "src/a.js": "export function a() { return 2; }\n" },
      "fix: a",
    );

    const started = performance.now();
    const { db } = await pipeline(repo);
    const seconds = (performance.now() - started) / 1000;

    const huge =
      /** @type {{ file_count: number, skipped_reason: string|null }} */ (
        db
          .prepare(
            "SELECT file_count, skipped_reason FROM commits WHERE message = 'huge drop'",
          )
          .get()
      );
    expect(huge).toEqual({
      file_count: 100_000,
      skipped_reason: "too_many_files",
    });
    expect(issueKinds(db).map((i) => i.kind)).toContain("too_many_files");
    // No symbols from the skipped commit, and the rest of history is intact.
    expect(
      /** @type {{ n: number }} */ (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM symbol_versions WHERE path LIKE 'gen/%'",
          )
          .get()
      ).n,
    ).toBe(0);
    expect(versionsAt(db, "src/a.js").map((v) => v.change_class)).toEqual([
      "add",
      "behavior",
    ]);
    expect(seconds).toBeLessThan(60);
  }, 180_000);

  it("keeps unicode, newline and space paths exact through the real git stream", async () => {
    const names = [
      "src/naïve café.js",
      "src/日本語/ファイル.ts",
      "src/emoji 😀/x.js",
      "src/line\nbreak.js",
      "src/tab\there.js",
      'src/quote"and\\slash.js',
    ];
    /** @type {Record<string, string>} */
    const files = {};
    // Enough of them that the log stream is split into several chunks.
    for (let i = 0; i < 400; i++) {
      files[names[i % names.length].replace(/(\.[jt]s)$/, `-${i}$1`)] =
        `export function f${i}() { return ${i}; }\n`;
    }
    const repo = makeRepo();
    commit(repo, files, "unicode");

    const { db } = await pipeline(repo, {
      limits: { maxFilesPerCommitForSymbols: 1_000 },
    });
    const stored = /** @type {Array<{ path: string }>} */ (
      db.prepare("SELECT path FROM file_changes ORDER BY path").all()
    ).map((r) => r.path);
    const actual = spawnSync("git", ["ls-files", "-z"], {
      cwd: repo,
      encoding: "utf8",
    })
      .stdout.split("\0")
      .filter(Boolean)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(stored).toEqual(actual);
    const symbolCount = /** @type {{ n: number }} */ (
      db.prepare("SELECT COUNT(*) AS n FROM symbol_versions").get()
    ).n;
    expect(symbolCount).toBe(400);
  }, 60_000);
});
