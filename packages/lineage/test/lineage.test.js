import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "@strata/core";
import {
  buildLineage,
  getLineageStats,
  getSymbolHistory,
  resolveSymbolAtLocation,
} from "../src/index.js";
import { BlobSymbolCache, estimateMutationBytes } from "../src/builder.js";
import {
  FixtureRepoBuilder,
  buildDeleteAndReaddFixture,
  buildEditsAndReformatFixture,
  buildMergeCommitFixture,
  buildRenamesAndMovesFixture,
  buildSplitsAndMergesFixture,
} from "../../../fixtures/build-lineage-fixtures.js";

/** @type {Array<{ repo: string, db: import("better-sqlite3").Database }>} */
const resources = [];

afterEach(() => {
  for (const resource of resources.splice(0)) {
    resource.db.close();
    rmSync(resource.repo, { recursive: true, force: true });
  }
});

/**
 * @param {string} prefix
 * @param {(repoPath: string) => { repoPath: string, commits: string[] }} builderFn
 */
function setupFixture(prefix, builderFn) {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const db = openDatabase(":memory:");
  resources.push({ repo, db });
  const fixture = builderFn(repo);
  return { repo, db, fixture };
}

/**
 * @param {import("better-sqlite3").Database} db
 */
function dumpLineageTables(db) {
  return {
    symbols: db.prepare("SELECT * FROM symbols ORDER BY id").all(),
    versions: db.prepare("SELECT * FROM symbol_versions ORDER BY id").all(),
    edges: db
      .prepare(
        "SELECT * FROM lineage_edges ORDER BY from_version, to_version, type",
      )
      .all(),
    state: db.prepare("SELECT * FROM lineage_state ORDER BY symbol_id").all(),
  };
}

