import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "@strata/core";
import { buildLineage, resolveSymbolAtLocation } from "@strata/lineage";
import {
  analyzeRepository,
  getSuspectsForSymbol,
  runBisect,
  runSzz,
} from "../src/index.js";

/** @type {Array<() => void>} */
const cleanups = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** @param {string} prefix */
function tempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeRepo() {
  const dir = tempDir("strata-analysis-regress-");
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
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repo,
    encoding: "utf8",
  }).trim();
}

function memoryDb() {
  const db = openDatabase(":memory:");
  cleanups.push(() => db.close());
  return db;
}

/**
 * @param {import("better-sqlite3").Database} db
 * @param {string} repo
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ reindex?: boolean }} [options]
 */
async function fullPipeline(db, repo, config, options = {}) {
  await indexRepository(db, repo, config, options);
  buildLineage(db, config);
  await analyzeRepository(db, repo, config);
}

/** @param {import("better-sqlite3").Database} db */
function snapshot(db) {
  return {
    symbols: db.prepare("SELECT * FROM symbols ORDER BY id").all(),
    versions: db
      .prepare(
        "SELECT id, symbol_id, commit_oid, path, qualified_name, change_class FROM symbol_versions ORDER BY id",
      )
      .all(),
    edges: db
      .prepare(
        "SELECT * FROM lineage_edges ORDER BY from_version, to_version, type",
      )
      .all(),
    cochange: db
      .prepare(
        "SELECT a, b, level, support, round(weight, 6) AS w FROM cochange ORDER BY level, a, b",
      )
      .all(),
    szz: db
      .prepare(
        "SELECT fix_commit_oid, suspect_commit_oid, symbol_id, path, blamed_lines FROM szz_links ORDER BY fix_commit_seq, suspect_commit_seq, path",
      )
      .all(),
    suspects: db
      .prepare(
        "SELECT symbol_id, commit_oid, score, rank FROM suspects ORDER BY symbol_id, rank",
      )
      .all(),
  };
}

/** @param {string} repo */
function buildSmallHistory(repo) {
  const t = 1_700_300_000;
  commitFiles(
    repo,
    {
      "src/app.js": "export function run(n) {\n  return n + 1;\n}\n",
      "src/util.js": "export function fmt(n) {\n  return String(n);\n}\n",
    },
    "feat: init",
    t,
  );
  commitFiles(
    repo,
    {
      "src/app.js": "export function run(n) {\n  return n + 2;\n}\n",
      "src/util.js": "export function fmt(n) {\n  return `#${n}`;\n}\n",
    },
    "feat: step 2",
    t + 3600,
  );
  return commitFiles(
    repo,
    {
      "src/app.js": "export function run(n) {\n  return n * 2;\n}\n",
      "src/util.js": "export function fmt(n) {\n  return `[${n}]`;\n}\n",
    },
    "fix: multiply instead of add",
    t + 7200,
  );
}

describe("rebuilds after lineage config changes (C1)", () => {
  it("rebuilds lineage and analysis without foreign key errors and matches a fresh index", async () => {
    const repo = makeRepo();
    buildSmallHistory(repo);
    const configA = parseConfig({ cochange: { minSupport: 2 } });
    const configB = parseConfig({
      cochange: { minSupport: 2 },
      lineage: { similarityThreshold: 0.6 },
    });

    const db = memoryDb();
    await fullPipeline(db, repo, configA);
    expect(db.prepare("SELECT COUNT(*) AS n FROM suspects").get()).not.toEqual({
      n: 0,
    });

    // Previously: FOREIGN KEY constraint failed (suspects/szz_links -> symbols).
    const rebuilt = buildLineage(db, configB);
    expect(rebuilt.rebuilt).toBe(true);
    await analyzeRepository(db, repo, configB);

    const fresh = memoryDb();
    await fullPipeline(fresh, repo, configB);
    const after = snapshot(db);
    expect(after).toEqual(snapshot(fresh));
    const versions = /** @type {Array<{ change_class: string|null }>} */ (
      after.versions
    );
    expect(versions.every((v) => v.change_class !== null)).toBe(true);
  });
});

