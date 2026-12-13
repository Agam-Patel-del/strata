import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import {
  EXTRACTOR_VERSION,
  indexRepository,
  openDatabase,
  parseConfig,
  resetHistoryIndex,
} from "../src/index.js";
import { parseGitLogStream, parseGitVersion } from "../src/git/history.js";
import {
  CatFileBatch,
  CatFileUnavailableError,
} from "../src/parse/cat-file.js";

/** @type {Array<() => void>} */
const cleanups = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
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

function createRepo() {
  const repo = mkdtempSync(join(tmpdir(), "strata-regress-"));
  cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.name", "Regression Test"]);
  git(repo, ["config", "user.email", "regress@example.com"]);
  return repo;
}

/**
 * @param {string} repo
 * @param {Record<string, string>} files
 * @param {string} message
 */
function commitFiles(repo, files, message) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repo, rel);
    mkdirSync(join(abs, ".."), { recursive: true });
    writeFileSync(abs, content);
  }
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]);
}

function memoryDb() {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  return db;
}

describe("git log stream decoding (C4)", () => {
  it("reassembles multi-byte characters split across stream chunks", async () => {
    const repo = createRepo();
    const name = "日本語のファイル名-ü.txt";
    commitFiles(repo, { [name]: "x\n" }, "unicode");
    const raw = spawnSync(
      "git",
      [
        "log",
        "--reverse",
        "--no-color",
        "--no-abbrev",
        "--format=%x1e%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%s%x00%b%x00",
        "--raw",
        "-z",
      ],
      {
        cwd: repo,
        maxBuffer: 1 << 20,
        env: {
          ...process.env,
          GIT_CONFIG_PARAMETERS: "'core.quotepath=false'",
        },
      },
    ).stdout;
    // Split in the middle of the first 3-byte character of the path.
    const pathStart = raw.indexOf(Buffer.from("日"));
    expect(pathStart).toBeGreaterThan(0);
    const chunks = [
      raw.subarray(0, pathStart + 1),
      raw.subarray(pathStart + 1),
    ];

    const db = memoryDb();
    const parsed = await parseGitLogStream(
      db,
      Readable.from(chunks),
      1,
      500,
      300,
      () => {},
    );
    // The stream ended cleanly, so the caller persists the trailing commit.
    parsed.persistTail();
    const paths = db.prepare("SELECT path FROM file_changes").all();
    expect(paths).toEqual([{ path: name }]);
  });
});

describe("history issues (M17)", () => {
  it("records too_many_files once when a commit is written again", async () => {
    const repo = createRepo();
    commitFiles(
      repo,
      { "a.js": "1\n", "b.js": "2\n", "c.js": "3\n" },
      "three files",
    );
    const raw = spawnSync(
      "git",
      [
        "log",
        "--no-color",
        "--no-abbrev",
        "--format=%x1e%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%s%x00%b%x00",
        "--raw",
        "-z",
      ],
      { cwd: repo, maxBuffer: 1 << 20 },
    ).stdout;
    const db = memoryDb();
    for (let run = 0; run < 2; run++) {
      const parsed = await parseGitLogStream(
        db,
        Readable.from([raw]),
        1,
        500,
        2,
        () => {},
      );
      parsed.persistTail();
    }
    expect(
      db
        .prepare("SELECT kind, COUNT(*) AS n FROM index_issues GROUP BY kind")
        .all(),
    ).toEqual([{ kind: "too_many_files", n: 1 }]);
  });
});

describe("history extraction (M7)", () => {
  it("parses git version strings", () => {
    expect(parseGitVersion("git version 2.39.3 (Apple Git-145)")).toEqual([
      2, 39, 3,
    ]);
    expect(parseGitVersion("git version 2.31")).toEqual([2, 31, 0]);
    expect(parseGitVersion("nonsense")).toBeNull();
  });

  it("records merge commit changes against the first parent in first-parent mode", async () => {
    const repo = createRepo();
    commitFiles(repo, { "a.js": "export const a = 1;\n" }, "root");
    git(repo, ["checkout", "-q", "-b", "feature"]);
    commitFiles(repo, { "feature.js": "export const f = 1;\n" }, "feature");
    git(repo, ["checkout", "-q", "main"]);
    commitFiles(repo, { "a.js": "export const a = 2;\n" }, "main work");
    git(repo, ["merge", "--no-ff", "-q", "-m", "merge feature", "feature"]);

    const db = memoryDb();
    await indexRepository(db, repo, parseConfig({}));
    const mergeChanges = db
      .prepare(
        "SELECT fc.path FROM file_changes fc JOIN commits c ON c.oid = fc.commit_oid WHERE c.message = 'merge feature'",
      )
      .all();
    expect(mergeChanges).toEqual([{ path: "feature.js" }]);
  });
});