describe("symbol identity and lineage matching", () => {
  it("tracks edits and formatting-only changes while skipping unchanged line shifts", async () => {
    const { repo, db, fixture } = setupFixture(
      "strata-lineage-edits-",
      buildEditsAndReformatFixture,
    );
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    const summary = buildLineage(db, config);

    expect(summary.commitsProcessed).toBe(3);
    expect(summary.symbolsCreated).toBe(2);

    const addVersions =
      /** @type {Array<{ commit_oid: string, start_line: number, symbol_id: number }>} */ (
        db
          .prepare(
            "SELECT commit_oid, start_line, symbol_id FROM symbol_versions WHERE qualified_name = 'add' ORDER BY commit_seq",
          )
          .all()
      );
    // Commit 2 shifted `add` down by 2 lines without changing it -> no version row at commit 2!
    expect(addVersions).toHaveLength(2);
    expect(addVersions.map((v) => v.commit_oid)).toEqual([
      fixture.commits[0],
      fixture.commits[2],
    ]);
    expect(addVersions[0].symbol_id).toBe(addVersions[1].symbol_id);

    const multiplyEdges =
      /** @type {Array<{ type: string, score: number, reason: string }>} */ (
        db
          .prepare(
            `
            SELECT e.type, e.score, e.reason
            FROM lineage_edges e
            JOIN symbol_versions sv ON sv.id = e.to_version
            WHERE sv.qualified_name = 'multiply'
          `,
          )
          .all()
      );
    expect(multiplyEdges).toHaveLength(1);
    expect(multiplyEdges[0].type).toBe("modified");
    expect(multiplyEdges[0].reason).toContain("normalized hash unchanged");
  });

  it("tracks in-file renames, cross-file moves, and whole-file renames under one symbol identity", async () => {
    const { repo, db } = setupFixture(
      "strata-lineage-moves-",
      buildRenamesAndMovesFixture,
    );
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    const renderMoneyHistory =
      /** @type {Array<{ symbol_id: number, path: string, qualified_name: string, commit_seq: number }>} */ (
        db
          .prepare(
            `
            SELECT symbol_id, path, qualified_name, commit_seq
            FROM symbol_versions
            WHERE symbol_id = (
              SELECT symbol_id FROM symbol_versions
              WHERE qualified_name = 'formatCurrency' AND commit_seq = 1
            )
            ORDER BY commit_seq
          `,
          )
          .all()
      );
    expect(renderMoneyHistory).toHaveLength(4);
    expect(
      renderMoneyHistory.map((row) => [
        row.commit_seq,
        row.path,
        row.qualified_name,
      ]),
    ).toEqual([
      [1, "helpers.js", "formatCurrency"],
      [2, "helpers.js", "renderMoney"],
      [3, "money.js", "renderMoney"],
      [4, "billing/currency.js", "renderMoney"],
    ]);

    const edges =
      /** @type {Array<{ type: string, score: number, reason: string }>} */ (
        db
          .prepare(
            `
            SELECT e.type, e.score, e.reason
            FROM lineage_edges e
            JOIN symbol_versions sv ON sv.id = e.to_version
            WHERE sv.symbol_id = ?
            ORDER BY sv.commit_seq
          `,
          )
          .all(renderMoneyHistory[0].symbol_id)
      );
    expect(edges.map((e) => e.type)).toEqual(["renamed", "moved", "moved"]);
    for (const edge of edges) {
      expect(edge.score).toBeGreaterThanOrEqual(0.7);
      expect(edge.reason.length).toBeGreaterThan(10);
    }

    const discountHistory =
      /** @type {Array<{ qualified_name: string, commit_seq: number }>} */ (
        db
          .prepare(
            `
            SELECT qualified_name, commit_seq
            FROM symbol_versions
            WHERE symbol_id = (
              SELECT symbol_id FROM symbol_versions
              WHERE qualified_name = 'computeDiscount' AND commit_seq = 1
            )
            ORDER BY commit_seq
          `,
          )
          .all()
      );
    expect(discountHistory.map((r) => r.qualified_name)).toEqual([
      "computeDiscount",
      "calculateDiscount",
    ]);
  });

  it("detects symmetric splits, extract-function splits, and merges", async () => {
    const { repo, db } = setupFixture(
      "strata-lineage-splits-",
      buildSplitsAndMergesFixture,
    );
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    const splitEdges =
      /** @type {Array<{ from_name: string, to_name: string, to_path: string, score: number, reason: string }>} */ (
        db
          .prepare(
            `
            SELECT src.qualified_name AS from_name, dst.qualified_name AS to_name,
                   dst.path AS to_path, e.score, e.reason
            FROM lineage_edges e
            JOIN symbol_versions src ON src.id = e.from_version
            JOIN symbol_versions dst ON dst.id = e.to_version
            WHERE e.type = 'split'
            ORDER BY dst.commit_seq, dst.qualified_name
          `,
          )
          .all()
      );
    expect(
      splitEdges.map((edge) => [edge.from_name, edge.to_name, edge.to_path]),
    ).toEqual([
      ["processOrder", "calculateOrderTotal", "orders.js"],
      ["processOrder", "validateOrder", "orders.js"],
      ["calculateOrderTotal", "computeDiscountAmount", "discounts.js"],
    ]);

    const mergeEdges =
      /** @type {Array<{ from_name: string, to_name: string }>} */ (
        db
          .prepare(
            `
            SELECT src.qualified_name AS from_name, dst.qualified_name AS to_name
            FROM lineage_edges e
            JOIN symbol_versions src ON src.id = e.from_version
            JOIN symbol_versions dst ON dst.id = e.to_version
            WHERE e.type = 'merged'
            ORDER BY src.qualified_name
          `,
          )
          .all()
      );
    expect(mergeEdges.map((e) => [e.from_name, e.to_name])).toEqual([
      ["parseFooter", "parseRecord"],
      ["parseHeader", "parseRecord"],
    ]);
  });

  it("creates a distinct symbol identity on delete followed by re-add", async () => {
    const { repo, db } = setupFixture(
      "strata-lineage-delreadd-",
      buildDeleteAndReaddFixture,
    );
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    const symbols =
      /** @type {Array<{ id: number, first_commit_seq: number, last_commit_seq: number|null }>} */ (
        db.prepare("SELECT * FROM symbols ORDER BY id").all()
      );
    expect(symbols).toHaveLength(2);
    expect(symbols[0]).toMatchObject({
      first_commit_seq: 1,
      last_commit_seq: 2,
    });
    expect(symbols[1]).toMatchObject({
      first_commit_seq: 3,
      last_commit_seq: null,
    });
    expect(db.prepare("SELECT COUNT(*) AS c FROM lineage_edges").get()).toEqual(
      {
        c: 0,
      },
    );
  });

  it("tracks net changes across first-parent merge commits", async () => {
    const { repo, db } = setupFixture(
      "strata-lineage-merge-",
      buildMergeCommitFixture,
    );
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    const versions =
      /** @type {Array<{ symbol_id: number, qualified_name: string, commit_seq: number }>} */ (
        db
          .prepare(
            "SELECT symbol_id, qualified_name, commit_seq FROM symbol_versions ORDER BY commit_seq",
          )
          .all()
      );
    expect(versions).toHaveLength(2);
    expect(versions[0].symbol_id).toBe(versions[1].symbol_id);
    expect(versions.map((v) => v.qualified_name)).toEqual([
      "fetchItem",
      "loadItem",
    ]);
  });

  it("produces identical tables across interrupted checkpoint/resume and uninterrupted runs", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-resume-"));
    const dbFull = openDatabase(":memory:");
    const dbResumed = openDatabase(":memory:");
    resources.push({ repo, db: dbFull }, { repo, db: dbResumed });

    buildRenamesAndMovesFixture(repo);
    const config = parseConfig({ pipeline: { batchCommits: 2 } });

    await indexRepository(dbFull, repo, config);
    buildLineage(dbFull, config);

    await indexRepository(dbResumed, repo, config);
    const firstHalf = buildLineage(dbResumed, config, { stopAfterSeq: 2 });
    expect(firstHalf.lastSeq).toBe(2);
    expect(firstHalf.commitsProcessed).toBe(2);

    const secondHalf = buildLineage(dbResumed, config);
    expect(secondHalf.lastSeq).toBe(4);
    expect(secondHalf.commitsProcessed).toBe(2);

    expect(dumpLineageTables(dbResumed)).toEqual(dumpLineageTables(dbFull));
  });

  it("loads only the checkpointed paths a resumed run touches, with the same result", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-lazy-"));
    const dbFull = openDatabase(":memory:");
    const dbResumed = openDatabase(":memory:");
    resources.push({ repo, db: dbFull }, { repo, db: dbResumed });

    const builder = new FixtureRepoBuilder(repo);
    for (const name of ["a", "b", "c", "d"]) {
      builder.write(
        `${name}.js`,
        `export function ${name}1(x) {\n  return x + 1;\n}\nexport function ${name}2(x) {\n  return x * 2;\n}\n`,
      );
    }
    builder.commit("c1");
    // Second commit: change a.js, rename b.js to e.js; c.js and d.js untouched.
    builder.write(
      "a.js",
      "export function a1(x) {\n  return x + 10;\n}\nexport function a2(x) {\n  return x * 2;\n}\n",
    );
    builder.rename("b.js", "e.js");
    builder.commit("c2");
    const config = parseConfig({});

    await indexRepository(dbFull, repo, config);
    const full = buildLineage(dbFull, config);
    // A run from the first commit reads nothing from the checkpoint.
    expect(full.statePathsLoaded).toBe(0);

    await indexRepository(dbResumed, repo, config);
    buildLineage(dbResumed, config, { stopAfterSeq: 1 });
    const resumed = buildLineage(dbResumed, config);
    expect(resumed.commitsProcessed).toBe(1);
    // a.js and b.js (the rename's old path); not c.js or d.js.
    expect(resumed.statePathsLoaded).toBe(2);
    expect(resumed.stateSymbolsInMemory).toBe(4);
    expect(dumpLineageTables(dbResumed)).toEqual(dumpLineageTables(dbFull));
  });

  it("supports incremental commits and rebuilds when lineage config changes", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-incr-"));
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    const builder = new FixtureRepoBuilder(repo);
    builder.write(
      "app.js",
      "export function runJob(n) {\n  const val = n + 1;\n  return val * 2;\n}\n",
    );
    builder.commit("c1");

    const config1 = parseConfig({});
    await indexRepository(db, repo, config1);
    const first = buildLineage(db, config1);
    expect(first.commitsProcessed).toBe(1);

    builder.write(
      "app.js",
      "export function executeJob(n) {\n  const val = n + 1;\n  return val * 2;\n}\n",
    );
    builder.commit("c2");

    await indexRepository(db, repo, config1);
    const incremental = buildLineage(db, config1);
    expect(incremental.commitsProcessed).toBe(1);
    expect(incremental.rebuilt).toBe(false);
    expect(getLineageStats(db).symbols).toBe(1);

    // Changing similarity threshold triggers lineage rebuild without re-parsing blobs
    const config2 = parseConfig({ lineage: { similarityThreshold: 0.75 } });
    const rebuilt = buildLineage(db, config2);
    expect(rebuilt.rebuilt).toBe(true);
    expect(rebuilt.commitsProcessed).toBe(2);
    expect(getLineageStats(db).symbols).toBe(1);
  });

  it("falls back to tiers 1 and 2 and records an issue when candidate pairs exceed limit", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-limit-"));
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    const builder = new FixtureRepoBuilder(repo);
    builder.write(
      "many.js",
      [
        "export function alpha(x) { return x + 1 + 2; }",
        "export function beta(x) { return x + 3 + 4; }",
        "export function gamma(x) { return x + 5 + 6; }",
      ].join("\n") + "\n",
    );
    builder.commit("c1");

    builder.write(
      "many.js",
      [
        "export function alpha2(x) { return x + 1 + 2 + 0; }",
        "export function beta2(x) { return x + 3 + 4 + 0; }",
        "export function gamma2(x) { return x + 5 + 6 + 0; }",
      ].join("\n") + "\n",
    );
    builder.commit("c2");

    const config = parseConfig({ limits: { maxCandidatePairsPerFile: 2 } });
    await indexRepository(db, repo, config);
    const result = buildLineage(db, config);

    expect(result.issueCount).toBe(1);
    const issue = db
      .prepare("SELECT kind, path FROM index_issues WHERE stage = 'lineage'")
      .get();
    expect(issue).toEqual({
      kind: "candidate_limit_exceeded",
      path: "many.js",
    });
  });

  it("preserves last good symbol set on failed blobs and continues across skipped commits", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-degrade-"));
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    const builder = new FixtureRepoBuilder(repo);
    builder.write("core.js", "export function stable() { return 42; }\n");
    builder.commit("c1");

    builder.write("core.js", "export function stable() { return 43; }\n");
    const c2 = builder.commit("c2");

    builder.write("core.js", "export function stable() { return 44; }\n");
    builder.commit("c3");

    const config = parseConfig({});
    await indexRepository(db, repo, config);

    // Simulate a failed parse for commit 2's blob
    const c2Blob = /** @type {{ new_blob: string }} */ (
      db
        .prepare("SELECT new_blob FROM file_changes WHERE commit_oid = ?")
        .get(c2)
    ).new_blob;
    db.prepare(
      "UPDATE blob_symbols SET status = 'failed', symbols_json = NULL WHERE blob_oid = ?",
    ).run(c2Blob);

    buildLineage(db, config);

    const symbols = db.prepare("SELECT id, last_commit_seq FROM symbols").all();
    // Should still be 1 continuous symbol, never deleted at c2!
    expect(symbols).toEqual([{ id: 1, last_commit_seq: null }]);
    const issue = db
      .prepare("SELECT kind FROM index_issues WHERE stage = 'lineage'")
      .get();
    expect(issue).toEqual({ kind: "unparseable_blob_preserved_state" });
  });

  it("resolves innermost symbol at location and walks bounded history with cycle guard", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-query-"));
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    const builder = new FixtureRepoBuilder(repo);
    builder.write(
      "svc.js",
      [
        "export class Service {",
        "  handle(req, ctx) {",
        "    if (!req || !req.id) return null;",
        "    const user = ctx.users.get(req.id);",
        "    if (!user) return null;",
        "    return { id: req.id, role: user.role };",
        "  }",
        "}",
      ].join("\n") + "\n",
    );
    const c1 = builder.commit("c1");

    builder.write(
      "svc.js",
      [
        "export class Service {",
        "  process(req, ctx) {",
        "    if (!req || !req.id) return null;",
        "    const user = ctx.users.get(req.id);",
        "    if (!user) return null;",
        "    return { id: req.id, role: user.role, active: true };",
        "  }",
        "}",
      ].join("\n") + "\n",
    );
    builder.commit("c2");

    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    // At HEAD, line 3 is inside both Service and Service.process -> innermost is Service.process
    const headResolved = resolveSymbolAtLocation(db, {
      path: "svc.js",
      line: 3,
    });
    expect(headResolved.symbol?.qualifiedName).toBe("Service.process");
    expect(headResolved.matches.map((m) => m.qualifiedName)).toEqual([
      "Service.process",
      "Service",
    ]);

    // At c1, line 3 resolves to Service.handle
    const c1Resolved = resolveSymbolAtLocation(db, {
      path: "svc.js",
      line: 3,
      commitOid: c1,
    });
    expect(c1Resolved.symbol?.qualifiedName).toBe("Service.handle");
    expect(c1Resolved.symbol?.symbolId).toBe(headResolved.symbol?.symbolId);

    const symbolId = headResolved.symbol?.symbolId;
    if (symbolId === undefined) throw new Error("Expected resolved symbol");
    const history = getSymbolHistory(db, symbolId, {
      maxDepth: 50,
    });
    expect(history?.versions).toHaveLength(2);
    expect(history?.edges).toHaveLength(1);
    expect(history?.edges[0].type).toBe("renamed");
  });

  it("preserves lineage continuity across too_many_files skipped commits", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-toomany-"));
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    const builder = new FixtureRepoBuilder(repo);
    builder.write("a.js", "export function keepAlive() { return 1; }\n");
    builder.commit("c1");

    // Exceed maxFilesPerCommitForSymbols = 2
    builder.write("a.js", "export function keepAlive() { return 2; }\n");
    builder.write("b.js", "export const b = 1;\n");
    builder.write("c.js", "export const c = 1;\n");
    builder.commit("c2 mass commit");

    builder.write("a.js", "export function keepAlive() { return 3; }\n");
    builder.commit("c3");

    const config = parseConfig({ limits: { maxFilesPerCommitForSymbols: 2 } });
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    const versions =
      /** @type {Array<{ symbol_id: number, commit_seq: number }>} */ (
        db
          .prepare(
            "SELECT symbol_id, commit_seq FROM symbol_versions WHERE qualified_name = 'keepAlive' ORDER BY commit_seq",
          )
          .all()
      );
    // c2 was not parsed, so its change to a.js is credited to c3, the next parsed
    // commit, even though c3's diff caches c2's blob.
    expect(versions.map((v) => v.commit_seq)).toEqual([1, 3]);
    expect(new Set(versions.map((v) => v.symbol_id)).size).toBe(1);
    // Every file of the skipped commit is recorded as stale, not silently empty.
    const stale = /** @type {Array<{ path: string }>} */ (
      db
        .prepare(
          "SELECT path FROM index_issues WHERE kind = 'skipped_commit_stale_state' ORDER BY path",
        )
        .all()
    );
    expect(stale.map((r) => r.path)).toEqual(["a.js", "b.js", "c.js"]);
  });

  it("writes the same lineage across a skipped commit in one run or two", async () => {
    const config = parseConfig({ limits: { maxFilesPerCommitForSymbols: 2 } });
    /** @param {FixtureRepoBuilder} builder */
    const firstPart = (builder) => {
      builder.write("a.js", "export function keepAlive() { return 1; }\n");
      builder.commit("c1");
      builder.write("a.js", "export function keepAlive() { return 2; }\n");
      builder.write("b.js", "export function b() { return 1; }\n");
      builder.write("c.js", "export function c() { return 1; }\n");
      builder.commit("c2 mass commit");
    };
    /** @param {FixtureRepoBuilder} builder */
    const secondPart = (builder) => {
      // c3 changes every file again: its diff parses (caches) c2's blobs.
      builder.write("a.js", "export function keepAlive() { return 3; }\n");
      builder.write("b.js", "export function b() { return 2; }\n");
      builder.commit("c3");
      builder.write("c.js", "export function c() { return 2; }\n");
      builder.commit("c4");
    };

    /** @type {Array<ReturnType<typeof dumpLineageTables>>} */
    const dumps = [];
    for (const split of [false, true]) {
      const repo = mkdtempSync(join(tmpdir(), "strata-lineage-skip-split-"));
      const db = openDatabase(":memory:");
      resources.push({ repo, db });
      const builder = new FixtureRepoBuilder(repo);
      firstPart(builder);
      if (split) {
        await indexRepository(db, repo, config);
        buildLineage(db, config);
      }
      secondPart(builder);
      await indexRepository(db, repo, config);
      buildLineage(db, config);
      dumps.push(dumpLineageTables(db));
    }
    expect(dumps[0].versions.length).toBeGreaterThan(0);
    expect(dumps[1]).toEqual(dumps[0]);
  });

  it("detects absorb merges and exercises LSH candidate bucketing on large files", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-absorb-lsh-"));
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    const builder = new FixtureRepoBuilder(repo);
    // 35 functions -> 35 * 35 = 1225 > 1000 LSH threshold when unmatched, plus absorb merge pair
    const bulkFuncsV1 = Array.from(
      { length: 35 },
      (_, idx) =>
        `export function fn_${idx}(v) { const x = v + ${idx}; return x * 2 + ${idx}; }`,
    );
    builder.write(
      "bulk.js",
      [
        ...bulkFuncsV1,
        "export function normalizeKey(raw) {",
        "  const trimmed = raw.trim().toLowerCase();",
        "  return trimmed.replace(/\\s+/g, '-');",
        "}",
        "export function lookupEntry(map, raw) {",
        "  const key = normalizeKey(raw);",
        "  return map.get(key) ?? null;",
        "}",
      ].join("\n") + "\n",
    );
    builder.commit("c1");

    const bulkFuncsV2 = Array.from(
      { length: 35 },
      (_, idx) =>
        `export function fnRenamed_${idx}(v) { const x = v + ${idx}; const y = x * 2 + ${idx}; return y; }`,
    );
    builder.write(
      "bulk.js",
      [
        ...bulkFuncsV2,
        "export function lookupEntry(map, raw) {",
        "  const trimmed = raw.trim().toLowerCase();",
        "  const key = trimmed.replace(/\\s+/g, '-');",
        "  return map.get(key) ?? null;",
        "}",
      ].join("\n") + "\n",
    );
    builder.commit("c2");

    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    const absorbMerge = db
      .prepare(
        `
        SELECT src.qualified_name AS from_name, dst.qualified_name AS to_name, e.type
        FROM lineage_edges e
        JOIN symbol_versions src ON src.id = e.from_version
        JOIN symbol_versions dst ON dst.id = e.to_version
        WHERE src.qualified_name = 'normalizeKey'
      `,
      )
      .all();
    expect(absorbMerge).toEqual([
      { from_name: "normalizeKey", to_name: "lookupEntry", type: "merged" },
    ]);
  });

  it("enforces maxDepth and cycle guard in recursive symbol history queries", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-cycleguard-"));
    const db = openDatabase(":memory:");
    resources.push({ repo, db });

    const builder = new FixtureRepoBuilder(repo);
    builder.write("loop.js", "export function step(x) { return x + 1; }\n");
    builder.commit("c1");
    builder.write("loop.js", "export function step(x) { return x + 2; }\n");
    builder.commit("c2");
    builder.write("loop.js", "export function step(x) { return x + 3; }\n");
    builder.commit("c3");

    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    const versions = /** @type {Array<{ id: number, symbol_id: number }>} */ (
      db
        .prepare(
          "SELECT id, symbol_id FROM symbol_versions ORDER BY commit_seq",
        )
        .all()
    );
    // Inject a synthetic cycle in lineage_edges to verify the recursive CTE cycle guard terminates safely
    db.prepare(
      "INSERT INTO lineage_edges (from_version, to_version, type, score, reason) VALUES (?, ?, 'modified', 1.0, 'synthetic cycle')",
    ).run(versions[2].id, versions[0].id);

    const boundedDepth1 = getSymbolHistory(db, versions[0].symbol_id, {
      maxDepth: 1,
    });
    expect(boundedDepth1?.edges.length).toBeGreaterThanOrEqual(1);
    expect(boundedDepth1?.edges.every((edge) => edge.depth <= 1)).toBe(true);

    const fullGuarded = getSymbolHistory(db, versions[0].symbol_id, {
      maxDepth: 50,
    });
    expect(fullGuarded?.edges.length).toBe(3);
  });
});