describe("strata index --reindex after a history rewrite (C2)", () => {
  it("drops history and derived data and matches a fresh index", async () => {
    const repo = makeRepo();
    buildSmallHistory(repo);
    const config = parseConfig({ cochange: { minSupport: 2 } });
    const db = memoryDb();
    await fullPipeline(db, repo, config);

    execFileSync("git", ["reset", "-q", "--hard", "HEAD~1"], { cwd: repo });
    commitFiles(
      repo,
      { "src/app.js": "export function run(n) {\n  return n - 1;\n}\n" },
      "fix: subtract instead",
      1_700_310_000,
    );

    await expect(indexRepository(db, repo, config)).rejects.toThrow(
      "--reindex",
    );
    await fullPipeline(db, repo, config, { reindex: true });

    const fresh = memoryDb();
    await fullPipeline(fresh, repo, config);
    expect(snapshot(db)).toEqual(snapshot(fresh));
  });
});

describe("SZZ truncated git output (H9)", () => {
  it("records an issue and marks evidence when the fix diff exceeds the output cap", async () => {
    const repo = makeRepo();
    const lines = (/** @type {string} */ tag) =>
      Array.from(
        { length: 60_000 },
        (_, i) => `row ${i} ${tag} ${"v".repeat(24)}`,
      ).join("\n") + "\n";
    commitFiles(
      repo,
      { "data.txt": lines("old") },
      "feat: data",
      1_700_400_000,
    );
    commitFiles(
      repo,
      { "data.txt": lines("new") },
      "fix: correct data",
      1_700_400_600,
    );

    const config = parseConfig({});
    const db = memoryDb();
    await fullPipeline(db, repo, config);

    const issues = db
      .prepare(
        "SELECT kind FROM index_issues WHERE stage = 'analysis' AND kind = 'szz_output_truncated'",
      )
      .all();
    expect(issues.length).toBeGreaterThan(0);
    const evidence = db
      .prepare("SELECT evidence_json FROM szz_links")
      .all()
      .map((row) =>
        JSON.parse(
          /** @type {{ evidence_json: string }} */ (row).evidence_json,
        ),
      );
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((e) => e.truncatedInput === true)).toBe(true);
  }, 60_000);
});

describe("bisect robustness (M15)", () => {
  /** @returns {{ repo: string, oids: string[] }} */
  function counterRepo() {
    const repo = makeRepo();
    /** @type {string[]} */
    const oids = [];
    for (let i = 1; i <= 6; i += 1) {
      oids.push(
        commitFiles(repo, { counter: `${i}\n` }, `c${i}`, 1_700_500_000 + i),
      );
    }
    return { repo, oids };
  }

  it("finds the first bad commit even when the test prints more than 1 MiB", async () => {
    const { repo, oids } = counterRepo();
    const result = await runBisect({
      repoPath: repo,
      goodRev: oids[0],
      badRev: oids[5],
      // ~1.5 MB of output per step, then fail from c4 on.
      cmd: "head -c 1500000 /dev/zero | tr '\\0' x; echo; test $(cat counter) -lt 4",
      stepTimeoutMs: 20_000,
    });
    expect(result.introducedCommitOid).toBe(oids[3]);
    expect(result.steps).toBeGreaterThan(0);
  }, 60_000);

  it("kills the whole process group of a step that times out", async () => {
    const { repo, oids } = counterRepo();
    const markerDir = tempDir("strata-bisect-marker-");
    const marker = join(markerDir, "orphan-ran");
    await expect(
      runBisect({
        repoPath: repo,
        goodRev: oids[0],
        badRev: oids[5],
        // A background child that would outlive the shell if only `sh` were killed.
        cmd: `(sleep 1; touch '${marker}') & sleep 30`,
        stepTimeoutMs: 300,
      }),
    ).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(existsSync(marker)).toBe(false);
  }, 60_000);
});

