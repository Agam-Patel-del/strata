// Property tests (spec §12) over the whole pipeline: for random histories, indexing
// twice gives identical databases, and an index built incrementally at random points
// and interrupted at random moments ends identical to an uninterrupted one.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "@strata/core";
import { buildLineageAsync } from "@strata/lineage";
import { analyzeRepository } from "../src/index.js";

/** @type {string[]} */
const cleanups = [];
afterEach(() => {
  while (cleanups.length > 0) {
    rmSync(/** @type {string} */ (cleanups.pop()), {
      recursive: true,
      force: true,
    });
  }
});

/**
 * Every table, every row, in a canonical order. Excludes only meta keys that record
 * where a run stopped rather than what was indexed.
 * @param {import("better-sqlite3").Database} db
 */
export function dumpDatabase(db) {
  /** @type {Record<string, unknown[]>} */
  const dump = {};
  const tables = /** @type {Array<{ name: string }>} */ (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
  );
  for (const { name } of tables) {
    const columns = /** @type {Array<{ name: string }>} */ (
      db.prepare(`PRAGMA table_info(${name})`).all()
    ).map((c) => c.name);
    dump[name] = db
      .prepare(`SELECT * FROM ${name} ORDER BY ${columns.join(", ")}`)
      .all();
  }
  return dump;
}

/** Function templates a file is built from; the number changes the body. */
const FUNCTIONS = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
/** @param {Array<[string, number]>} fns */
function source(fns) {
  return fns
    .map(
      ([name, n]) =>
        `export function ${name}(x) {\n  const y = x + ${n};\n  if (y > ${n * 2}) return y;\n  return ${name.length} - y;\n}\n`,
    )
    .join("\n");
}

const fileContent = fc
  .uniqueArray(
    fc.tuple(fc.constantFrom(...FUNCTIONS), fc.integer({ min: 0, max: 3 })),
    { minLength: 1, maxLength: 3, selector: (t) => t[0] },
  )
  .map(source);
const PATHS = ["src/a.js", "src/b.js", "lib/c.ts", "src/ü d.js"];
const operation = fc.oneof(
  fc.record({
    op: fc.constant("write"),
    path: fc.constantFrom(...PATHS),
    content: fileContent,
  }),
  fc.record({ op: fc.constant("delete"), path: fc.constantFrom(...PATHS) }),
  fc.record({
    op: fc.constant("rename"),
    path: fc.constantFrom(...PATHS),
    to: fc.constantFrom(...PATHS),
  }),
);
const history = fc.array(
  fc.record({
    ops: fc.array(operation, { minLength: 1, maxLength: 3 }),
    message: fc.constantFrom(
      "feat: change",
      "fix: bug in it",
      "refactor: tidy",
      "fix: #12",
    ),
    // Run the pipeline after this commit, possibly aborting it after a delay (ms).
    indexHere: fc.boolean(),
    abortAfterMs: fc.option(fc.integer({ min: 0, max: 400 }), { nil: null }),
  }),
  { minLength: 2, maxLength: 7 },
);

/**
 * @param {import("better-sqlite3").Database} db
 * @param {string} repo
 * @param {ReturnType<typeof parseConfig>} config
 * @param {AbortSignal} [signal]
 */
async function pipeline(db, repo, config, signal) {
  const run = await indexRepository(db, repo, config, { signal });
  if (signal?.aborted || run.interrupted) return;
  const lineage = await buildLineageAsync(db, config, { signal });
  if (lineage.interrupted) return;
  if (signal?.aborted) return;
  await analyzeRepository(db, repo, config, { signal });
}

describe("pipeline properties", () => {
  it("indexes deterministically, and incremental or interrupted runs end identical to a fresh one", async () => {
    const config = parseConfig({ cochange: { minSupport: 1 } });
    let interruptedRuns = 0;
    await fc.assert(
      fc.asyncProperty(history, async (commits) => {
        const repo = mkdtempSync(join(tmpdir(), "strata-prop-"));
        cleanups.push(repo);
        execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
        execFileSync("git", ["config", "user.name", "Prop"], { cwd: repo });
        execFileSync("git", ["config", "user.email", "prop@example.com"], {
          cwd: repo,
        });

        const incremental = openDatabase(":memory:");
        /** @type {Map<string, string>} */
        const files = new Map();
        let ts = 1_700_000_000;
        for (const c of commits) {
          for (const o of c.ops) {
            if (o.op === "write")
              files.set(o.path, /** @type {string} */ (o.content));
            else if (o.op === "delete") files.delete(o.path);
            else if (files.has(o.path) && o.to && o.to !== o.path) {
              files.set(o.to, /** @type {string} */ (files.get(o.path)));
              files.delete(o.path);
            }
          }
          rmSync(join(repo, "src"), { recursive: true, force: true });
          rmSync(join(repo, "lib"), { recursive: true, force: true });
          for (const [p, content] of files) {
            mkdirSync(dirname(join(repo, p)), { recursive: true });
            writeFileSync(join(repo, p), content);
          }
          ts += 60;
          execFileSync("git", ["add", "-A"], { cwd: repo });
          execFileSync(
            "git",
            ["commit", "-q", "--allow-empty", "-m", c.message],
            {
              cwd: repo,
              env: {
                ...process.env,
                GIT_AUTHOR_DATE: `${ts} +0000`,
                GIT_COMMITTER_DATE: `${ts} +0000`,
              },
            },
          );

          if (c.indexHere) {
            const controller = new AbortController();
            let finished = false;
            const timer =
              c.abortAfterMs === null
                ? null
                : setTimeout(() => {
                    if (!finished) interruptedRuns += 1;
                    controller.abort();
                  }, c.abortAfterMs);
            await pipeline(incremental, repo, config, controller.signal);
            finished = true;
            if (timer) clearTimeout(timer);
          }
        }
        // Finish whatever the last interrupted or skipped run left.
        await pipeline(incremental, repo, config);

        const fresh = openDatabase(":memory:");
        const again = openDatabase(":memory:");
        await pipeline(fresh, repo, config);
        await pipeline(again, repo, config);
        const expected = dumpDatabase(fresh);
        expect(dumpDatabase(again)).toEqual(expected);
        expect(dumpDatabase(incremental)).toEqual(expected);
        fresh.close();
        again.close();
        incremental.close();
      }),
      { numRuns: 25 },
    );
    // The aborts must actually land inside runs for this to test resumption.
    expect(interruptedRuns).toBeGreaterThan(0);
  }, 300_000);
});
