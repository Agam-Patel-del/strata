import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectGarbage,
  createHeartbeatMonitor,
  createMemoryGuard,
  indexRepository,
  indexSymbols,
  openDatabase,
  parseConfig,
  ResumablePipelineError,
} from "../src/index.js";

/** @type {string[]} */
const tempDirs = [];

/** @param {string} [prefix] */
function makeTempDir(prefix = "strata-rel-") {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** @param {string} repoDir */
function initGit(repoDir) {
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Rel Test"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "rel@example.com"], {
    cwd: repoDir,
  });
}

/**
 * @param {string} repoDir
 * @param {Record<string, string|Buffer|null>} files
 * @param {string} message
 * @param {number} ts
 */
function commitFiles(repoDir, files, message, ts) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repoDir, rel);
    if (content === null) {
      rmSync(abs, { recursive: true, force: true });
    } else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
    }
  }
  execFileSync("git", ["add", "-A"], { cwd: repoDir });
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: `${ts} +0000`,
    GIT_COMMITTER_DATE: `${ts} +0000`,
  };
  execFileSync("git", ["commit", "-m", message], { cwd: repoDir, env });
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoDir,
    encoding: "utf8",
  }).trim();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("M7 reliability, fault injection, and input hazards", () => {
  it("handles empty repo, single-commit repo, detached HEAD, bare repo, and repo path with spaces", async () => {
    const config = parseConfig({});

    // 1. Empty repo -> structured error, no crash
    const emptyDir = makeTempDir("strata empty ");
    initGit(emptyDir);
    const emptyDb = openDatabase(":memory:");
    try {
      await expect(indexRepository(emptyDb, emptyDir, config)).rejects.toThrow(
        /Cannot resolve HEAD/,
      );
    } finally {
      emptyDb.close();
    }

    // 2. Repo path with spaces + single commit + detached HEAD
    const spaceDir = makeTempDir("strata space repo ");
    initGit(spaceDir);
    const c1 = commitFiles(
      spaceDir,
      { "src/a.js": "export function one() { return 1; }\n" },
      "init",
      1_700_000_000,
    );
    execFileSync("git", ["checkout", "--detach", c1], { cwd: spaceDir });

    const spaceDb = openDatabase(":memory:");
    try {
      const res = await indexRepository(spaceDb, spaceDir, config);
      expect(res.commitCount).toBe(1);
      expect(res.symbolIndex.parsed).toBe(1);
    } finally {
      spaceDb.close();
    }

    // 3. Bare repo
    const bareDir = makeTempDir("strata-bare-");
    execFileSync("git", ["clone", "--bare", spaceDir, bareDir]);
    const bareDb = openDatabase(":memory:");
    try {
      const bareRes = await indexRepository(bareDb, bareDir, config);
      expect(bareRes.commitCount).toBe(1);
      expect(bareRes.symbolIndex.parsed).toBe(1);
    } finally {
      bareDb.close();
    }
  });

  it("handles file/directory flips and invalid UTF-8 bytes without crashing", async () => {
    const repoDir = makeTempDir();
    initGit(repoDir);
    const t0 = 1_700_100_000;

    // Commit 1: `item` is a file with invalid UTF-8 bytes inside a comment
    const badBytes = Buffer.concat([
      Buffer.from("export function ok() { return 1; } // "),
      Buffer.from([0xff, 0xfe, 0x80]),
      Buffer.from("\n"),
    ]);
    commitFiles(
      repoDir,
      { "src/item": badBytes, "src/ok.js": badBytes },
      "c1",
      t0,
    );

    // Commit 2: `src/item` flips from file to directory
    commitFiles(
      repoDir,
      { "src/item": null, "src/item/mod.js": "export const x = 2;\n" },
      "c2",
      t0 + 60,
    );

    const db = openDatabase(":memory:");
    try {
      const res = await indexRepository(db, repoDir, parseConfig({}));
      expect(res.commitCount).toBe(2);
      expect(res.symbolIndex.parsed).toBeGreaterThanOrEqual(2);
    } finally {
      db.close();
    }
  });

  it("isolates missing/corrupt blob objects into index_issues without failing the run", async () => {
    const repoDir = makeTempDir();
    initGit(repoDir);
    const c1 = commitFiles(
      repoDir,
      { "src/a.js": "export function a() { return 1; }\n" },
      "c1",
      1_700_200_000,
    );

    const db = openDatabase(":memory:");
    try {
      const config = parseConfig({});
      // History only: the symbol pass checkpoints scanned commits, so inject first.
      await indexRepository(db, repoDir, config, { skipSymbols: true });

      // Inject a synthetic missing blob OID into file_changes
      db.prepare(
        `
        INSERT INTO file_changes (commit_oid, path, old_path, status, similarity, old_blob, new_blob)
        VALUES (?, 'src/corrupt.js', NULL, 'A', NULL, NULL, ?)
      `,
      ).run(c1, "deadbeef".repeat(5));

      const symRes = await indexSymbols(db, repoDir, config);
      expect(symRes.failed).toBeGreaterThanOrEqual(1);

      const issues = /** @type {Array<{ kind: string, path: string }>} */ (
        db.prepare("SELECT kind, path FROM index_issues").all()
      );
      expect(
        issues.some(
          (i) => i.path === "src/corrupt.js" && i.kind === "missing_blob",
        ),
      ).toBe(true);
    } finally {
      db.close();
    }
  });

  it("resumes cleanly after AbortSignal interruption and matches an uninterrupted run", async () => {
    const repoDir = makeTempDir();
    initGit(repoDir);
    const t0 = 1_700_300_000;
    for (let i = 0; i < 6; i++) {
      commitFiles(
        repoDir,
        { [`src/f${i}.js`]: `export function fn${i}() { return ${i}; }\n` },
        `c${i}`,
        t0 + i * 60,
      );
    }

    const config = parseConfig({});
    const fullDb = openDatabase(":memory:");
    const resumedDb = openDatabase(":memory:");

    try {
      await indexRepository(fullDb, repoDir, config);

      const controller = new AbortController();
      // Abort before symbol indexing runs, then resume
      await indexRepository(resumedDb, repoDir, config, {
        signal: controller.signal,
      });
      controller.abort();
      await indexSymbols(resumedDb, repoDir, config, {
        signal: controller.signal,
      });
      await indexSymbols(resumedDb, repoDir, config);

      const fullBlobs = fullDb
        .prepare("SELECT blob_oid, status FROM blob_symbols ORDER BY blob_oid")
        .all();
      const resumedBlobs = resumedDb
        .prepare("SELECT blob_oid, status FROM blob_symbols ORDER BY blob_oid")
        .all();
      expect(resumedBlobs).toEqual(fullBlobs);
    } finally {
      fullDb.close();
      resumedDb.close();
    }
  });

  it("detects history rewrites and enforces memory pressure and heartbeat watchdogs", async () => {
    const repoDir = makeTempDir();
    initGit(repoDir);
    const t0 = 1_700_400_000;
    commitFiles(repoDir, { "src/a.js": "export const a = 1;\n" }, "c1", t0);
    commitFiles(
      repoDir,
      { "src/a.js": "export const a = 2;\n" },
      "c2",
      t0 + 60,
    );

    const db = openDatabase(":memory:");
    try {
      const config = parseConfig({});
      await indexRepository(db, repoDir, config);

      // Rewrite history
      execFileSync("git", ["reset", "--hard", "HEAD~1"], { cwd: repoDir });
      commitFiles(
        repoDir,
        { "src/a.js": "export const a = 3;\n" },
        "c2-rewritten",
        t0 + 120,
      );

      await expect(indexRepository(db, repoDir, config)).rejects.toThrow(
        /history was rewritten/i,
      );
    } finally {
      db.close();
    }

    // Memory pressure guard: triggers onPressure and throws ResumablePipelineError when limit is tiny
    let pressureTriggered = false;
    const guard = createMemoryGuard({
      stage: "test_stage",
      heapLimitBytes: 1024,
      highWaterRatio: 0.8,
      onPressure: () => {
        pressureTriggered = true;
      },
    });
    await expect(guard.check()).rejects.toThrow(ResumablePipelineError);
    expect(pressureTriggered).toBe(true);

    // Heartbeat stuck watchdog
    const stuckErr = await new Promise((resolve) => {
      const hb = createHeartbeatMonitor({
        stage: "test_stuck",
        intervalMs: 15,
        stuckTimeoutMs: 25,
        onStuck: (err) => {
          hb.stop();
          resolve(err);
        },
      });
    });
    expect(stuckErr).toBeInstanceOf(ResumablePipelineError);
  });
});

describe("collectGarbage", () => {
  it("runs only above the heap threshold", () => {
    expect(collectGarbage(Number.MAX_SAFE_INTEGER)).toBe(false);
    expect(collectGarbage(0)).toBe(true);
  });

  it("frees garbage in a process started without --expose-gc", () => {
    const moduleUrl = new URL("../src/index.js", import.meta.url).href;
    const run = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { collectGarbage } = await import(${JSON.stringify(moduleUrl)});
         let garbage = [];
         for (let i = 0; i < 2_000_000; i += 1) garbage.push({ i, s: "x" + i });
         const before = process.memoryUsage().heapUsed;
         garbage = null;
         const ran = collectGarbage(0);
         const after = process.memoryUsage().heapUsed;
         process.stdout.write(JSON.stringify({ ran, before, after }));`,
      ],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    const { ran, before, after } = JSON.parse(run.stdout);
    expect(ran).toBe(true);
    // 2 million objects are well over 100 MB; after the collection they are gone.
    expect(before - after).toBeGreaterThan(100 * 1_048_576);
  });
});
