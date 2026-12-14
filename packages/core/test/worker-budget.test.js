import { gunzipSync } from "node:zlib";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "../src/index.js";
import { isLfsPointer } from "../src/parse/index.js";
import {
  PARSE_WORKER_ESTIMATE_MB,
  createWorkerBudget,
} from "../src/parse/worker-budget.js";
import parseSource, { parseBlob } from "../src/parse/worker.js";

const MIB = 1_048_576;

/**
 * A budget whose RSS readings come from `state.rssMb` (starting at `startMb`), and
 * a helper that runs `n` tasks and returns the worker count after each resize.
 * @param {{ maxWorkers: number, budgetMb: number, startMb?: number }} options
 */
function fakeBudget({ startMb = 100, ...options }) {
  const state = { rssMb: startMb };
  const budget = createWorkerBudget({
    windowTasks: 10,
    ...options,
    readRssBytes: () => state.rssMb * MIB,
  });
  /** @param {number} n @param {(workers: number) => number} [rssFor] */
  const run = (n, rssFor) => {
    /** @type {number[]} */
    const resizes = [];
    for (let i = 0; i < n; i += 1) {
      if (rssFor) state.rssMb = rssFor(budget.workers());
      if (budget.afterTask()) resizes.push(budget.workers());
    }
    return resizes;
  };
  return { budget, state, run };
}

describe("parse worker memory budget", () => {
  it("starts with the workers the budget fits at the estimated cost", () => {
    // 90% of 1024 MB, less 120 MB in use, fits four workers at 200 MB.
    expect(PARSE_WORKER_ESTIMATE_MB).toBe(200);
    const fit = fakeBudget({ maxWorkers: 8, budgetMb: 1024, startMb: 120 });
    expect(fit.budget.workers()).toBe(4);
    const capped = fakeBudget({ maxWorkers: 2, budgetMb: 1024, startMb: 120 });
    expect(capped.budget.workers()).toBe(2);
    const over = fakeBudget({ maxWorkers: 8, budgetMb: 100, startMb: 120 });
    expect(over.budget.workers()).toBe(1);
  });

  it("grows at most doubling while workers fit", () => {
    // Starts at one (700 MB in use). Workers then cost 20 MB each, but growth
    // assumes the 200 MB estimate: room for 3, 3, 3, 3, 2, 2 more, capped by
    // doubling and by maxWorkers.
    const { budget, run } = fakeBudget({
      maxWorkers: 16,
      budgetMb: 1000,
      startMb: 700,
    });
    expect(budget.workers()).toBe(1);
    const resizes = run(300, (workers) => 100 + 20 * workers);
    expect(resizes).toEqual([2, 4, 7, 10, 13, 15, 16]);
    expect(budget.stats()).toMatchObject({
      initialWorkers: 1,
      workersReached: 16,
      finalWorkers: 16,
      overBudgetSamples: 0,
      workerCostMb: PARSE_WORKER_ESTIMATE_MB,
    });
  });

  it("raises the worker cost to what growth is observed to cost", () => {
    const { budget, run } = fakeBudget({
      maxWorkers: 8,
      budgetMb: 1000,
      startMb: 700,
    });
    // Each worker costs 250 MB: 350, then 600 MB (cost now measured at 250), and
    // 850 + 250 > 900.
    expect(run(100, (workers) => 100 + 250 * workers)).toEqual([2, 3]);
    expect(budget.stats().workerCostMb).toBe(250);
    expect(budget.workers()).toBe(3);
  });

  it("never exceeds maxWorkers", () => {
    const { budget, run } = fakeBudget({ maxWorkers: 2, budgetMb: 100_000 });
    expect(budget.workers()).toBe(2);
    expect(run(100, () => 100)).toEqual([]);
  });

  it("drops a worker when RSS goes over the budget, and stops growing", () => {
    const { budget, state, run } = fakeBudget({ maxWorkers: 8, budgetMb: 500 });
    expect(run(20, () => 150)).toEqual([2, 3]);
    state.rssMb = 520;
    expect(budget.afterTask()).toBe(true);
    expect(budget.workers()).toBe(2);
    // Back under budget with room to grow, it stays at two.
    expect(run(100, () => 150)).toEqual([]);
    expect(budget.stats()).toMatchObject({
      workersReached: 3,
      finalWorkers: 2,
      overBudgetSamples: 1,
    });
  });

  it("keeps its workers while RSS stays over the budget without rising", () => {
    const { budget, state, run } = fakeBudget({
      maxWorkers: 8,
      budgetMb: 1000,
    });
    expect(budget.workers()).toBe(4);
    state.rssMb = 1100;
    // Retained memory keeps RSS over budget after the drop; further drops would
    // not recover it, so the pool stays at three.
    expect(run(100)).toEqual([3]);
    expect(budget.stats()).toMatchObject({
      finalWorkers: 3,
      overBudgetSamples: 100,
      dropsHeld: 9,
    });
  });

  it("drops again, one per window, while RSS over the budget keeps rising", () => {
    const { budget, state, run } = fakeBudget({
      maxWorkers: 8,
      budgetMb: 1000,
    });
    state.rssMb = 1100;
    // Rising 10 MB per parse: 100 MB per window, over the 50 MB rise required.
    expect(run(25, () => (state.rssMb += 10))).toEqual([3, 2, 1]);
    // A rise under 5% of the budget (50 MB) since the last drop holds.
    const slow = fakeBudget({ maxWorkers: 8, budgetMb: 1000 });
    slow.state.rssMb = 1100;
    expect(slow.run(40, () => (slow.state.rssMb += 1))).toEqual([3]);
    expect(budget.stats().finalWorkers).toBe(1);
  });

  it("keeps one worker when the process alone is over the budget", () => {
    const { budget, run } = fakeBudget({ maxWorkers: 8, budgetMb: 50 });
    expect(run(100)).toEqual([]);
    expect(budget.workers()).toBe(1);
    expect(budget.stats().overBudgetSamples).toBe(100);
  });
});