describe("absorb merges", () => {
  it("links a helper inlined into its caller even when the caller ends up smaller than the helper", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-lineage-inline-"));
    const db = openDatabase(":memory:");
    resources.push({ repo, db });
    const builder = new FixtureRepoBuilder(repo);
    builder.write(
      "merge.js",
      [
        "// The options are many, so the helper is larger than the caller it is inlined into.",
        "function mergeObjects(first = {}, second = {}, { lower = true, keepUndefined = true, sort = false, trim = false, strict = false } = {}) {",
        "  const result = new Map();",
        "  for (const [key, value] of [...Object.entries(first), ...Object.entries(second)]) {",
        "    result.set(key.toLowerCase(), value);",
        "  }",
        "  return Object.fromEntries(result);",
        "}",
        "",
        "export function mergeContainers(a, b) {",
        "  return mergeObjects(toObject(a), toObject(b));",
        "}",
        "",
      ].join("\n"),
    );
    builder.commit("c1");
    builder.write(
      "merge.js",
      [
        "export function mergeContainers(a, b) {",
        "  const first = toObject(a);",
        "  const second = toObject(b);",
        "  const result = new Map();",
        "  for (const [key, value] of [...Object.entries(first), ...Object.entries(second)]) {",
        "    result.set(key.toLowerCase(), value);",
        "  }",
        "  return Object.fromEntries(result);",
        "}",
        "",
      ].join("\n"),
    );
    builder.commit("c2 inline mergeObjects");

    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);

    const edges =
      /** @type {Array<{ from_name: string, to_name: string, type: string }>} */ (
        db
          .prepare(
            `
          SELECT f.qualified_name AS from_name, t.qualified_name AS to_name, e.type
          FROM lineage_edges e
          JOIN symbol_versions f ON f.id = e.from_version
          JOIN symbol_versions t ON t.id = e.to_version
          WHERE t.commit_seq = 2
          ORDER BY from_name
        `,
          )
          .all()
      );
    expect(edges.map((e) => [e.from_name, e.to_name, e.type])).toEqual([
      ["mergeContainers", "mergeContainers", "merged"],
      ["mergeObjects", "mergeContainers", "merged"],
    ]);
  });
});

