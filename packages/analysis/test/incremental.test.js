import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  indexRepository,
  indexSymbols,
  openDatabase,
  parseConfig,
} from "@strata/core";
import { buildLineage, buildLineageAsync } from "@strata/lineage";
import { analyzeRepository } from "../src/index.js";

/** @type {Array<() => void>} */
const cleanups = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "strata-incremental-"));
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
 * @param {Record<string, string>} files
 * @param {string} message
 * @param {number} ts
 */
function commitFiles(repo, files, message, ts) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repo, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", message], {
    cwd: repo,
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: `${ts} +0000`,
      GIT_COMMITTER_DATE: `${ts} +0000`,
    },
  });
}

function memoryDb() {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  return db;
}

/**
 * Three functions in two files, changed together and apart, with fix commits so
 * co-change, SZZ and suspects are all non-empty.
 * @param {string} repo
 * @param {number} from
 * @param {number} to
 */
function addCommits(repo, from, to) {
  const t = 1_700_600_000;
  for (let i = from; i < to; i += 1) {
    /** @type {Record<string, string>} */
    const files = {
      "src/calc.js": `export function add(a, b) {\n  return a + b + ${i};\n}\nexport function mul(a, b) {\n  return a * b * ${i % 3};\n}\n`,
    };
    if (i % 2 === 0) {
      files["src/fmt.js"] =
        `export function fmt(n) {\n  return "#" + n + ${i};\n}\n`;
    }
    commitFiles(
      repo,
      files,
      i % 3 === 2 ? `fix: correct step ${i}` : `feat: step ${i}`,
      t + i * 3600,
    );
  }
}

/** @param {import("better-sqlite3").Database} db */
function snapshot(db) {
  /** @param {string} sql */
  const all = (sql) => db.prepare(sql).all();
  return {
    symbols: all("SELECT * FROM symbols ORDER BY id"),
    versions: all(
      "SELECT id, symbol_id, commit_seq, path, qualified_name, start_line, end_line, change_class FROM symbol_versions ORDER BY id",
    ),
    edges: all(
      "SELECT * FROM lineage_edges ORDER BY from_version, to_version, type",
    ),
    state: all(
      "SELECT symbol_id, version_id, path, start_line FROM lineage_state ORDER BY symbol_id",
    ),
    cochange: all(
      "SELECT a, b, level, support, round(confidence_ab, 6) AS cab, round(confidence_ba, 6) AS cba, round(weight, 6) AS w FROM cochange ORDER BY level, a, b",
    ),
    szz: all(
      "SELECT fix_commit_oid, suspect_commit_oid, symbol_id, path, blamed_lines FROM szz_links ORDER BY fix_commit_seq, suspect_commit_seq, path, symbol_id",
    ),
    suspects: all(
      "SELECT symbol_id, commit_oid, score, rank, evidence_json FROM suspects ORDER BY symbol_id, rank",
    ),
  };
}

const config = parseConfig({ cochange: { minSupport: 2 } });

/**
 * @param {import("better-sqlite3").Database} db
 * @param {string} repo
 */
async function pipeline(db, repo) {
  const history = await indexRepository(db, repo, config);
  const lineage = buildLineage(db, config);
  const analysis = await analyzeRepository(db, repo, config);
  return { history, lineage, analysis };
}

describe("incremental runs (H4)", () => {
  it("an index extended in several runs equals a fresh index", async () => {
    const repo = makeRepo();
    addCommits(repo, 0, 6);
    const db = memoryDb();
    const first = await pipeline(db, repo);
    expect(first.analysis.suspects.incremental).toBe(false);

    addCommits(repo, 6, 9);
    const second = await pipeline(db, repo);
    // Only new commits are scanned and only affected symbols are re-ranked.
    expect(second.history.commitCount).toBe(3);
    expect(second.analysis.suspects.incremental).toBe(true);
    expect(second.analysis.suspects.symbolsProcessed).toBeLessThanOrEqual(
      /** @type {{ n: number }} */ (
        db.prepare("SELECT COUNT(*) AS n FROM symbols").get()
      ).n,
    );

    addCommits(repo, 9, 12);
    await pipeline(db, repo);

    const fresh = memoryDb();
    await pipeline(fresh, repo);
    const got = snapshot(db);
    expect(got).toEqual(snapshot(fresh));
    expect(got.cochange.length).toBeGreaterThan(0);
    expect(got.szz.length).toBeGreaterThan(0);
    expect(got.suspects.length).toBeGreaterThan(0);
  }, 60_000);

  it("the symbol pass resumes from its checkpoint instead of rescanning history", async () => {
    const repo = makeRepo();
    addCommits(repo, 0, 4);
    const db = memoryDb();
    await indexRepository(db, repo, config);
    const meta = db.prepare("SELECT value FROM meta WHERE key = ?");
    const maxSeq = /** @type {{ m: number }} */ (
      db.prepare("SELECT MAX(seq) AS m FROM commits").get()
    ).m;
    expect(meta.get("symbols_last_seq")).toEqual({ value: String(maxSeq) });
    // A second pass with nothing new does no work.
    const again = await indexSymbols(db, repo, config);
    expect(again).toMatchObject({ parsed: 0, skipped: 0, failed: 0 });
  });
});

