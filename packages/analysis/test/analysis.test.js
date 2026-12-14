import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createQueryBudget,
  indexRepository,
  indexSymbols,
  openDatabase,
  parseConfig,
} from "@strata/core";
import { buildLineage, resolveSymbolAtLocation } from "@strata/lineage";
import {
  analyzeRepository,
  classifySymbolVersion,
  getCochangeForFile,
  getCochangeForSymbol,
  getCommitChangeSummary,
  getRefactorAttribution,
  getSuspectsForSymbol,
  importEdgesAtSeq,
  isBugFixCommit,
  isTrivialDiffLine,
  parseDiffDeletedRanges,
  unquoteGitPath,
  parsePorcelainBlame,
} from "../src/index.js";

/** @type {string[]} */
const tempDirs = [];

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "strata-analysis-test-"));
  tempDirs.push(dir);
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Strata Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "strata@example.com"], {
    cwd: dir,
  });
  return dir;
}

/**
 * @param {string} repoDir
 * @param {Record<string, string|null>} files
 * @param {string} message
 * @param {number} timestampSec
 * @returns {string}
 */
function commitFiles(repoDir, files, message, timestampSec) {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = join(repoDir, relPath);
    if (content === null) {
      rmSync(abs, { force: true });
    } else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
    }
  }
  execFileSync("git", ["add", "-A"], { cwd: repoDir });
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: `${timestampSec} +0000`,
    GIT_COMMITTER_DATE: `${timestampSec} +0000`,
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

describe("analysis unit helpers", () => {
  it("classifies symbol versions across add, format, signature, behavior, rename, move, and refactor", () => {
    const base = {
      id: 1,
      symbol_id: 1,
      commit_oid: "a".repeat(40),
      commit_seq: 1,
      path: "src/a.js",
      qualified_name: "calc",
      kind: "function",
      start_line: 1,
      end_line: 5,
      signature_hash: "sig1",
      body_hash: "body1",
      normalized_hash: "norm1",
      change_class: null,
    };
    const prior = new Map([[1, base]]);

    expect(classifySymbolVersion(base, [], prior)).toBe("add");
    expect(
      classifySymbolVersion(
        { ...base, id: 2, body_hash: "body2" },
        [{ from_version: 1, to_version: 2, type: "modified", score: 1 }],
        prior,
      ),
    ).toBe("format");
    expect(
      classifySymbolVersion(
        { ...base, id: 3, signature_hash: "sig2", normalized_hash: "norm2" },
        [{ from_version: 1, to_version: 3, type: "modified", score: 0.92 }],
        prior,
      ),
    ).toBe("signature");
    expect(
      classifySymbolVersion(
        { ...base, id: 4, body_hash: "body4", normalized_hash: "norm4" },
        [{ from_version: 1, to_version: 4, type: "modified", score: 0.8 }],
        prior,
      ),
    ).toBe("behavior");
    expect(
      classifySymbolVersion(
        { ...base, id: 5, qualified_name: "compute" },
        [{ from_version: 1, to_version: 5, type: "renamed", score: 0.98 }],
        prior,
      ),
    ).toBe("rename");
    expect(
      classifySymbolVersion(
        { ...base, id: 6, path: "src/b.js" },
        [{ from_version: 1, to_version: 6, type: "moved", score: 0.99 }],
        prior,
      ),
    ).toBe("move");
    expect(
      classifySymbolVersion(
        { ...base, id: 7, normalized_hash: "norm7" },
        [{ from_version: 1, to_version: 7, type: "split", score: 0.85 }],
        prior,
      ),
    ).toBe("refactor");
  });

  it("identifies bug-fix commits and ignores trivial whitespace/comment diff lines", () => {
    const keywords = ["fix", "bug", "regression"];
    expect(isBugFixCommit("fix: handle empty cart", keywords)).toBe(true);
    expect(isBugFixCommit("Resolves #142", keywords)).toBe(true);
    expect(isBugFixCommit("feat: add dark mode", keywords)).toBe(false);

    expect(isTrivialDiffLine("   ")).toBe(true);
    expect(isTrivialDiffLine("  // a comment")).toBe(true);
    expect(isTrivialDiffLine("  /* block */")).toBe(true);
    expect(isTrivialDiffLine("  return x + 1;")).toBe(false);

    const diff = [
      "diff --git a/src/a.js b/src/a.js",
      "--- a/src/a.js",
      "+++ b/src/a.js",
      "@@ -3,2 +3,2 @@",
      "-  // just a comment",
      "-",
      "+  // updated comment",
      "@@ -10,1 +10,1 @@",
      "-  return a - b;",
      "+  return a + b;",
    ].join("\n");
    expect(parseDiffDeletedRanges(diff)).toEqual([
      { oldPath: "src/a.js", startLine: 10, count: 1 },
    ]);

    const blame = [
      `${"1".repeat(40)} 10 12 1`,
      "author Strata",
      "filename src/old.js",
      "\treturn a - b;",
    ].join("\n");
    expect(parsePorcelainBlame(blame, "src/new.js")).toEqual([
      {
        commitOid: "1".repeat(40),
        origPath: "src/old.js",
        origLine: 10,
        finalLine: 12,
      },
    ]);
  });
});