describe("SZZ on merge-based history (H8)", () => {
  it("attributes lines introduced on a side branch to the merge in first-parent mode", async () => {
    const repo = makeRepo();
    const t = 1_700_700_000;
    commitFiles(
      repo,
      { "src/calc.js": "export function total(a, b) {\n  return a + b;\n}\n" },
      "feat: total",
      t,
    );
    execFileSync("git", ["checkout", "-q", "-b", "feature"], { cwd: repo });
    commitFiles(
      repo,
      { "src/calc.js": "export function total(a, b) {\n  return a - b;\n}\n" },
      "feat: tweak total",
      t + 600,
    );
    execFileSync("git", ["checkout", "-q", "main"], { cwd: repo });
    execFileSync(
      "git",
      ["merge", "-q", "--no-ff", "-m", "Merge feature", "feature"],
      {
        cwd: repo,
        env: {
          ...process.env,
          GIT_AUTHOR_DATE: `${t + 1200} +0000`,
          GIT_COMMITTER_DATE: `${t + 1200} +0000`,
        },
      },
    );
    const mergeOid = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
    commitFiles(
      repo,
      {
        "src/calc.js":
          "export function total(a, b) {\n  return a + b + 0;\n}\n",
      },
      "fix: total adds again",
      t + 1800,
    );

    const db = memoryDb();
    await fullPipeline(db, repo, parseConfig({}));
    const links = /** @type {Array<{ suspect_commit_oid: string }>} */ (
      db.prepare("SELECT suspect_commit_oid FROM szz_links").all()
    );
    // Without --first-parent, blame names the side-branch commit, which is not
    // indexed in first-parent mode, and the link was silently dropped.
    expect(links.map((l) => l.suspect_commit_oid)).toEqual([mergeOid]);
  });

  it("records blamed lines it cannot link instead of dropping them silently", async () => {
    const repo = makeRepo();
    const t = 1_700_800_000;
    const base = commitFiles(
      repo,
      { "src/calc.js": "export function total(a, b) {\n  return a - b;\n}\n" },
      "feat: total",
      t,
    );
    commitFiles(repo, { "README.md": "docs\n" }, "docs: readme", t + 600);
    commitFiles(
      repo,
      { "src/calc.js": "export function total(a, b) {\n  return a + b;\n}\n" },
      "fix: total adds",
      t + 1200,
    );
    const db = memoryDb();
    // The commit that introduced the line is before `since`, so it is not indexed.
    await fullPipeline(db, repo, parseConfig({ history: { since: base } }));
    const issues = /** @type {Array<{ detail: string }>} */ (
      db
        .prepare(
          "SELECT detail FROM index_issues WHERE kind = 'szz_blame_lines_dropped'",
        )
        .all()
    );
    expect(issues).toHaveLength(1);
    expect(issues[0].detail).toMatch(/not_indexed=1/);
  });
});