describe("blob symbol cache", () => {
  /** @param {string} tag */
  const entry = (tag) =>
    /** @type {import("../src/builder.js").CachedBlob} */ ({
      status: "ok",
      json: null,
      skipKind: tag,
    });

  it("evicts least recently used entries to stay within its byte budget", () => {
    // Each entry costs 256 bytes of overhead plus its size.
    const cache = new BlobSymbolCache(100, 3_000);
    cache.set("a", entry("a"), 744); // 1,000
    cache.set("b", entry("b"), 744); // 2,000
    expect(cache.get("a")?.skipKind).toBe("a"); // a is now most recent
    cache.set("c", entry("c"), 1_744); // 2,000 more: evicts b, then fits
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")?.skipKind).toBe("a");
    expect(cache.get("c")?.skipKind).toBe("c");
    expect(cache.bytes).toBe(3_000);
    cache.set("big", entry("big"), 10_000); // larger than the budget: not kept
    expect(cache.get("big")).toBeUndefined();
    expect(cache.get("a")?.skipKind).toBe("a");
    cache.set("a", entry("a2"), 0); // replacing an entry releases its old cost
    expect(cache.bytes).toBe(256 + 2_000);
    expect(cache.stats).toMatchObject({
      maxBytes: 3_000,
      peakBytes: 3_000,
      peakEntries: 2,
      evictions: 1,
      hits: 4,
      misses: 2,
    });
  });

  it("also caps the number of entries", () => {
    const cache = new BlobSymbolCache(2, 1_000_000);
    cache.set("a", entry("a"), 0);
    cache.set("b", entry("b"), 0);
    cache.set("c", entry("c"), 0);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.map.size).toBe(2);
    expect(cache.stats.evictions).toBe(1);
  });

  it("empties on clear and counts the dropped entries as evictions", () => {
    const cache = new BlobSymbolCache(10, 1_000_000);
    cache.set("a", entry("a"), 100);
    cache.set("b", entry("b"), 100);
    cache.clear();
    expect(cache.map.size).toBe(0);
    expect(cache.bytes).toBe(0);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.stats.evictions).toBe(2);
  });

  it("writes the same lineage when its memory budget forces a flush and an empty cache", async () => {
    /** @type {Array<ReturnType<typeof dumpLineageTables>>} */
    const dumps = [];
    /** @type {Array<import("../src/builder.js").LineageResult>} */
    const results = [];
    // Memory reported as always over the budget: every check flushes and clears.
    for (const overBudget of [false, true]) {
      const { repo, db } = setupFixture(
        "strata-lineage-relief-",
        buildRenamesAndMovesFixture,
      );
      const config = parseConfig({});
      await indexRepository(db, repo, config);
      results.push(
        buildLineage(
          db,
          config,
          overBudget ? { memoryBudgetBytes: 0, memoryUsage: () => 1 } : {},
        ),
      );
      dumps.push(dumpLineageTables(db));
    }
    expect(dumps[0].versions.length).toBeGreaterThan(0);
    expect(dumps[1]).toEqual(dumps[0]);
    expect(results[0].memoryReliefs).toBe(0);
    expect(results[1].memoryReliefs).toBeGreaterThan(0);
  });

  it("writes the same lineage whatever the write batch's byte cap, and reports its peak", async () => {
    /** @type {Array<ReturnType<typeof dumpLineageTables>>} */
    const dumps = [];
    /** @type {Array<import("../src/builder.js").LineageResult>} */
    const results = [];
    // 1 byte: every commit is written in a batch of its own.
    for (const writeBatchBytes of [undefined, 1]) {
      const { repo, db } = setupFixture(
        "strata-lineage-batch-",
        buildRenamesAndMovesFixture,
      );
      const config = parseConfig({});
      await indexRepository(db, repo, config);
      results.push(
        buildLineage(
          db,
          config,
          writeBatchBytes === undefined ? {} : { writeBatchBytes },
        ),
      );
      dumps.push(dumpLineageTables(db));
    }
    expect(dumps[0].versions.length).toBeGreaterThan(0);
    expect(dumps[1]).toEqual(dumps[0]);
    // All commits pending at once, versus one commit's rows at most.
    expect(results[1].writeBatchPeakBytes).toBeGreaterThan(0);
    expect(results[0].writeBatchPeakBytes).toBeGreaterThan(
      /** @type {number} */ (results[1].writeBatchPeakBytes),
    );
  });

  it("estimates a commit's pending bytes from its rows and strings", () => {
    const empty = {
      newSymbols: [],
      closedSymbols: [],
      newVersions: [],
      newEdges: [],
      stateUpserts: [],
      stateDeletes: [],
      issues: [],
    };
    expect(estimateMutationBytes(empty)).toBe(0);
    const edge = { fromVersion: 1, toVersion: 2, type: "modified", score: 1 };
    const short = estimateMutationBytes({
      ...empty,
      newEdges: [{ ...edge, reason: "{}" }],
    });
    const long = estimateMutationBytes({
      ...empty,
      newEdges: [{ ...edge, reason: "x".repeat(10_002) }],
    });
    expect(short).toBe(128 + 2 * ("modified".length + 2));
    expect(long - short).toBe(2 * 10_000);
  });

  it("writes the same lineage with no cache as with the default cache, and reports its use", async () => {
    /** @type {Array<ReturnType<typeof dumpLineageTables>>} */
    const dumps = [];
    /** @type {Array<import("../src/builder.js").LineageResult>} */
    const results = [];
    for (const blobCacheBytes of [undefined, 0]) {
      const { repo, db } = setupFixture(
        "strata-lineage-cache-",
        // Deleting and re-adding a file loads the same blob twice: one cache hit.
        buildDeleteAndReaddFixture,
      );
      const config = parseConfig({});
      await indexRepository(db, repo, config);
      results.push(
        buildLineage(
          db,
          config,
          blobCacheBytes === undefined ? {} : { blobCacheBytes },
        ),
      );
      dumps.push(dumpLineageTables(db));
    }
    expect(dumps[0].versions.length).toBeGreaterThan(0);
    expect(dumps[1]).toEqual(dumps[0]);
    expect(results[0].blobCache?.hits).toBeGreaterThan(0);
    expect(results[0].blobCache?.peakBytes).toBeGreaterThan(0);
    expect(results[1].blobCache).toMatchObject({
      maxBytes: 0,
      peakBytes: 0,
      peakEntries: 0,
      hits: 0,
    });
  });
});