describe("SZZ diff parsing (M16)", () => {
  it("reads real git diffs with header-like content, code starting with *, and quoted paths", () => {
    expect(isTrivialDiffLine("   * continues a block comment")).toBe(true);
    expect(isTrivialDiffLine("*/")).toBe(true);
    expect(isTrivialDiffLine("  *ptr = 1;")).toBe(false);
    expect(isTrivialDiffLine("  *items() {")).toBe(false);
    expect(unquoteGitPath('"a/\\303\\274 \\t\\"x.js"')).toBe('a/ü \t"x.js');
    expect(unquoteGitPath("a/sp ace.js\t")).toBe("a/sp ace.js");

    const repoDir = makeTempRepo();
    const names = ["q.sql.js", "sp ace.js", "ü.js", "ta\tb.js", 'q"t.js'];
    const before = {
      "q.sql.js": "const q = `\n-- select everything\nSELECT 1\n`;\n",
      "sp ace.js": "export function a() {\n  return 1;\n}\n",
      "ü.js": "export function u() {\n  return 1;\n}\n",
      "ta\tb.js": "export function t() {\n  return 1;\n}\n",
      'q"t.js': "function* g() {\n  *other();\n}\n",
    };
    const t0 = 1_700_000_000;
    const parent = commitFiles(repoDir, before, "base", t0);
    const after = {
      "q.sql.js": "const q = `\nSELECT 1\n`;\n",
      "sp ace.js": "export function a() {\n  return 2;\n}\n",
      "ü.js": "export function u() {\n  return 2;\n}\n",
      "ta\tb.js": "export function t() {\n  return 2;\n}\n",
      'q"t.js': "function* g() {\n  yield 1;\n}\n",
    };
    const fix = commitFiles(repoDir, after, "fix", t0 + 100);
    const diff = execFileSync(
      "git",
      [
        "diff",
        "--unified=0",
        "--no-color",
        "--no-ext-diff",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "-M",
        parent,
        fix,
      ],
      { cwd: repoDir, encoding: "utf8" },
    );
    const ranges = parseDiffDeletedRanges(diff);
    expect(ranges.map((r) => r.oldPath).sort()).toEqual([...names].sort());
    // The deleted "-- select everything" line is content, not a file header.
    expect(ranges.find((r) => r.oldPath === "q.sql.js")).toEqual({
      oldPath: "q.sql.js",
      startLine: 2,
      count: 1,
    });
    // "*other();" is code, so that hunk counts.
    expect(ranges.find((r) => r.oldPath === 'q"t.js')?.startLine).toBe(2);
  });
});