describe("parse worker contract", () => {
  it("detects LFS pointers on the bytes, with or without a byte order mark", () => {
    const pointer =
      "version https://git-lfs.github.com/spec/v1\noid sha256:a\n";
    expect(isLfsPointer(Buffer.from(pointer))).toBe(true);
    expect(
      isLfsPointer(
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(pointer)]),
      ),
    ).toBe(true);
    expect(isLfsPointer(Buffer.from(` ${pointer}`))).toBe(false);
    expect(isLfsPointer(Buffer.from("version https://git-lfs"))).toBe(false);
  });

  it("parseBlob decodes bytes and returns parseSource's result compressed", async () => {
    const source =
      "\ufeffexport function é(a) { return 'ü' + a; }\nconst b = () => 1;\n";
    const bytes = Buffer.concat([Buffer.from(source), Buffer.from([0xff])]);
    const blob = await parseBlob({
      content: new Uint8Array(bytes).buffer,
      language: "tsx",
      timeoutMs: 5_000,
    });
    const direct = await parseSource({
      source: new TextDecoder("utf-8", { fatal: false }).decode(bytes),
      language: "tsx",
      timeoutMs: 5_000,
    });
    expect(blob.status).toBe(direct.status);
    expect(blob.partialReason).toBe(direct.partialReason);
    expect(JSON.parse(gunzipSync(blob.symbols).toString())).toEqual(
      direct.symbols,
    );
    expect(JSON.parse(gunzipSync(blob.imports).toString())).toEqual(
      direct.imports,
    );
  });
});

describe("symbol pass under a memory budget", () => {
  /** @type {Array<() => void>} */
  const cleanup = [];
  afterEach(() => {
    for (const fn of cleanup.splice(0)) fn();
  });

  /** @param {string[]} args @param {string} cwd */
  const git = (args, cwd) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
  };

  it("stores the same results whatever the budget allows", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-budget-"));
    cleanup.push(() => rmSync(repo, { recursive: true, force: true }));
    git(["init", "-q"], repo);
    git(["config", "user.name", "Budget Test"], repo);
    git(["config", "user.email", "budget@example.com"], repo);
    for (let commit = 0; commit < 3; commit += 1) {
      for (let file = 0; file < 40; file += 1) {
        writeFileSync(
          join(repo, `f${file}.ts`),
          `export function f${file}(a: number) { return a * ${commit}; }\n` +
            `export const g${file} = () => ${file};\n`,
        );
      }
      git(["add", "-A"], repo);
      git(["commit", "-q", "-m", `c${commit}`], repo);
    }

    /** @param {number} memoryBudgetMb */
    const index = async (memoryBudgetMb) => {
      const db = openDatabase(":memory:");
      cleanup.push(() => db.close());
      const result = await indexRepository(
        db,
        repo,
        parseConfig({
          limits: { memoryBudgetMb },
          pipeline: { workers: 4, workerRecycleAfter: 1_000 },
        }),
      );
      const rows = db
        .prepare(
          "SELECT blob_oid, status, symbols_json, imports_json FROM blob_symbols ORDER BY blob_oid",
        )
        .all();
      return { memory: result.symbolIndex.memory, rows };
    };

    // A 1 MB budget is always exceeded: one worker throughout.
    const tight = await index(1);
    const loose = await index(100_000);
    expect(tight.memory).toMatchObject({ workersReached: 1, finalWorkers: 1 });
    expect(tight.rows).toHaveLength(120);
    expect(tight.rows).toEqual(loose.rows);
  });
});