describe("interruption (H3)", () => {
  it("lineage stops at a chunk boundary when aborted and resumes to the same result", async () => {
    const repo = makeRepo();
    addCommits(repo, 0, 8);
    const db = memoryDb();
    await indexRepository(db, repo, config);

    const controller = new AbortController();
    controller.abort();
    const stopped = await buildLineageAsync(db, config, {
      signal: controller.signal,
    });
    expect(stopped.interrupted).toBe(true);

    const resumed = await buildLineageAsync(db, config);
    expect(resumed.interrupted).toBe(false);
    await analyzeRepository(db, repo, config);

    const fresh = memoryDb();
    await pipeline(fresh, repo);
    expect(snapshot(db)).toEqual(snapshot(fresh));
  });

  it("analysis aborted mid-run keeps the previous suspects and resumes to the same result", async () => {
    const repo = makeRepo();
    addCommits(repo, 0, 6);
    const db = memoryDb();
    await pipeline(db, repo);
    const before = snapshot(db).suspects;

    addCommits(repo, 6, 9);
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    const controller = new AbortController();
    controller.abort();
    const stopped = await analyzeRepository(db, repo, config, {
      signal: controller.signal,
    });
    expect(stopped.interrupted).toBe(true);
    // Suspects were not touched: still the complete ranking from the first run.
    expect(snapshot(db).suspects).toEqual(before);

    await analyzeRepository(db, repo, config);
    const fresh = memoryDb();
    await pipeline(fresh, repo);
    expect(snapshot(db)).toEqual(snapshot(fresh));
  });

  it("history extraction stops when aborted and leaves no partial commit", async () => {
    const repo = makeRepo();
    addCommits(repo, 0, 5);
    const db = memoryDb();
    const controller = new AbortController();
    controller.abort();
    const stopped = await indexRepository(db, repo, config, {
      signal: controller.signal,
    });
    expect(stopped.interrupted).toBe(true);
    expect(
      db.prepare("SELECT value FROM meta WHERE key = 'last_indexed_oid'").get(),
    ).toBeUndefined();

    await pipeline(db, repo);
    const fresh = memoryDb();
    await pipeline(fresh, repo);
    expect(snapshot(db)).toEqual(snapshot(fresh));
  });
});

describe("history config changes (H5)", () => {
  it("refuses to extend an index built with different history settings", async () => {
    const repo = makeRepo();
    addCommits(repo, 0, 3);
    const db = memoryDb();
    await indexRepository(db, repo, config);
    const changed = parseConfig({
      cochange: { minSupport: 2 },
      history: { renameThreshold: 70 },
    });
    await expect(indexRepository(db, repo, changed)).rejects.toThrow(
      /renameThreshold: 50 -> 70.*--reindex/,
    );
    const rebuilt = await indexRepository(db, repo, changed, { reindex: true });
    expect(rebuilt.commitCount).toBe(3);
  });
});

describe("blobs recovered after a transient failure", () => {
  it("re-run lineage so the recovered symbols replace the preserved state", async () => {
    const repo = makeRepo();
    addCommits(repo, 0, 6);
    const db = memoryDb();
    await indexRepository(db, repo, config);

    // Simulate a transient read failure of one blob during the first symbol pass:
    // no cache row, a transient issue, and lineage built without it.
    const victim =
      /** @type {{ commit_oid: string, path: string, new_blob: string }} */ (
        db
          .prepare(
            "SELECT fc.commit_oid, fc.path, fc.new_blob FROM file_changes fc JOIN commits c ON c.oid = fc.commit_oid WHERE fc.path = 'src/calc.js' ORDER BY c.seq LIMIT 1 OFFSET 2",
          )
          .get()
      );
    db.prepare("DELETE FROM blob_symbols WHERE blob_oid = ?").run(
      victim.new_blob,
    );
    db.prepare(
      "INSERT INTO index_issues (commit_oid, path, blob_oid, stage, kind, detail) VALUES (?, ?, ?, 'symbol-index', 'blob_read_failed', 'simulated')",
    ).run(victim.commit_oid, victim.path, victim.new_blob);
    buildLineage(db, config);
    await analyzeRepository(db, repo, config);

    // The next run retries the blob and asks lineage to rebuild.
    const retry = await indexSymbols(db, repo, config);
    expect(retry.retried).toBe(1);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM index_issues WHERE kind = 'blob_read_failed'",
        )
        .get(),
    ).toEqual({ n: 0 });
    const lineage = buildLineage(db, config);
    expect(lineage.rebuilt).toBe(true);
    await analyzeRepository(db, repo, config);

    const fresh = memoryDb();
    await pipeline(fresh, repo);
    expect(snapshot(db)).toEqual(snapshot(fresh));
  });
});