describe("SZZ through filtered commits", () => {
  it("skips a format-only commit with --ignore-rev instead of re-blaming its parent at the same line", async () => {
    const repo = makeRepo();
    const t = 1_700_900_000;
    // c1 introduces the bug at line 3.
    commitFiles(
      repo,
      {
        "src/m.js":
          "export function a() {\n  return 1;\n}\nexport function f(x) {\n  return x - 1;\n}\n",
      },
      "feat: add f",
      t,
    );
    // c2 only reformats (adds header comments, splits the expression), so the
    // line moves past the end of c1's file: re-blaming c1 at that line fails.
    commitFiles(
      repo,
      {
        "src/m.js":
          "// header\n// header\n// header\n// header\n// header\n// header\nexport function a() {\n  return 1;\n}\nexport function f(x) {\n  return x\n    - 1;\n}\n",
      },
      "style: reformat",
      t + 600,
    );
    commitFiles(
      repo,
      {
        "src/m.js":
          "// header\n// header\n// header\n// header\n// header\n// header\nexport function a() {\n  return 1;\n}\nexport function f(x) {\n  return x\n    + 1;\n}\n",
      },
      "fix: f adds",
      t + 1200,
    );
    const c1 = execFileSync("git", ["rev-list", "--max-parents=0", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim();

    const db = memoryDb();
    await fullPipeline(db, repo, parseConfig({}));
    const links = /** @type {Array<{ suspect_commit_oid: string }>} */ (
      db.prepare("SELECT suspect_commit_oid FROM szz_links").all()
    );
    expect(links.map((l) => l.suspect_commit_oid)).toEqual([c1]);
    expect(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM index_issues WHERE kind = 'szz_git_error'",
        )
        .get(),
    ).toEqual({ n: 0 });
  });
});

describe("SZZ on history that starts at history.since", () => {
  it("links lines to indexed commits and records older lines as not indexed", async () => {
    const repo = makeRepo();
    const t = 1_702_400_000;
    const src = (/** @type {number} */ a, /** @type {number} */ b) =>
      `export function f(x) {\n  const a = x + ${a};\n  return a * ${b};\n}\n`;
    commitFiles(repo, { "f.js": src(1, 1) }, "feat: f", t);
    commitFiles(repo, { "f.js": src(9, 1) }, "feat: tweak a", t + 60);
    const since = commitFiles(
      repo,
      { "g.js": "export const g = 1;\n" },
      "feat: g",
      t + 120,
    );
    const late = commitFiles(
      repo,
      { "f.js": src(9, 7) },
      "feat: tweak b",
      t + 180,
    );
    const fix = commitFiles(
      repo,
      { "f.js": src(2, 2) },
      "fix: both values",
      t + 240,
    );
    const db = memoryDb();
    await fullPipeline(db, repo, parseConfig({ history: { since } }));

    const links = /** @type {Array<{ suspect: string }>} */ (
      db
        .prepare(
          "SELECT DISTINCT suspect_commit_oid AS suspect FROM szz_links WHERE fix_commit_oid = ?",
        )
        .all(fix)
    );
    // "tweak a" predates the indexed history: only "tweak b" can be linked.
    expect(links.map((l) => l.suspect)).toEqual([late]);
    const dropped = /** @type {Array<{ detail: string }>} */ (
      db
        .prepare(
          "SELECT detail FROM index_issues WHERE kind = 'szz_blame_lines_dropped'",
        )
        .all()
    );
    expect(dropped.map((d) => d.detail)).toEqual([
      expect.stringMatching(/not_indexed=1/),
    ]);
  });
});

describe("SZZ per-run budget", () => {
  it("reports unanalysed commits and resumes from the checkpoint", async () => {
    const repo = makeRepo();
    const t = 1_701_000_000;
    commitFiles(
      repo,
      { "a.js": "export function f(x) {\n  return x - 1;\n}\n" },
      "feat: f",
      t,
    );
    commitFiles(
      repo,
      { "a.js": "export function f(x) {\n  return x + 1;\n}\n" },
      "fix: f",
      t + 60,
    );
    commitFiles(
      repo,
      { "a.js": "export function f(x) {\n  return x + 2;\n}\n" },
      "fix: f again",
      t + 120,
    );
    commitFiles(repo, { "b.js": "export const b = 1;\n" }, "chore: b", t + 180);

    const db = memoryDb();
    const capped = parseConfig({ analysis: { szzMaxFixCommits: 1 } });
    await indexRepository(db, repo, capped);
    buildLineage(db, capped);
    const first = await runSzz(db, repo, capped);
    expect(first.fixCommitsScanned).toBe(1);
    expect(first.remainingCommits).toBeGreaterThan(0);

    // A different budget must not invalidate the work already done.
    const second = await runSzz(db, repo, parseConfig({}));
    expect(second.fixCommitsScanned).toBe(1);
    expect(second.remainingCommits).toBe(0);
  });
});

describe("SZZ per-run time budget", () => {
  it("stops after the first chunk once over budget and resumes to the same links", async () => {
    const repo = makeRepo();
    const t = 1_703_000_000;
    // More commits than one SZZ chunk (200), with fixes in both chunks.
    for (let i = 0; i < 230; i += 1) {
      const fix = i % 40 === 39;
      commitFiles(
        repo,
        {
          [`m${i % 5}.js`]: `export function f${i % 5}(x) {\n  return x + ${i};\n}\n`,
        },
        fix ? `fix: f${i % 5} off by ${i}` : `feat: tune f${i % 5} to ${i}`,
        t + i * 60,
      );
    }
    /** @param {import("better-sqlite3").Database} db */
    const links = (db) =>
      db
        .prepare(
          "SELECT fix_commit_oid, suspect_commit_oid, path, blamed_lines FROM szz_links ORDER BY 1, 2, 3",
        )
        .all();

    const whole = memoryDb();
    const config = parseConfig({});
    await indexRepository(whole, repo, config);
    buildLineage(whole, config);
    const once = await runSzz(whole, repo, config);
    expect(once).toMatchObject({ remainingCommits: 0, stoppedBy: null });

    const db = memoryDb();
    const tight = parseConfig({ analysis: { szzTimeBudgetMs: 1 } });
    await indexRepository(db, repo, tight);
    buildLineage(db, tight);
    const first = await runSzz(db, repo, tight);
    expect(first.stoppedBy).toBe("timeBudget");
    expect(first.remainingCommits).toBe(30);
    const second = await runSzz(db, repo, tight);
    expect(second).toMatchObject({ remainingCommits: 0, stoppedBy: null });
    expect(first.fixCommitsScanned + second.fixCommitsScanned).toBe(
      once.fixCommitsScanned,
    );
    expect(links(db)).toEqual(links(whole));
    expect(links(db).length).toBeGreaterThan(0);
  }, 60_000);
});

describe("suspect ranking over time", () => {
  /** @param {number[]} k */
  const body = (k) =>
    `export function f(x) {\n  const a = x + ${k[0]};\n  const b = a * ${k[1]};\n  const c = b - ${k[2]};\n  const d = c / ${k[3]};\n  return d;\n}\n`;

  it("ranks the newest change first, with commits traced by a fix next and fading as the symbol changes", async () => {
    const repo = makeRepo();
    const t = 1_702_000_000;
    commitFiles(repo, { "f.js": body([1, 2, 3, 4]) }, "feat: f", t);
    const buggy = commitFiles(
      repo,
      { "f.js": body([9, 2, 3, 4]) },
      "feat: tweak a",
      t + 60,
    );
    commitFiles(
      repo,
      { "f.js": body([8, 2, 3, 4]) },
      "fix: correct a",
      t + 120,
    );

    const db = memoryDb();
    const config = parseConfig({});
    await fullPipeline(db, repo, config);
    /** @param {number} line */
    const top = (line) => {
      const sym = resolveSymbolAtLocation(db, { path: "f.js", line }).symbol;
      expect(sym).not.toBeNull();
      return getSuspectsForSymbol(db, /** @type {any} */ (sym).symbolId)
        .suspects;
    };

    // Right after the fix, a regression seen now most likely comes from the fix
    // itself; the commit SZZ traced the fixed bug to follows, with that evidence.
    const afterFix = top(1);
    expect(afterFix[0].commitOid).not.toBe(buggy);
    expect(afterFix[1].commitOid).toBe(buggy);
    expect(afterFix[1].evidence.map((e) => e.kind)).toContain("szz_link");

    // The function keeps changing; then it breaks again. The fixed bug is history now.
    commitFiles(repo, { "f.js": body([8, 5, 3, 4]) }, "feat: tweak b", t + 180);
    commitFiles(repo, { "f.js": body([8, 5, 6, 4]) }, "feat: tweak c", t + 240);
    const latest = commitFiles(
      repo,
      { "f.js": body([8, 5, 6, 7]) },
      "feat: tweak d",
      t + 300,
    );
    await fullPipeline(db, repo, config);

    const suspects = top(1);
    expect(suspects[0].commitOid).toBe(latest);
    expect(suspects[0].evidence.map((e) => e.kind)).toContain("recent_change");
    const old = suspects.find((s) => s.commitOid === buggy);
    expect(old?.evidence.find((e) => e.kind === "szz_link")?.detail).toMatch(
      /3 change\(s\) to this symbol since the fix/,
    );
  });

  it("weighs a rewrite as a behavior change, but not a rename of locals", async () => {
    const repo = makeRepo();
    const t = 1_702_100_000;
    /** @param {string} v @param {number} cases */
    const src = (v, cases) =>
      `export function f(${v}) {\n  const a = ${v} + 1;\n  const b = a * 2;\n` +
      Array.from(
        { length: cases },
        (_, i) => `  if (${v} === ${i}) return lookup(${i}, b);\n`,
      ).join("") +
      "  return b;\n}\n";
    commitFiles(repo, { "f.js": src("x", 0) }, "feat: f", t);
    const rewrite = commitFiles(
      repo,
      { "f.js": src("x", 12) },
      "refactor: table lookups",
      t + 60,
    );
    const rename = commitFiles(
      repo,
      { "f.js": src("y", 12) },
      "refactor: rename x",
      t + 120,
    );
    const db = memoryDb();
    const config = parseConfig({});
    await fullPipeline(db, repo, config);
    expect(
      db
        .prepare("SELECT change_class FROM symbol_versions ORDER BY commit_seq")
        .all()
        .map((/** @type {any} */ r) => r.change_class),
    ).toEqual(["add", "refactor", "refactor"]);

    const sym = resolveSymbolAtLocation(db, { path: "f.js", line: 1 }).symbol;
    const suspects = getSuspectsForSymbol(
      db,
      /** @type {any} */ (sym).symbolId,
    ).suspects;
    // The rewrite changed the normalized AST: it is the newest change that can
    // introduce a regression, weighed like a behavior change.
    expect(suspects[0].commitOid).toBe(rewrite);
    expect(suspects[0].evidence).toContainEqual(
      expect.objectContaining({ kind: "refactor_change", weight: 0.3 }),
    );
    expect(suspects[0].evidence.map((e) => e.kind)).toContain("recent_change");
    // The rename of locals kept it: a refactor weight and no recency.
    const renamed = suspects.find((s) => s.commitOid === rename);
    expect(renamed?.evidence).toContainEqual(
      expect.objectContaining({ kind: "refactor_change", weight: 0.05 }),
    );
    expect(renamed?.evidence.map((e) => e.kind)).not.toContain("recent_change");
  });

  it("halves recency for a commit over the co-change file limit", async () => {
    const repo = makeRepo();
    const t = 1_702_200_000;
    const body = (/** @type {number} */ k) =>
      `export function f(x) {\n  return x + ${k};\n}\n`;
    commitFiles(repo, { "f.js": body(1) }, "feat: f", t);
    const focused = commitFiles(
      repo,
      { "f.js": body(2) },
      "feat: start at 2",
      t + 60,
    );
    /** @type {Record<string, string>} */
    const codemod = { "f.js": body(3) };
    for (let i = 0; i < 31; i++)
      codemod[`other/${i}.js`] = `export const v = ${i};\n`;
    const large = commitFiles(repo, codemod, "chore: codemod", t + 120);
    const db = memoryDb();
    const config = parseConfig({});
    await fullPipeline(db, repo, config);

    const sym = resolveSymbolAtLocation(db, { path: "f.js", line: 1 }).symbol;
    const suspects = getSuspectsForSymbol(
      db,
      /** @type {any} */ (sym).symbolId,
    ).suspects;
    const recency = (/** @type {string} */ oid) =>
      suspects
        .find((s) => s.commitOid === oid)
        ?.evidence.find((e) => e.kind === "recent_change");
    expect(recency(large)?.weight).toBe(0.75);
    expect(recency(large)?.detail).toMatch(
      /halved: the commit changed 32 files, over the limit of 30/,
    );
    // The focused change, one change older, now leads the 32-file codemod.
    expect(suspects[0].commitOid).toBe(focused);
    expect(suspects[1].commitOid).toBe(large);
  });
});

describe("same-file suspects", () => {
  it("lists recent commits to the symbol's file after the symbol's own changes", async () => {
    const repo = makeRepo();
    const t = 1_702_300_000;
    const src = (/** @type {number} */ f, /** @type {number} */ g) =>
      `export function f(x) {\n  return x + ${f};\n}\n\nexport function g(x) {\n  return x * ${g};\n}\n`;
    const born = commitFiles(repo, { "m.js": src(1, 1) }, "feat: m", t);
    const changeF = commitFiles(
      repo,
      { "m.js": src(2, 1) },
      "feat: f2",
      t + 60,
    );
    const olderG = commitFiles(
      repo,
      { "m.js": src(2, 2) },
      "feat: g2",
      t + 120,
    );
    const newerG = commitFiles(
      repo,
      { "m.js": src(2, 3) },
      "feat: g3",
      t + 180,
    );
    commitFiles(
      repo,
      { "other.js": "export const o = 1;\n" },
      "feat: o",
      t + 240,
    );
    const db = memoryDb();
    await fullPipeline(db, repo, parseConfig({}));

    const sym = resolveSymbolAtLocation(db, { path: "m.js", line: 1 }).symbol;
    const id = /** @type {any} */ (sym).symbolId;
    const suspects = getSuspectsForSymbol(db, id).suspects;
    expect(suspects.map((s) => s.commitOid)).toEqual([
      changeF,
      born,
      newerG,
      olderG,
    ]);
    expect(suspects.map((s) => s.rank)).toEqual([1, 2, 3, 4]);
    const [, , newest, older] = suspects;
    expect(newest.changeClass).toBeNull();
    expect(newest.evidence).toEqual([
      {
        kind: "same_file_change",
        weight: 0.3,
        detail: "Changed m.js but not this symbol; the most recent such commit",
      },
    ]);
    expect(newest.score).toBe(0.3);
    expect(older.evidence[0].detail).toBe(
      "Changed m.js but not this symbol; 1 later such commit(s)",
    );
    expect(older.score).toBeLessThan(newest.score);

    // --since applies to them too, and ranks restart at 1.
    const since = getSuspectsForSymbol(db, id, { sinceOid: olderG }).suspects;
    expect(since.map((s) => [s.commitOid, s.rank])).toEqual([
      [newerG, 1],
      [olderG, 2],
    ]);
    expect(getSuspectsForSymbol(db, id, { limit: 3 }).suspects).toHaveLength(3);
  });
});

describe("co-change evidence for suspects", () => {
  it("counts the co-change partners changed in the same commit, incrementally as in a full pass", async () => {
    const repo = makeRepo();
    const t = 1_703_000_000;
    /** @param {number} a @param {number} b @param {number} c */
    const source = (a, b, c) =>
      [
        `export function alpha(x) {\n  return x + ${a};\n}`,
        `export function beta(x) {\n  return x * ${b};\n}`,
        `export function gamma(x) {\n  return x - ${c};\n}`,
      ].join("\n\n");
    commitFiles(repo, { "m.js": source(1, 1, 1) }, "feat: m", t);
    /** @type {string[]} */
    const together = [];
    for (let i = 2; i <= 5; i++) {
      together.push(
        commitFiles(
          repo,
          { "m.js": source(i, i, 1) },
          `feat: step ${i}`,
          t + i * 60,
        ),
      );
    }
    const db = memoryDb();
    const config = parseConfig({});
    await fullPipeline(db, repo, config);
    const alone = commitFiles(
      repo,
      { "m.js": source(9, 5, 1) },
      "feat: alpha alone",
      t + 600,
    );
    const both = commitFiles(
      repo,
      { "m.js": source(10, 10, 1) },
      "feat: alpha and beta",
      t + 660,
    );
    await fullPipeline(db, repo, config);

    const alphaId = /** @type {{ symbol_id: number }} */ (
      db
        .prepare(
          "SELECT symbol_id FROM symbol_versions WHERE qualified_name = 'alpha' LIMIT 1",
        )
        .get()
    ).symbol_id;
    const spike = (/** @type {string} */ oid) =>
      getSuspectsForSymbol(db, alphaId)
        .suspects.find((s) => s.commitOid === oid)
        ?.evidence.find((e) => e.kind === "cochange_spike")?.detail ?? null;
    // beta changed with alpha four times (min support 3); gamma never did.
    expect(spike(both)).toBe(
      "1 co-change partner symbol(s) also changed in this commit",
    );
    expect(spike(together[3])).toBe(
      "1 co-change partner symbol(s) also changed in this commit",
    );
    expect(spike(alone)).toBeNull();

    const incremental = db
      .prepare("SELECT * FROM suspects ORDER BY symbol_id, commit_oid")
      .all();
    const { computeSuspects } = await import("../src/suspects.js");
    computeSuspects(db, config, { rebuild: true });
    expect(
      db.prepare("SELECT * FROM suspects ORDER BY symbol_id, commit_oid").all(),
    ).toEqual(incremental);
  });
});
