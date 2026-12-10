import { mkdtempSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import {
  getIndexStatus,
  indexRepository,
  openDatabase,
  parseConfig,
} from "../src/index.js";

/** @type {Array<{ repo: string, db: import("better-sqlite3").Database }>} */
const openResources = [];

afterEach(() => {
  for (const resource of openResources.splice(0)) {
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
  const repo = mkdtempSync(join(tmpdir(), "strata-stage2-"));
  git(repo, ["init", "-q"]);
  git(repo, ["config", "user.name", "Stage Two"]);
  git(repo, ["config", "user.email", "stage2@example.com"]);
  return repo;
}

/**
 * @param {string} repo
 * @param {string} message
 */
function commitAll(repo, message) {
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-q", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]);
}

describe("Git history extraction", () => {
  it("indexes commits, renames, and unusual paths", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    openResources.push({ repo, db });

    const oldName = "old\nname.txt";
    const newName = "new\nname.txt";
    writeFileSync(join(repo, oldName), "first\n");
    commitAll(repo, "initial");

    renameSync(join(repo, oldName), join(repo, newName));
    const renameOid = commitAll(repo, "rename");

    const result = await indexRepository(db, repo, parseConfig({}));
    const status = getIndexStatus(db);
    const commits = db
      .prepare("SELECT oid, seq, message FROM commits ORDER BY seq")
      .all();
    const changes = db
      .prepare(
        "SELECT path, old_path, status FROM file_changes WHERE commit_oid = ?",
      )
      .all(renameOid);

    expect(result.commitCount).toBe(2);
    expect(result.issueCount).toBe(0);
    expect(status.commitCount).toBe(2);
    expect(status.headOid).toBe(renameOid);
    expect(status.lastIndexedOid).toBe(renameOid);
    expect(commits).toHaveLength(2);
    expect(changes).toEqual([
      { path: newName, old_path: oldName, status: "R" },
    ]);
  });

  it("indexes only commits added after a checkpoint", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    openResources.push({ repo, db });

    writeFileSync(join(repo, "first.txt"), "first\n");
    commitAll(repo, "first");

    await indexRepository(db, repo, parseConfig({}));
    expect(getIndexStatus(db).commitCount).toBe(1);

    writeFileSync(join(repo, "second.txt"), "second\n");
    const secondOid = commitAll(repo, "second");

    const result = await indexRepository(db, repo, parseConfig({}));
    expect(result.commitCount).toBe(1);
    expect(getIndexStatus(db).commitCount).toBe(2);
    expect(getIndexStatus(db).lastIndexedOid).toBe(secondOid);
  });

  it("marks skipped commits over the file limit", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    openResources.push({ repo, db });

    for (let index = 0; index < 4; index += 1) {
      writeFileSync(join(repo, `file-${index}.txt`), `${index}\n`);
    }
    commitAll(repo, "many files");

    await indexRepository(
      db,
      repo,
      parseConfig({
        limits: { maxFilesPerCommitForSymbols: 2 },
      }),
    );
    const commit = db.prepare("SELECT skipped_reason FROM commits").get();
    const issue = db
      .prepare(
        "SELECT kind, detail FROM index_issues WHERE stage = 'git-history'",
      )
      .get();
    expect(commit).toEqual({ skipped_reason: "too_many_files" });
    expect(issue).toMatchObject({ kind: "too_many_files" });
  });

  it("requires reindexing when history is rewritten", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    openResources.push({ repo, db });

    writeFileSync(join(repo, "one.txt"), "one\n");
    const firstOid = commitAll(repo, "one");
    writeFileSync(join(repo, "two.txt"), "two\n");
    commitAll(repo, "two");

    await indexRepository(db, repo, parseConfig({}));
    git(repo, ["reset", "--hard", firstOid]);

    await expect(indexRepository(db, repo, parseConfig({}))).rejects.toThrow(
      "history was rewritten",
    );
  });
});