describe("reindex (C2)", () => {
  it("rebuilds history after a rewrite and keeps the parse cache", async () => {
    const repo = createRepo();
    const first = commitFiles(
      repo,
      { "src/a.js": "export function a() { return 1; }\n" },
      "one",
    );
    commitFiles(
      repo,
      { "src/a.js": "export function a() { return 2; }\n" },
      "two",
    );
    const db = memoryDb();
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    const cachedBefore = /** @type {{ n: number }} */ (
      db.prepare("SELECT COUNT(*) AS n FROM blob_symbols").get()
    ).n;

    git(repo, ["reset", "-q", "--hard", first]);
    commitFiles(
      repo,
      { "src/a.js": "export function a() { return 3; }\n" },
      "three",
    );
    await expect(indexRepository(db, repo, config)).rejects.toThrow(
      "strata index --reindex",
    );

    const result = await indexRepository(db, repo, config, { reindex: true });
    expect(result.reindexed).toBe(true);
    // Only the new commit's blob needed parsing.
    expect(result.symbolIndex.parsed).toBe(1);

    const fresh = memoryDb();
    await indexRepository(fresh, repo, config);
    const dump = (/** @type {import("better-sqlite3").Database} */ d) => ({
      commits: d
        .prepare("SELECT oid, seq, message FROM commits ORDER BY seq")
        .all(),
      changes: d
        .prepare(
          "SELECT commit_oid, path, status, new_blob FROM file_changes ORDER BY commit_oid, path",
        )
        .all(),
      head: d
        .prepare("SELECT value FROM meta WHERE key = 'last_indexed_oid'")
        .get(),
    });
    expect(dump(db)).toEqual(dump(fresh));
    const cachedAfter = /** @type {{ n: number }} */ (
      db.prepare("SELECT COUNT(*) AS n FROM blob_symbols").get()
    ).n;
    expect(cachedAfter).toBe(cachedBefore + 1);
  });

  it("clears history tables even when symbol-index issues reference commits", async () => {
    const repo = createRepo();
    writeFileSync(join(repo, "bin.js"), Buffer.from([0, 1, 2, 3]));
    commitFiles(repo, { "ok.js": "export const ok = 1;\n" }, "with binary");
    const db = memoryDb();
    await indexRepository(db, repo, parseConfig({}));
    expect(
      db
        .prepare("SELECT kind FROM index_issues WHERE stage = 'symbol-index'")
        .all(),
    ).toEqual([{ kind: "binary" }]);

    resetHistoryIndex(db);
    expect(db.prepare("SELECT COUNT(*) AS n FROM commits").get()).toEqual({
      n: 0,
    });
    // Blob-level facts survive, detached from the dropped commit.
    expect(
      db
        .prepare(
          "SELECT kind, commit_oid FROM index_issues WHERE stage = 'symbol-index'",
        )
        .all(),
    ).toEqual([{ kind: "binary", commit_oid: null }]);
  });
});

