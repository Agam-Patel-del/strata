// Fault injection (spec §12): git dying mid-stream, a parse worker running out of
// memory, and parse timeouts. Each run must either complete with the failure recorded
// as an index issue, or stop with an error and resume to the same index later.

import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "../src/index.js";
import { dumpDatabase } from "./dump.js";

/** @type {string[]} */
const cleanups = [];
const originalPath = process.env.PATH;
afterEach(() => {
  process.env.PATH = originalPath;
  while (cleanups.length > 0) {
    rmSync(/** @type {string} */ (cleanups.pop()), {
      recursive: true,
      force: true,
    });
  }
});

function tempDir(/** @type {string} */ prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(dir);
  return dir;
}

/** @param {Record<string, string>[]} commits */
function makeRepo(commits) {
  const repo = tempDir("strata-fault-");
  const git = (/** @type {string[]} */ args, ts = 0) =>
    execFileSync("git", args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `${ts} +0000`,
        GIT_COMMITTER_DATE: `${ts} +0000`,
      },
    });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Fault"]);
  git(["config", "user.email", "fault@example.com"]);
  commits.forEach((files, i) => {
    for (const [p, content] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, p)), { recursive: true });
      writeFileSync(join(repo, p), content);
    }
    git(["add", "-A"]);
    git(
      ["commit", "-q", "--allow-empty", "-m", `c${i}`],
      1_700_000_000 + i * 60,
    );
  });
  return repo;
}

/** A 1 MB file of many small functions: needs 128-256 MB of worker heap to extract. */
function hugeSource() {
  let out = "";
  for (let i = 0; out.length < 1_000_000; i++) {
    out += `export function f${i}(a, b) { const c = a * ${i} + b; return c > ${i} ? [a, b, c] : { a, b }; }\n`;
  }
  return out;
}

/** @param {import("better-sqlite3").Database} db */
const issues = (db) =>
  /** @type {Array<{ kind: string, path: string }>} */ (
    db
      .prepare(
        "SELECT kind, path FROM index_issues WHERE stage = 'symbol-index' ORDER BY kind, path",
      )
      .all()
  );
/** @param {import("better-sqlite3").Database} db @param {string} path */
const statusOf = (db, path) =>
  /** @type {{ status: string }|undefined} */ (
    db
      .prepare(
        "SELECT b.status FROM blob_symbols b JOIN file_changes f ON f.new_blob = b.blob_oid WHERE f.path = ? LIMIT 1",
      )
      .get(path)
  )?.status;

describe("fault injection", () => {
  it("keeps only complete commits when git log dies mid-stream, and resumes to the same index", async () => {
    const commits = Array.from({ length: 30 }, (_, i) => ({
      [`src/f${i % 5}.js`]: `export function g${i}(x) {\n  return x + ${i};\n}\n`,
    }));
    const repo = makeRepo(commits);
    const config = parseConfig({ pipeline: { batchCommits: 4 } });

    // A git that truncates `git log` output halfway and then fails, like a killed process.
    const realGit = execFileSync("sh", ["-c", "command -v git"], {
      encoding: "utf8",
    }).trim();
    const fullBytes = execFileSync(
      realGit,
      [
        "log",
        "--raw",
        "-z",
        "--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%s%x00%b%x00",
      ],
      { cwd: repo },
    ).length;
    const bin = tempDir("strata-fake-git-");
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = "log" ]; then\n    "${realGit}" "$@" | head -c ${Math.floor(fullBytes / 2)}\n    echo "fatal: simulated crash" >&2\n    exit 137\n  fi\ndone\nexec "${realGit}" "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);

    const db = openDatabase(":memory:");
    process.env.PATH = `${bin}${delimiter}${originalPath}`;
    await expect(indexRepository(db, repo, config)).rejects.toThrow(
      /Git log failed: fatal: simulated crash/,
    );
    process.env.PATH = originalPath;

    // Only whole commits were stored: each kept commit has exactly the changes git reports.
    const kept = /** @type {Array<{ oid: string, file_count: number }>} */ (
      db.prepare("SELECT oid, file_count FROM commits ORDER BY seq").all()
    );
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(commits.length);
    for (const c of kept) {
      const stored = /** @type {{ n: number }} */ (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM file_changes WHERE commit_oid = ?",
          )
          .get(c.oid)
      ).n;
      const actual = execFileSync(
        "git",
        ["diff-tree", "--root", "--no-commit-id", "-r", "--name-only", c.oid],
        {
          cwd: repo,
          encoding: "utf8",
        },
      )
        .split("\n")
        .filter(Boolean).length;
      expect(stored).toBe(actual);
    }

    await indexRepository(db, repo, config);
    const fresh = openDatabase(":memory:");
    await indexRepository(fresh, repo, config);
    expect(dumpDatabase(db)).toEqual(dumpDatabase(fresh));
  }, 60_000);

  it("contains a parse worker that runs out of memory, records it, and retries when the cap is raised", async () => {
    const repo = makeRepo([
      {
        "src/small.js": "export function ok(x) { return x; }\n",
        "src/huge.js": hugeSource(),
      },
    ]);
    const db = openDatabase(":memory:");

    const capped = await indexRepository(
      db,
      repo,
      parseConfig({
        limits: { parseWorkerHeapMb: 32, parseTimeoutMs: 120_000 },
      }),
    );
    expect(capped.symbolIndex.failed).toBe(1);
    expect(issues(db)).toEqual([
      { kind: "worker_out_of_memory", path: "src/huge.js" },
    ]);
    expect(statusOf(db, "src/small.js")).toBe("ok");
    expect(statusOf(db, "src/huge.js")).toBe("failed");

    // The default cap fits the file: the failure is retried, not served from the cache.
    // Only the heap cap changes; the generous timeout keeps slow machines out of it.
    await indexRepository(
      db,
      repo,
      parseConfig({ limits: { parseTimeoutMs: 120_000 } }),
    );
    // Now it parses (partially only because it holds more than the per-file symbol cap).
    expect(issues(db)).toEqual([
      { kind: "parse_partial", path: "src/huge.js" },
    ]);
    expect(statusOf(db, "src/huge.js")).toBe("partial");
  }, 120_000);

  it("retries parse timeouts when the timeout is raised", async () => {
    const repo = makeRepo([{ "src/huge.js": hugeSource() }]);
    const db = openDatabase(":memory:");

    await indexRepository(
      db,
      repo,
      parseConfig({ limits: { parseTimeoutMs: 1 } }),
    );
    expect(issues(db)).toEqual([
      { kind: "parse_timeout", path: "src/huge.js" },
    ]);

    await indexRepository(
      db,
      repo,
      parseConfig({ limits: { parseTimeoutMs: 120_000 } }),
    );
    // Now it parses (partially only because it holds more than the per-file symbol cap).
    expect(issues(db)).toEqual([
      { kind: "parse_partial", path: "src/huge.js" },
    ]);
    expect(statusOf(db, "src/huge.js")).toBe("partial");
  }, 120_000);
});
