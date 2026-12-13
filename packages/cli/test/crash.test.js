// Crash/resume tests (spec §12): the real `strata index` process is killed at random
// moments with SIGKILL (no chance to clean up), or interrupted with SIGINT, and the
// index it resumes to must equal one built without interruption.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "@strata/core";
import { dumpDatabase } from "../../core/test/dump.js";

const bin = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "bin.js",
);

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

/** A repository with enough history that indexing takes a noticeable time. */
function buildRepo() {
  const repo = mkdtempSync(join(tmpdir(), "strata-crash-"));
  cleanups.push(repo);
  const git = (/** @type {string[]} */ args, /** @type {number} */ ts = 0) =>
    execFileSync("git", args, {
      cwd: repo,
      env: {
        ...process.env,
        GIT_AUTHOR_DATE: `${ts} +0000`,
        GIT_COMMITTER_DATE: `${ts} +0000`,
      },
    });
  git(["init", "-q", "-b", "main"]);
  git(["config", "user.name", "Crash"]);
  git(["config", "user.email", "crash@example.com"]);
  for (let i = 0; i < 40; i++) {
    for (let f = 0; f < 6; f++) {
      if ((i + f) % 3 !== 0) continue;
      const file = join(repo, "src", `m${f}`, `file${f}.js`);
      mkdirSync(dirname(file), { recursive: true });
      const fns = [];
      for (let k = 0; k < 8; k++) {
        fns.push(
          `export function f${f}_${k}(x) {\n  const v = x * ${k + 1} + ${(i * (k + 1)) % 7};\n  return v > ${i} ? v : -v;\n}\n`,
        );
      }
      writeFileSync(file, fns.join("\n"));
    }
    git(["add", "-A"]);
    git(
      [
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        i % 4 === 0 ? `fix: issue #${i}` : `feat: step ${i}`,
      ],
      1_700_000_000 + i * 60,
    );
  }
  return repo;
}

/**
 * @param {string} repo
 * @param {string} db
 */
function indexToCompletion(repo, db) {
  const run = spawnSync(process.execPath, [bin, "index", repo, "--db", db], {
    encoding: "utf8",
  });
  expect(run.status, run.stderr).toBe(0);
  return run;
}

/**
 * Start `strata index`, send `signal` `delayMs` after indexing has started (no
 * signal when `delayMs` is null), and wait for the exit. `indexingMs` is the time
 * from the start of indexing to the exit.
 * @param {string} repo @param {string} db @param {number|null} delayMs @param {NodeJS.Signals} signal
 * @returns {Promise<{ code: number|null, signal: NodeJS.Signals|null, stdout: string, stderr: string, signalled: boolean, indexingMs: number }>}
 */
function runAndSignal(repo, db, delayMs, signal) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, "index", repo, "--db", db]);
    let stdout = "";
    let stderr = "";
    let signalled = false;
    /** @type {NodeJS.Timeout|null} */
    let timer = null;
    let indexingStartedAt = 0;
    child.stdout.on("data", (d) => (stdout += d));
    // Count the delay from when indexing has started, not from process launch, so
    // it lands inside the run however slow startup is.
    child.stderr.on("data", (d) => {
      stderr += d;
      if (indexingStartedAt === 0 && stderr.includes("Indexing ")) {
        indexingStartedAt = performance.now();
        if (delayMs !== null) {
          timer = setTimeout(() => {
            signalled = child.kill(signal);
          }, delayMs);
        }
      }
    });
    child.on("exit", (code, sig) => {
      if (timer) clearTimeout(timer);
      resolve({
        code,
        signal: sig,
        stdout,
        stderr,
        signalled,
        indexingMs: indexingStartedAt
          ? performance.now() - indexingStartedAt
          : 0,
      });
    });
  });
}

/** @param {string} path */
function dump(path) {
  const db = openDatabase(path);
  try {
    return dumpDatabase(db);
  } finally {
    db.close();
  }
}

/** Small seeded PRNG, so a failing schedule can be reproduced from the seed. */
function prng(/** @type {number} */ seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

describe("crash and interrupt recovery", () => {
  it("resumes after SIGKILL at random moments to the same index as an uninterrupted run", async () => {
    const repo = buildRepo();
    const work = mkdtempSync(join(tmpdir(), "strata-crash-db-"));
    cleanups.push(work);

    // Time the reference run from the start of indexing, as the kill delays are,
    // so process startup (slow under load) does not push every kill past the end.
    const reference = await runAndSignal(
      repo,
      join(work, "reference.db"),
      null,
      "SIGKILL",
    );
    expect(reference.code, reference.stderr).toBe(0);
    const fullMs = reference.indexingMs;
    const expected = dump(join(work, "reference.db"));

    const seed = Number(process.env.STRATA_CRASH_SEED ?? Date.now() % 100_000);
    const random = prng(seed);
    const db = join(work, "crashed.db");
    let kills = 0;
    let budgetMs = fullMs;
    // Kill repeatedly at random points of the (remaining) run, then let it finish.
    for (let attempt = 0; attempt < 8; attempt++) {
      const result = await runAndSignal(
        repo,
        db,
        // The first kill lands in the first half of a run; later ones anywhere.
        random() * (kills === 0 ? budgetMs / 2 : budgetMs),
        "SIGKILL",
      );
      if (result.signal === "SIGKILL") {
        kills += 1;
        continue;
      }
      expect(result.code, `seed ${seed}: ${result.stderr}`).toBe(0);
      if (kills > 0) break; // killed at least once, then resumed to the end
      // This run was faster than the delay (timing varies under load). Start over
      // from an empty index, with delays bounded by the time just measured.
      budgetMs = Math.min(budgetMs, result.indexingMs);
      for (const suffix of ["", "-wal", "-shm"])
        rmSync(db + suffix, { force: true });
    }
    indexToCompletion(repo, db);

    expect(kills, `seed ${seed}: no kill landed during a run`).toBeGreaterThan(
      0,
    );
    expect(dump(db), `seed ${seed}`).toEqual(expected);
  }, 300_000);

  it("drains and exits 0 on SIGINT, then resumes to the same index", async () => {
    const repo = buildRepo();
    const work = mkdtempSync(join(tmpdir(), "strata-sigint-db-"));
    cleanups.push(work);
    indexToCompletion(repo, join(work, "reference.db"));

    const db = join(work, "interrupted.db");
    // Interrupt as soon as indexing has started.
    const result = await new Promise((resolve) => {
      const child = spawn(process.execPath, [bin, "index", repo, "--db", db]);
      let stdout = "";
      let stderr = "";
      let sent = false;
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => {
        stderr += d;
        if (!sent && stderr.includes("Indexing ")) {
          sent = true;
          child.kill("SIGINT");
        }
      });
      child.on("exit", (code, signal) =>
        resolve({ code, signal, stdout, stderr }),
      );
    });
    const r =
      /** @type {{ code: number|null, signal: string|null, stdout: string, stderr: string }} */ (
        result
      );
    expect(r.signal).toBeNull();
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain("Interrupted; progress is checkpointed");

    indexToCompletion(repo, db);
    expect(dump(db)).toEqual(dump(join(work, "reference.db")));
  }, 120_000);
});
