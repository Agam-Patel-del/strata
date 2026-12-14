import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  renameSync,
  symlinkSync,
} from "node:fs";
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

  it("applies a changed file limit in place, without reindexing", async () => {
    const repo = createRepo();
    const db = openDatabase(":memory:");
    openResources.push({ repo, db });

    for (let index = 0; index < 4; index += 1) {
      writeFileSync(
        join(repo, `file-${index}.js`),
        `export function f${index}() { return ${index}; }\n`,
      );
    }
    commitAll(repo, "many files");

    /** @param {number} cap */
    const indexWithCap = (cap) =>
      indexRepository(
        db,
        repo,
        parseConfig({ limits: { maxFilesPerCommitForSymbols: cap } }),
      );
    const state = () => ({
      commit: db.prepare("SELECT skipped_reason FROM commits").get(),
      issues: db
        .prepare(
          "SELECT detail FROM index_issues WHERE stage = 'git-history' AND kind = 'too_many_files'",
        )
        .all(),
      parsed: /** @type {{ n: number }} */ (
        db.prepare("SELECT COUNT(*) AS n FROM blob_symbols").get()
      ).n,
    });

    await indexWithCap(2);
    expect(state()).toEqual({
      commit: { skipped_reason: "too_many_files" },
      issues: [
        {
          detail: "Skipped symbol indexing: 4 files exceeds configured limit 2",
        },
      ],
      parsed: 0,
    });

    // Raising the limit parses the commit; no --reindex is needed.
    await indexWithCap(10);
    expect(state()).toEqual({
      commit: { skipped_reason: null },
      issues: [],
      parsed: 4,
    });

    // Lowering it again skips the commit again (its parsed blobs stay cached).
    await indexWithCap(3);
    expect(state()).toEqual({
      commit: { skipped_reason: "too_many_files" },
      issues: [
        {
          detail: "Skipped symbol indexing: 4 files exceeds configured limit 3",
        },
      ],
      parsed: 4,
    });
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

  it("skips symlinks, records empty commits and octopus merges, and detects shallow clones", async () => {
    const repo = createRepo();
    const shallowRepo = mkdtempSync(join(tmpdir(), "strata-shallow-"));
    const db = openDatabase(":memory:");
    const shallowDb = openDatabase(":memory:");
    openResources.push({ repo, db }, { repo: shallowRepo, db: shallowDb });

    writeFileSync(join(repo, "base.js"), "export const x = 1;\n");
    commitAll(repo, "root");
    symlinkSync(join(repo, "base.js"), join(repo, "link.js"));
    commitAll(repo, "add symlink");
    git(repo, ["commit", "--allow-empty", "-q", "-m", "empty commit"]);

    git(repo, ["checkout", "-q", "-b", "b1"]);
    writeFileSync(join(repo, "b1.js"), "export const b1 = 1;\n");
    commitAll(repo, "b1");

    git(repo, ["checkout", "-q", "-b", "b2", "HEAD~1"]);
    writeFileSync(join(repo, "b2.js"), "export const b2 = 2;\n");
    commitAll(repo, "b2");

    git(repo, ["checkout", "-q", "master"]);
    const mergeResult = spawnSync(
      "git",
      ["merge", "--no-ff", "-q", "-m", "octopus", "b1", "b2"],
      { cwd: repo, encoding: "utf8" },
    );
    if (mergeResult.status !== 0) {
      throw new Error(`octopus merge failed: ${mergeResult.stderr}`);
    }

    await indexRepository(db, repo, parseConfig({}));
    const linkRows = db
      .prepare("SELECT path FROM file_changes WHERE path = 'link.js'")
      .all();
    expect(linkRows).toHaveLength(0);

    const octopus = /** @type {{ is_merge: number }} */ (
      db
        .prepare(
          "SELECT is_merge FROM commits WHERE message = 'octopus' LIMIT 1",
        )
        .get()
    );
    expect(octopus.is_merge).toBe(1);
    const parentCount = /** @type {{ count: number }} */ (
      db
        .prepare(
          "SELECT COUNT(*) AS count FROM commit_parents WHERE commit_oid = (SELECT oid FROM commits WHERE message = 'octopus' LIMIT 1)",
        )
        .get()
    ).count;
    expect(parentCount).toBe(3);

    const cloneResult = spawnSync(
      "git",
      ["clone", "--depth=1", `file://${repo}`, shallowRepo],
      { encoding: "utf8" },
    );
    if (cloneResult.status !== 0) {
      throw new Error(`shallow clone failed: ${cloneResult.stderr}`);
    }
    await indexRepository(shallowDb, shallowRepo, parseConfig({}));
    const isShallowRow = /** @type {{ value: string }} */ (
      shallowDb.prepare("SELECT value FROM meta WHERE key = 'is_shallow'").get()
    );
    expect(isShallowRow.value).toBe("1");
  });
});