describe("analysis pipeline integration", () => {
  it("excludes mass format commits and over-limit commits from co-change while reporting confidence", async () => {
    const repoDir = makeTempRepo();
    const baseTime = 1_700_000_000;

    commitFiles(
      repoDir,
      {
        "src/a.js": "export function alpha(x) {\n  return x + 1;\n}\n",
        "src/b.js": "export function beta(x) {\n  return x * 2;\n}\n",
        "src/c.js": "export function gamma(x) {\n  return x - 1;\n}\n",
      },
      "feat: initial modules",
      baseTime,
    );
    commitFiles(
      repoDir,
      {
        "src/a.js": "export function alpha(x) {\n  return x + 2;\n}\n",
        "src/b.js": "export function beta(x) {\n  return x * 3;\n}\n",
      },
      "feat: update alpha and beta 1",
      baseTime + 3600,
    );
    commitFiles(
      repoDir,
      {
        "src/a.js": "export function alpha(x) {\n  return x + 3;\n}\n",
        "src/b.js": "export function beta(x) {\n  return x * 4;\n}\n",
      },
      "feat: update alpha and beta 2",
      baseTime + 7200,
    );
    // Mass reformat commit (format-only across 3 symbols -> must be excluded!)
    commitFiles(
      repoDir,
      {
        "src/a.js": "export function alpha( x ) {\n  return x + 3;\n}\n",
        "src/b.js": "export function beta( x ) {\n  return x * 4;\n}\n",
        "src/c.js": "export function gamma( x ) {\n  return x - 1;\n}\n",
      },
      "style: format all files",
      baseTime + 10800,
    );
    // Over-limit commit (5 files > maxFilesPerCommitForCochange=3 -> must be excluded!)
    commitFiles(
      repoDir,
      {
        "src/a.js": "export function alpha(x) {\n  return x + 10;\n}\n",
        "src/b.js": "export function beta(x) {\n  return x * 10;\n}\n",
        "src/c.js": "export function gamma(x) {\n  return x - 10;\n}\n",
        "src/d.js": "export function delta(x) {\n  return x;\n}\n",
      },
      "chore: bulk touch 4 files",
      baseTime + 14400,
    );

    const config = parseConfig({
      limits: { maxFilesPerCommitForCochange: 3 },
      cochange: { minSupport: 3 },
    });
    const db = openDatabase(":memory:");
    try {
      await indexRepository(db, repoDir, config);
      await indexSymbols(db, repoDir, config);
      buildLineage(db, config);
      const summary = await analyzeRepository(db, repoDir, config);

      expect(summary.cochange.excludedMassChange).toBeGreaterThanOrEqual(1);
      expect(summary.cochange.excludedTooManyFiles).toBeGreaterThanOrEqual(1);

      const alphaSym = resolveSymbolAtLocation(db, {
        path: "src/a.js",
        line: 1,
      }).symbol;
      expect(alphaSym).not.toBeNull();
      if (!alphaSym) throw new Error("expected alphaSym");

      const symPartners = getCochangeForSymbol(db, alphaSym.symbolId);
      expect(symPartners.length).toBe(1);
      expect(symPartners[0].path).toBe("src/b.js");
      expect(symPartners[0].support).toBe(3);
      expect(symPartners[0].confidence).toBeCloseTo(1, 5);
      expect(symPartners[0].weight).toBeGreaterThan(0);

      const filePartners = getCochangeForFile(db, "src/a.js");
      expect(filePartners.map((p) => p.path)).toEqual(["src/b.js"]);
      expect(filePartners[0].support).toBe(3);
    } finally {
      db.close();
    }
  });

  it("tracks SZZ through renames, ignores format/refactor decoys, ranks suspects with evidence, and supports refactor attribution", async () => {
    const repoDir = makeTempRepo();
    const baseTime = 1_700_100_000;

    commitFiles(
      repoDir,
      {
        "src/pricing.js": [
          "export function computeTotal(price, discount) {",
          "  const safeDiscount = Math.max(0, discount);",
          "  return price - safeDiscount;",
          "}",
        ].join("\n"),
      },
      "feat: initial pricing",
      baseTime,
    );

    // Commit 2: Bug-introducing behavior change
    const bugIntroOid = commitFiles(
      repoDir,
      {
        "src/pricing.js": [
          "export function computeTotal(price, discount) {",
          "  return price - discount;",
          "}",
        ].join("\n"),
      },
      "feat: allow arbitrary discount",
      baseTime + 3600,
    );

    // Commit 3: Pure formatting decoy
    const formatDecoyOid = commitFiles(
      repoDir,
      {
        "src/pricing.js": [
          "export function computeTotal( price, discount ) {",
          "  return price - discount ;",
          "}",
        ].join("\n"),
      },
      "style: reformat pricing",
      baseTime + 7200,
    );

    // Commit 4: File rename decoy
    const renameOid = commitFiles(
      repoDir,
      {
        "src/pricing.js": null,
        "src/billing.js": [
          "export function computeTotal( price, discount ) {",
          "  return price - discount ;",
          "}",
        ].join("\n"),
      },
      "refactor: move pricing to billing",
      baseTime + 10800,
    );

    // Commit 5: Bug fix
    const fixOid = commitFiles(
      repoDir,
      {
        "src/billing.js": [
          "export function computeTotal( price, discount ) {",
          "  const capped = Math.min( price, Math.max( 0, discount ) );",
          "  return price - capped ;",
          "}",
        ].join("\n"),
      },
      "fix: prevent negative total on excessive discount (#99)",
      baseTime + 14400,
    );

    // Commit 6: Delete a helper symbol to verify delete summary
    commitFiles(
      repoDir,
      {
        "src/billing.js": [
          "export function computeTotal( price, discount ) {",
          "  const capped = Math.min( price, Math.max( 0, discount ) );",
          "  return price - capped ;",
          "}",
          "export function tempHelper() { return 1; }",
        ].join("\n"),
      },
      "feat: add tempHelper",
      baseTime + 18000,
    );
    const deleteOid = commitFiles(
      repoDir,
      {
        "src/billing.js": [
          "export function computeTotal( price, discount ) {",
          "  const capped = Math.min( price, Math.max( 0, discount ) );",
          "  return price - capped ;",
          "}",
        ].join("\n"),
      },
      "chore: remove tempHelper",
      baseTime + 21600,
    );

    const config = parseConfig({});
    const db = openDatabase(":memory:");
    try {
      await indexRepository(db, repoDir, config);
      await indexSymbols(db, repoDir, config);
      buildLineage(db, config);
      await analyzeRepository(db, repoDir, config);

      const resolved = resolveSymbolAtLocation(db, {
        path: "src/billing.js",
        line: 2,
      });
      expect(resolved.symbol).not.toBeNull();
      if (!resolved.symbol) throw new Error("expected resolved.symbol");
      const symbolId = resolved.symbol.symbolId;

      const suspectResult = getSuspectsForSymbol(db, symbolId);
      expect(suspectResult.label).toBe("suspect");
      expect(suspectResult.suspects.length).toBeGreaterThan(0);

      // Suspects are for a regression seen now: the most recent behavior change
      // (the fix) leads, and the commit SZZ traced through the rename follows,
      // with its SZZ evidence.
      const [top, second] = suspectResult.suspects;
      expect(top.commitOid).toBe(fixOid);
      expect(top.label).toBe("suspect");
      expect(top.rank).toBe(1);
      expect(second.commitOid).toBe(bugIntroOid);
      expect(second.rank).toBe(2);
      expect(second.evidence.some((e) => e.kind === "szz_link")).toBe(true);
      expect(second.evidence.some((e) => e.kind === "behavior_change")).toBe(
        true,
      );

      // Every point of every suspect's score is backed by an evidence item (M14).
      const all = db
        .prepare("SELECT score, evidence_json FROM suspects")
        .all()
        .map((/** @type {any} */ r) => ({
          score: r.score,
          evidence: JSON.parse(r.evidence_json),
        }));
      expect(all.length).toBeGreaterThan(1);
      for (const s of all) {
        const sum = s.evidence.reduce(
          (/** @type {number} */ n, /** @type {{ weight: number }} */ e) =>
            n + e.weight,
          0,
        );
        expect(sum).toBeCloseTo(s.score, 3);
      }
      expect(
        all.some((s) =>
          s.evidence.some((/** @type {any} */ e) => e.kind === "symbol_added"),
        ),
      ).toBe(true);

      // Decoy format & rename commits must not outrank or appear as SZZ suspects
      expect(
        suspectResult.suspects.some((s) => s.commitOid === formatDecoyOid),
      ).toBe(false);
      expect(
        suspectResult.suspects.some((s) => s.commitOid === renameOid),
      ).toBe(false);

      // Refactor attribution should surface the rename/move commit with evidence
      const refactors = getRefactorAttribution(db, symbolId);
      expect(refactors.length).toBeGreaterThan(0);
      expect(refactors.some((r) => r.commitOid === renameOid)).toBe(true);
      expect(refactors[0].evidence.length).toBeGreaterThan(0);

      // Commit summaries
      const fixSummary = getCommitChangeSummary(db, fixOid);
      expect(fixSummary?.byClass.behavior).toBe(1);
      const deleteSummary = getCommitChangeSummary(db, deleteOid);
      expect(deleteSummary?.byClass.delete).toBe(1);
      expect(deleteSummary?.deletedTotal).toBe(1);
      expect(deleteSummary?.truncated).toBe(false);

      // Lists are capped and stop at a budget; counts stay complete.
      const firstOid = /** @type {{ oid: string }} */ (
        db
          .prepare(
            "SELECT commit_oid AS oid FROM symbol_versions GROUP BY commit_oid ORDER BY COUNT(*) DESC, commit_oid LIMIT 1",
          )
          .get()
      ).oid;
      const firstSummary = getCommitChangeSummary(db, firstOid);
      const added = firstSummary?.versionsTotal ?? 0;
      expect(added).toBeGreaterThan(0);
      expect(firstSummary?.versions).toHaveLength(added);
      expect(firstSummary?.truncated).toBe(false);
      const capped = getCommitChangeSummary(db, firstOid, {
        maxItems: added - 1,
      });
      expect(capped?.versions).toEqual(
        firstSummary?.versions.slice(0, added - 1),
      );
      expect(capped?.versionsTotal).toBe(added);
      expect(capped?.byClass).toEqual(firstSummary?.byClass);
      expect(capped?.truncated).toBe(true);
      const expired = createQueryBudget(0);
      const stopped = getCommitChangeSummary(db, firstOid, { budget: expired });
      expect(stopped?.versions).toEqual([]);
      expect(stopped?.truncated).toBe(true);
      expect(expired.exceeded).toBe(true);

      // Each list query stops at an expired budget and says so on the budget.
      for (const run of [
        /** @param {ReturnType<typeof createQueryBudget>} budget */
        (budget) => getSuspectsForSymbol(db, symbolId, { budget }).suspects,
        /** @param {ReturnType<typeof createQueryBudget>} budget */
        (budget) => getCochangeForSymbol(db, symbolId, { budget }),
        /** @param {ReturnType<typeof createQueryBudget>} budget */
        (budget) => importEdgesAtSeq(db, 1_000_000, { budget }),
      ]) {
        const budget = createQueryBudget(0);
        expect(run(budget)).toEqual([]);
        expect(budget.exceeded).toBe(true);
        const roomy = createQueryBudget(60_000);
        run(roomy);
        expect(roomy.exceeded).toBe(false);
      }
      expect(
        getSuspectsForSymbol(db, symbolId, {
          budget: createQueryBudget(60_000),
        }).suspects,
      ).toEqual(suspectResult.suspects);

      // A commit's deleted symbols are found through an index, not a table scan.
      const plan = db
        .prepare(
          "EXPLAIN QUERY PLAN SELECT COUNT(*) FROM symbols WHERE last_commit_seq = ?",
        )
        .all(1)
        .map((r) => /** @type {{ detail: string }} */ (r).detail)
        .join(" ");
      expect(plan).toContain("idx_symbols_last_commit");
    } finally {
      db.close();
    }
  });

  it("parses a commit over the blame limit but does not blame it", async () => {
    const repoDir = makeTempRepo();
    const t0 = 1_700_300_000;
    const others = (/** @type {number} */ v) => ({
      "src/b.js": `export const b = ${v};\n`,
      "src/c.js": `export const c = ${v};\n`,
      "src/d.js": `export const d = ${v};\n`,
    });
    commitFiles(
      repoDir,
      {
        "src/a.js": "export function alpha(x) {\n  return x + 1;\n}\n",
        ...others(1),
      },
      "initial",
      t0,
    );
    // Four files: over a blame limit of 3, under the symbol limit.
    commitFiles(
      repoDir,
      {
        "src/a.js": "export function alpha(x) {\n  return x - 1;\n}\n",
        ...others(2),
      },
      "codemod across the tree",
      t0 + 100,
    );
    const codemodSeq = 2;
    commitFiles(
      repoDir,
      { "src/a.js": "export function alpha(x) {\n  return x + 1;\n}\n" },
      "fix: alpha regression",
      t0 + 200,
    );

    /** @param {number} blameLimit */
    const blamedAt = async (blameLimit) => {
      const config = parseConfig({
        limits: { maxFilesPerCommitForBlame: blameLimit },
      });
      const db = openDatabase(":memory:");
      try {
        await indexRepository(db, repoDir, config);
        buildLineage(db, config);
        await analyzeRepository(db, repoDir, config);
        const parsedVersions = /** @type {{ n: number }} */ (
          db
            .prepare(
              "SELECT COUNT(*) AS n FROM symbol_versions WHERE commit_seq = ?",
            )
            .get(codemodSeq)
        ).n;
        const suspects = /** @type {Array<{ s: number }>} */ (
          db
            .prepare("SELECT DISTINCT suspect_commit_seq AS s FROM szz_links")
            .all()
        ).map((r) => r.s);
        return { parsedVersions, suspects };
      } finally {
        db.close();
      }
    };

    const limited = await blamedAt(3);
    expect(limited.parsedVersions).toBeGreaterThan(0);
    expect(limited.suspects).not.toContain(codemodSeq);
    const unlimited = await blamedAt(10);
    expect(unlimited.suspects).toContain(codemodSeq);
  });

  it("blames several hunks of one file in one call and links each to its own suspect", async () => {
    const repoDir = makeTempRepo();
    const baseTime = 1_700_200_000;
    /** @param {string} aBody @param {string} bBody */
    const source = (aBody, bBody) =>
      [
        "export function alpha(x) {",
        `  return ${aBody};`,
        "}",
        "",
        "export const filler1 = 1;",
        "export const filler2 = 2;",
        "",
        "export function beta(y) {",
        `  return ${bBody};`,
        "}",
      ].join("\n");

    commitFiles(
      repoDir,
      { "src/calc.js": source("x + 1", "y * 2") },
      "feat: add calc",
      baseTime,
    );
    const alphaBugOid = commitFiles(
      repoDir,
      { "src/calc.js": source("x - 1", "y * 2") },
      "feat: change alpha",
      baseTime + 3600,
    );
    const betaBugOid = commitFiles(
      repoDir,
      { "src/calc.js": source("x - 1", "y * 3") },
      "feat: change beta",
      baseTime + 7200,
    );
    // A formatting-only change to beta's line: its blame must be redone with
    // this commit ignored, from the combined blame's range.
    const formatOid = commitFiles(
      repoDir,
      { "src/calc.js": source("x - 1", "y*3") },
      "style: tighten beta",
      baseTime + 10800,
    );
    const fixOid = commitFiles(
      repoDir,
      { "src/calc.js": source("x + 1", "y * 2") },
      "fix: restore alpha and beta results",
      baseTime + 14400,
    );

    const db = openDatabase(":memory:");
    const config = parseConfig({});
    await indexRepository(db, repoDir, config);
    buildLineage(db, config);
    await analyzeRepository(db, repoDir, config);

    const links =
      /** @type {Array<{ suspect: string, name: string, lines: number }>} */ (
        db
          .prepare(
            `SELECT l.suspect_commit_oid AS suspect, l.blamed_lines AS lines,
             (SELECT qualified_name FROM symbol_versions v
              WHERE v.symbol_id = l.symbol_id LIMIT 1) AS name
           FROM szz_links l
           WHERE l.fix_commit_oid = ? ORDER BY name`,
          )
          .all(fixOid)
      );
    expect(links).toEqual([
      { suspect: alphaBugOid, name: "alpha", lines: 1 },
      { suspect: betaBugOid, name: "beta", lines: 1 },
    ]);
    expect(links.some((l) => l.suspect === formatOid)).toBe(false);
    db.close();
  });

  it("produces identical analysis tables when resumed from a checkpoint", async () => {
    const repoDir = makeTempRepo();
    const baseTime = 1_700_200_000;

    commitFiles(
      repoDir,
      {
        "src/app.js": "export function run(n) {\n  return n + 1;\n}\n",
        "src/util.js": "export function fmt(n) {\n  return String(n);\n}\n",
      },
      "feat: init",
      baseTime,
    );
    commitFiles(
      repoDir,
      {
        "src/app.js": "export function run(n) {\n  return n + 2;\n}\n",
        "src/util.js": "export function fmt(n) {\n  return `#${n}`;\n}\n",
      },
      "feat: step 2",
      baseTime + 3600,
    );
    commitFiles(
      repoDir,
      {
        "src/app.js": "export function run(n) {\n  return n * 2;\n}\n",
        "src/util.js": "export function fmt(n) {\n  return `[${n}]`;\n}\n",
      },
      "fix: multiply instead of add",
      baseTime + 7200,
    );

    const config = parseConfig({ cochange: { minSupport: 2 } });
    const fullDb = openDatabase(":memory:");
    const resumedDb = openDatabase(":memory:");

    try {
      await indexRepository(fullDb, repoDir, config);
      await indexSymbols(fullDb, repoDir, config);
      buildLineage(fullDb, config);
      await analyzeRepository(fullDb, repoDir, config);

      await indexRepository(resumedDb, repoDir, config);
      await indexSymbols(resumedDb, repoDir, config);
      buildLineage(resumedDb, config);
      await analyzeRepository(resumedDb, repoDir, config, { stopAfterSeq: 2 });
      await analyzeRepository(resumedDb, repoDir, config);

      const snapshot = (
        /** @type {import("better-sqlite3").Database} */ db,
      ) => ({
        classes: db
          .prepare(
            "SELECT id, change_class FROM symbol_versions ORDER BY id ASC",
          )
          .all(),
        cochange: db
          .prepare(
            "SELECT a, b, level, support, round(confidence_ab, 6) AS cab, round(weight, 6) AS w FROM cochange ORDER BY level, a, b",
          )
          .all(),
        szz: db
          .prepare(
            "SELECT fix_commit_oid, suspect_commit_oid, symbol_id, path, blamed_lines FROM szz_links ORDER BY fix_commit_seq, suspect_commit_seq, path",
          )
          .all(),
        suspects: db
          .prepare(
            "SELECT symbol_id, commit_oid, score, rank, label FROM suspects ORDER BY symbol_id, rank",
          )
          .all(),
      });

      expect(snapshot(resumedDb)).toEqual(snapshot(fullDb));
    } finally {
      fullDb.close();
      resumedDb.close();
    }
  });
});