describe("parse cache correctness (C3, C5)", () => {
  it("parses a blob at an included path even if it was first seen at an excluded path", async () => {
    const repo = createRepo();
    const body = "export function shared(x) {\n  return x * 3;\n}\n";
    commitFiles(repo, { "dist/b.js": body }, "build output");
    commitFiles(repo, { "src/b.js": body }, "source copy");

    const db = memoryDb();
    await indexRepository(db, repo, parseConfig({}));
    const blob = git(repo, ["rev-parse", "HEAD:src/b.js"]);
    const row = db
      .prepare(
        "SELECT status FROM blob_symbols WHERE blob_oid = ? AND extractor_version = ?",
      )
      .get(blob, EXTRACTOR_VERSION);
    expect(row).toEqual({ status: "ok" });
  });

  it("purges cache rows from older extractor versions", async () => {
    const repo = createRepo();
    commitFiles(repo, { "a.js": "export const a = 1;\n" }, "one");
    const db = memoryDb();
    db.prepare(
      "INSERT INTO blob_symbols (blob_oid, extractor_version, language, status, symbols_json) VALUES ('deadbeef', ?, 'tsx', 'skipped', NULL)",
    ).run(EXTRACTOR_VERSION - 1);
    await indexRepository(db, repo, parseConfig({}));
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM blob_symbols WHERE extractor_version <> ?",
        )
        .get(EXTRACTOR_VERSION),
    ).toEqual({ n: 0 });
  });

  it("purges older cache rows after a version change, and skips the scan otherwise", async () => {
    const repo = createRepo();
    commitFiles(repo, { "a.js": "export const a = 1;\n" }, "one");
    const db = memoryDb();
    await indexRepository(db, repo, parseConfig({}));
    const oldRows = () =>
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM blob_symbols WHERE extractor_version <> ?",
        )
        .get(EXTRACTOR_VERSION);
    const insertOld = db.prepare(
      "INSERT INTO blob_symbols (blob_oid, extractor_version, language, status, symbols_json) VALUES (?, ?, 'tsx', 'skipped', NULL)",
    );

    // The stored version matches: no older rows can exist (each cache write
    // stores the version), so the cache is not scanned. A planted row stays.
    insertOld.run("planted", EXTRACTOR_VERSION - 1);
    commitFiles(repo, { "b.js": "export const b = 2;\n" }, "two");
    await indexRepository(db, repo, parseConfig({}));
    expect(oldRows()).toEqual({ n: 1 });

    // As after an upgrade: the stored version is older, so older rows go.
    db.prepare("UPDATE meta SET value = ? WHERE key = 'extractor_version'").run(
      EXTRACTOR_VERSION - 1,
    );
    commitFiles(repo, { "c.js": "export const c = 3;\n" }, "three");
    await indexRepository(db, repo, parseConfig({}));
    expect(oldRows()).toEqual({ n: 0 });
  });

  it("records in-worker parse timeouts as cached failures, never as watchdog timeouts", async () => {
    const repo = createRepo();
    const lines = [];
    for (let i = 0; i < 20_000; i += 1) {
      lines.push(`export function f${i}(x) { return x + ${i}; }`);
    }
    commitFiles(repo, { "big.js": lines.join("\n") }, "big file");

    const db = memoryDb();
    await indexRepository(
      db,
      repo,
      parseConfig({ limits: { parseTimeoutMs: 1 }, pipeline: { workers: 1 } }),
    );
    const issues = db
      .prepare("SELECT kind FROM index_issues WHERE stage = 'symbol-index'")
      .all();
    expect(issues).toEqual([{ kind: "parse_timeout" }]);
    expect(db.prepare("SELECT status FROM blob_symbols").all()).toEqual([
      { status: "failed" },
    ]);
  });
});

describe("cat-file process recovery (C5)", () => {
  it("respawns git cat-file after the process is killed", async () => {
    const repo = createRepo();
    commitFiles(repo, { "a.txt": "hello\n" }, "one");
    const oid = git(repo, ["rev-parse", "HEAD:a.txt"]);
    const reader = new CatFileBatch(repo, "--batch", 10_000);
    cleanups.push(() => void reader.close());

    const first = await reader.read(oid);
    expect(first.content?.toString()).toBe("hello\n");

    const dead = new Promise((resolve) =>
      reader.proc.child.once("close", resolve),
    );
    reader.proc.child.kill("SIGKILL");
    await dead;

    const second = await reader.read(oid);
    expect(second.content?.toString()).toBe("hello\n");
    expect(reader.respawnCount).toBe(1);
  });

  it("gives up with CatFileUnavailableError when git keeps failing", async () => {
    const notARepo = mkdtempSync(join(tmpdir(), "strata-not-a-repo-"));
    cleanups.push(() => rmSync(notARepo, { recursive: true, force: true }));
    const reader = new CatFileBatch(notARepo, "--batch-check", 5_000);
    cleanups.push(() => void reader.close());
    const oid = "0".repeat(40);

    let lastError;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await reader.check(oid);
      } catch (error) {
        lastError = error;
      }
    }
    expect(lastError).toBeInstanceOf(CatFileUnavailableError);
  });
});
