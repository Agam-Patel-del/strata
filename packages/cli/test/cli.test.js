import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createCli, EXIT_CODES, exposureWarning } from "../src/index.js";

const BIN = fileURLToPath(new URL("../src/bin.js", import.meta.url));

/**
 * Run bin.js in a child process, as a user would.
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
function runBin(args, env = {}) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      STRATA_DEBUG: "",
      STRATA_HOME: makeTempDir("strata-bin-home-"),
      ...env,
    },
    timeout: 30_000,
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

/** @type {string[]} */
const tempDirs = [];

/** @param {string} prefix */
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * @param {string} repoDir
 * @param {Record<string, string>} files
 * @param {string} message
 * @param {number} ts
 * @returns {string}
 */
function commitFiles(repoDir, files, message, ts) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repoDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  execFileSync("git", ["add", "-A"], { cwd: repoDir });
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: `${ts} +0000`,
    GIT_COMMITTER_DATE: `${ts} +0000`,
  };
  execFileSync("git", ["commit", "-m", message], { cwd: repoDir, env });
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoDir,
    encoding: "utf8",
  }).trim();
}

/**
 * Run the CLI in-process with captured stdout/stderr and exitCode.
 * @param {string[]} argv
 */
async function runCli(argv) {
  const outStream = new PassThrough();
  const errStream = new PassThrough();
  let stdout = "";
  let stderr = "";
  outStream.on("data", (c) => {
    stdout += c.toString("utf8");
  });
  errStream.on("data", (c) => {
    stderr += c.toString("utf8");
  });

  let exitCode = 0;
  const program = createCli({
    stdout: outStream,
    stderr: errStream,
    setExitCode: (code) => {
      exitCode = code;
    },
  });
  program.exitOverride();

  await program.parseAsync(["node", "strata", ...argv]);
  return { exitCode, stdout, stderr };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Strata CLI", () => {
  it("runs index, status, history, cochange, suspects, and bisect with --json and cleans up bisect worktree", async () => {
    const repoDir = makeTempDir("strata-cli-repo-");
    const dbDir = makeTempDir("strata-cli-db-");
    const dbPath = join(dbDir, "strata.db");

    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "CLI Test"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "cli@example.com"], {
      cwd: repoDir,
    });

    const t0 = 1_730_000_000;
    const goodOid = commitFiles(
      repoDir,
      {
        "src/calc.js": "export function ok() {\n  return true;\n}\n",
        "src/aux.js": "export function aux() {\n  return 1;\n}\n",
      },
      "feat: initial good state",
      t0,
    );
    const badIntroOid = commitFiles(
      repoDir,
      {
        "src/calc.js": "export function ok() {\n  return false;\n}\n",
        "src/aux.js": "export function aux() {\n  return 2;\n}\n",
      },
      "feat: break ok()",
      t0 + 3600,
    );
    const headOid = commitFiles(
      repoDir,
      {
        "src/calc.js": "export function ok() {\n  return false;\n}\n",
        "src/aux.js": "export function aux() {\n  return 3;\n}\n",
      },
      "chore: bump aux",
      t0 + 7200,
    );

    // 1. index
    const idxRes = await runCli(["index", repoDir, "--db", dbPath, "--json"]);
    expect(idxRes.exitCode).toBe(EXIT_CODES.OK);
    const idxJson = JSON.parse(idxRes.stdout);
    expect(idxJson.history.commitCount).toBe(3);

    // 2. status
    const statusRes = await runCli([
      "status",
      repoDir,
      "--db",
      dbPath,
      "--json",
    ]);
    expect(statusRes.exitCode).toBe(EXIT_CODES.OK);
    const statusJson = JSON.parse(statusRes.stdout);
    expect(statusJson.headOid).toBe(headOid);

    // 3. history
    const histRes = await runCli([
      "history",
      repoDir,
      "src/calc.js:1",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(histRes.exitCode).toBe(EXIT_CODES.OK);
    const histJson = JSON.parse(histRes.stdout);
    expect(histJson.symbol.qualifiedName).toBe("ok");

    // 4. cochange
    const coRes = await runCli([
      "cochange",
      repoDir,
      "src/calc.js:1",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(coRes.exitCode).toBe(EXIT_CODES.OK);
    expect(JSON.parse(coRes.stdout).symbol.qualifiedName).toBe("ok");

    // 5. suspects
    const susRes = await runCli([
      "suspects",
      repoDir,
      "src/calc.js:1",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(susRes.exitCode).toBe(EXIT_CODES.OK);
    const susJson = JSON.parse(susRes.stdout);
    expect(susJson.label).toBe("suspect");

    // 6. bisect in temporary worktree
    const bisectRes = await runCli([
      "bisect",
      repoDir,
      "--good",
      goodOid,
      "--bad",
      headOid,
      "--cmd",
      "node --input-type=module -e \"import('./src/calc.js').then(m => process.exit(m.ok() ? 0 : 1))\"",
      "--json",
    ]);
    expect(bisectRes.exitCode).toBe(EXIT_CODES.OK);
    const bisectJson = JSON.parse(bisectRes.stdout);
    expect(bisectJson.introducedCommitOid).toBe(badIntroOid);

    // Verify temporary worktree was cleaned up
    const worktrees = execFileSync("git", ["worktree", "list"], {
      cwd: repoDir,
      encoding: "utf8",
    });
    expect(worktrees).not.toContain("strata-bisect-");

    // 7. Invalid arguments and not-found exit codes
    const badTarget = await runCli([
      "history",
      repoDir,
      "badtarget",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(badTarget.exitCode).toBe(EXIT_CODES.INVALID_ARGS);

    const missingSym = await runCli([
      "history",
      repoDir,
      "src/nonexistent.js:1",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(missingSym.exitCode).toBe(EXIT_CODES.NOT_FOUND);
  });

  it("resolves suspects --since as a revision, and fails on one it cannot use", async () => {
    const previousHome = process.env.STRATA_HOME;
    process.env.STRATA_HOME = makeTempDir("strata-cli-since-home-");
    try {
      const repoDir = makeTempDir("strata-cli-since-");
      const dbPath = join(makeTempDir("strata-cli-since-db-"), "strata.db");
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "T"], { cwd: repoDir });
      execFileSync("git", ["config", "user.email", "t@example.com"], {
        cwd: repoDir,
      });
      const t0 = 1_730_000_000;
      /** @type {string[]} */
      const oids = [];
      for (let i = 1; i <= 4; i += 1) {
        oids.push(
          commitFiles(
            repoDir,
            {
              "src/calc.js": `export function f(a) {\n  return a + ${i};\n}\n`,
            },
            `change f ${i}`,
            t0 + i * 3600,
          ),
        );
      }
      expect(
        (await runCli(["index", repoDir, "--db", dbPath, "--json"])).exitCode,
      ).toBe(EXIT_CODES.OK);

      /** @param {string[]} extra */
      const suspects = async (extra) => {
        const r = await runCli([
          "suspects",
          repoDir,
          "src/calc.js:1",
          "--db",
          dbPath,
          "--json",
          ...extra,
        ]);
        const body = JSON.parse(r.stdout);
        return {
          exitCode: r.exitCode,
          body,
          oids: /** @type {string[]} */ (
            (body.suspects ?? []).map(
              (/** @type {{ commitOid: string }} */ s) => s.commitOid,
            )
          ),
        };
      };

      const all = await suspects([]);
      expect(all.exitCode).toBe(EXIT_CODES.OK);
      expect(all.oids).toContain(oids[0]);

      // HEAD~1 is the third commit: only suspects at or after it remain.
      const byRef = await suspects(["--since", "HEAD~1"]);
      expect(byRef.exitCode).toBe(EXIT_CODES.OK);
      expect(byRef.oids.length).toBeGreaterThan(0);
      expect(byRef.oids.every((o) => o === oids[2] || o === oids[3])).toBe(
        true,
      );
      const byShort = await suspects(["--since", oids[2].slice(0, 7)]);
      expect(byShort.oids).toEqual(byRef.oids);

      const unknown = await suspects(["--since", "no-such-rev"]);
      expect(unknown.exitCode).toBe(EXIT_CODES.INVALID_ARGS);
      expect(unknown.body.error).toMatch(/does not name a commit/);

      // A commit git knows but the index does not (made after indexing).
      const later = commitFiles(
        repoDir,
        { "src/other.js": "export const x = 1;\n" },
        "later",
        t0 + 10 * 3600,
      );
      const notIndexed = await suspects(["--since", later]);
      expect(notIndexed.exitCode).toBe(EXIT_CODES.NOT_FOUND);
      expect(notIndexed.body.error).toMatch(/not in the index/);
    } finally {
      if (previousHome === undefined) delete process.env.STRATA_HOME;
      else process.env.STRATA_HOME = previousHome;
    }
  });
});

describe("CLI paths, history order and status (Phase E)", () => {
  it("normalizes target paths to the index form", async () => {
    const { normalizeRepoPath } = await import("../src/index.js");
    const repo = "/work/repo";
    expect(normalizeRepoPath(repo, "./src/a.ts")).toBe("src/a.ts");
    expect(normalizeRepoPath(repo, "src\\a.ts")).toBe("src/a.ts");
    expect(normalizeRepoPath(repo, "src/x/../a.ts")).toBe("src/a.ts");
    expect(normalizeRepoPath(repo, "/work/repo/src/a.ts")).toBe("src/a.ts");
    expect(() => normalizeRepoPath(repo, "/elsewhere/a.ts")).toThrow(
      /not a file inside the repository/,
    );
    expect(() => normalizeRepoPath(repo, "../a.ts")).toThrow();
  });

  it("lists history newest first, pages it, reports stages, staleness and issues", async () => {
    const repoDir = makeTempDir("strata-cli-e-");
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "t@example.com"], {
      cwd: repoDir,
    });
    execFileSync("git", ["config", "user.name", "T"], { cwd: repoDir });
    const oids = [];
    for (let i = 1; i <= 4; i++) {
      oids.push(
        commitFiles(
          repoDir,
          {
            "src/calc.js": `export function add(a, b) {\n  return a + b + ${i};\n}\n`,
            "src/bad.js": "export function broken( {\n",
          },
          `change ${i}`,
          1_700_000_000 + i * 1000,
        ),
      );
    }
    const dbPath = join(makeTempDir("strata-cli-e-db-"), "s.db");

    const idx = await runCli(["index", repoDir, "--db", dbPath, "--json"]);
    expect(idx.exitCode).toBe(EXIT_CODES.OK);
    const idxJson = JSON.parse(idx.stdout);
    expect(idxJson.issues.recordedThisRun).toBeGreaterThan(0);
    expect(
      idxJson.issues.byKind.map((/** @type {any} */ i) => i.kind),
    ).toContain("parse_partial");
    const human = await runCli(["index", repoDir, "--db", dbPath]);
    expect(human.stdout).toContain("Issues   : none recorded this run");

    // ./ and absolute paths resolve; newest version first by default.
    for (const target of ["./src/calc.js:2", `${repoDir}/src/calc.js:2`]) {
      const res = await runCli([
        "history",
        repoDir,
        target,
        "--db",
        dbPath,
        "--limit",
        "3",
        "--json",
      ]);
      expect(res.exitCode).toBe(EXIT_CODES.OK);
      const json = JSON.parse(res.stdout);
      expect(
        json.history.versions.map((/** @type {any} */ v) => v.commit_oid),
      ).toEqual([oids[3], oids[2], oids[1]]);
      expect(json.history.nextCursor).toBeTruthy();
    }
    const first = JSON.parse(
      (
        await runCli([
          "history",
          repoDir,
          "src/calc.js:2",
          "--db",
          dbPath,
          "--limit",
          "3",
          "--json",
        ])
      ).stdout,
    );
    const rest = await runCli([
      "history",
      repoDir,
      "src/calc.js:2",
      "--db",
      dbPath,
      "--cursor",
      first.history.nextCursor,
      "--json",
    ]);
    expect(
      JSON.parse(rest.stdout).history.versions.map(
        (/** @type {any} */ v) => v.commit_oid,
      ),
    ).toEqual([oids[0]]);
    const oldest = await runCli([
      "history",
      repoDir,
      "src/calc.js:2",
      "--db",
      dbPath,
      "--oldest-first",
      "--limit",
      "1",
      "--json",
    ]);
    expect(JSON.parse(oldest.stdout).history.versions[0].commit_oid).toBe(
      oids[0],
    );
    const badCursor = await runCli([
      "history",
      repoDir,
      "src/calc.js:2",
      "--db",
      dbPath,
      "--cursor",
      "nope",
      "--json",
    ]);
    expect(badCursor.exitCode).toBe(EXIT_CODES.INVALID_ARGS);
    const outside = await runCli([
      "history",
      repoDir,
      "/elsewhere/calc.js:2",
      "--db",
      dbPath,
      "--json",
    ]);
    expect(outside.exitCode).toBe(EXIT_CODES.INVALID_ARGS);

    // Status: caught up, then one commit behind the repository.
    let status = JSON.parse(
      (await runCli(["status", repoDir, "--db", dbPath, "--json"])).stdout,
    );
    expect(status.commitsBehindRepo).toBe(0);
    expect(Object.values(status.stagesBehind).every((n) => n === 0)).toBe(true);
    commitFiles(
      repoDir,
      { "src/new.js": "export const x = 1;\n" },
      "new",
      1_700_010_000,
    );
    status = JSON.parse(
      (await runCli(["status", repoDir, "--db", dbPath, "--json"])).stdout,
    );
    expect(status.commitsBehindRepo).toBe(1);
    const statusText = (await runCli(["status", repoDir, "--db", dbPath]))
      .stdout;
    expect(statusText).toContain("1 new commit(s)");
    expect(statusText).toContain("Stages       : all caught up");
    expect(statusText).toMatch(/symbol-index\/parse_partial/);
  });

  it("records indexed repositories, lists and forgets them, and serve needs one", async () => {
    const previous = process.env.STRATA_HOME;
    process.env.STRATA_HOME = makeTempDir("strata-cli-home-");
    try {
      const empty = await runCli(["serve", "--port", "0", "--json"]);
      expect(empty.exitCode).toBe(EXIT_CODES.NOT_FOUND);
      expect(empty.stdout + empty.stderr).toMatch(/No indexed repositories/);

      const repoDir = makeTempDir("strata-cli-reg-");
      execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
      execFileSync("git", ["config", "user.name", "CLI Test"], {
        cwd: repoDir,
      });
      execFileSync("git", ["config", "user.email", "cli@example.com"], {
        cwd: repoDir,
      });
      commitFiles(
        repoDir,
        { "a.js": "export function a() {\n  return 1;\n}\n" },
        "init",
        1_730_000_000,
      );
      const dbPath = join(makeTempDir("strata-cli-reg-db-"), "index.db");
      const idx = await runCli(["index", repoDir, "--db", dbPath, "--json"]);
      expect(idx.exitCode).toBe(EXIT_CODES.OK);

      const listed = JSON.parse((await runCli(["repos", "--json"])).stdout);
      expect(
        listed.repos.map((/** @type {any} */ r) => [
          r.path,
          r.dbPath,
          r.indexExists,
        ]),
      ).toEqual([[repoDir, dbPath, true]]);

      const removed = await runCli(["repos", "remove", repoDir, "--json"]);
      expect(removed.exitCode).toBe(EXIT_CODES.OK);
      expect(
        JSON.parse((await runCli(["repos", "--json"])).stdout).repos,
      ).toEqual([]);
      const again = await runCli(["repos", "remove", repoDir, "--json"]);
      expect(again.exitCode).toBe(EXIT_CODES.NOT_FOUND);
    } finally {
      if (previous === undefined) delete process.env.STRATA_HOME;
      else process.env.STRATA_HOME = previous;
    }
  });
});

describe("bin.js", () => {
  it("reports an unreadable index in one line, as text or JSON", () => {
    const repoDir = makeTempDir("strata-bin-corrupt-");
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    mkdirSync(join(repoDir, ".strata"));
    writeFileSync(join(repoDir, ".strata", "index.db"), "not a database\n");

    for (const command of ["index", "status"]) {
      const text = runBin([command, repoDir]);
      expect(text.status).toBe(EXIT_CODES.ERROR);
      expect(text.stderr).toMatch(/^Error: .*not a database/m);
      expect(text.stderr).not.toMatch(/\n\s+at /);
    }
    const json = runBin(["index", repoDir, "--json"]);
    expect(json.status).toBe(EXIT_CODES.ERROR);
    expect(JSON.parse(json.stdout)).toMatchObject({
      error: expect.stringMatching(/Could not open the index.*not a database/),
      exitCode: EXIT_CODES.ERROR,
    });
  });

  it("relaunches under a larger heap and passes the exit status through", () => {
    // Above any default limit, so the relaunch always happens.
    const env = { STRATA_HEAP_MB: "65536", STRATA_HEAP_RELAUNCHED: "" };
    const version = runBin(["--version"], env);
    expect(version.status).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
    const unknown = runBin(["no-such-command"], env);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toMatch(/unknown command/);
  });

  it("serve refuses an unreadable index it was asked for, and opens on a readable one", async () => {
    const home = makeTempDir("strata-bin-serve-home-");
    const good = makeTempDir("strata-bin-good-");
    execFileSync("git", ["init", "-b", "main"], { cwd: good });
    execFileSync("git", ["config", "user.name", "CLI Test"], { cwd: good });
    execFileSync("git", ["config", "user.email", "cli@example.com"], {
      cwd: good,
    });
    commitFiles(
      good,
      { "a.js": "export function a() {\n  return 1;\n}\n" },
      "init",
      1_730_000_000,
    );
    expect(
      runBin(["index", good, "--json"], { STRATA_HOME: home }).status,
    ).toBe(0);
    // "aaa" sorts first, so without the check the UI would open on it.
    const bad = makeTempDir("strata-bin-bad-");
    mkdirSync(join(bad, ".strata"));
    const badDb = join(bad, ".strata", "index.db");
    writeFileSync(badDb, "not a database\n");
    const registry = join(home, "repos.json");
    const reg = JSON.parse(readFileSync(registry, "utf8"));
    reg.repos.push({
      id: "aaa000000000",
      name: "aaa",
      path: bad,
      dbPath: badDb,
      indexedAt: "2026-01-01T00:00:00.000Z",
    });
    writeFileSync(registry, JSON.stringify(reg));

    const named = runBin(["serve", bad, "--port", "0"], { STRATA_HOME: home });
    expect(named.status).toBe(EXIT_CODES.ERROR);
    expect(named.stderr).toMatch(/Cannot read the index for .*not a database/);
    expect(named.stderr).toContain(`strata index ${bad}`);

    const child = spawn(
      process.execPath,
      [BIN, "serve", "--port", "0", "--json"],
      { env: { ...process.env, STRATA_HOME: home } },
    );
    let out = "";
    let err = "";
    child.stderr.on("data", (c) => {
      err += c;
    });
    try {
      const started = await new Promise((resolveStart, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`serve did not start: ${err}`)),
          20_000,
        );
        child.stdout.on("data", (c) => {
          out += c;
          try {
            const parsed = JSON.parse(out);
            clearTimeout(timer);
            resolveStart(parsed);
          } catch {
            // not the whole object yet
          }
        });
        child.on("exit", () => reject(new Error(`serve exited: ${err}`)));
      });
      const info = /** @type {any} */ (started);
      expect(info.defaultRepoId).not.toBe("aaa000000000");
      expect(
        info.repos.map((/** @type {any} */ r) => [r.name, r.available]),
      ).toEqual([
        ["aaa", false],
        [expect.any(String), true],
      ]);
      expect(err).toMatch(/Warning: cannot read the index for aaa/);
    } finally {
      child.kill("SIGINT");
    }

    // Nothing readable: an error, not a server full of 500s.
    writeFileSync(
      registry,
      JSON.stringify({
        repos: reg.repos.filter((/** @type {any} */ r) => r.name === "aaa"),
      }),
    );
    const none = runBin(["serve", "--port", "0"], { STRATA_HOME: home });
    expect(none.status).toBe(EXIT_CODES.ERROR);
    expect(none.stderr).toMatch(/None of the 1 indexed repositories/);
  });

  it("warns when serve is reachable from other machines", () => {
    expect(exposureWarning("127.0.0.1")).toBeNull();
    expect(exposureWarning("localhost")).toBeNull();
    expect(exposureWarning("::1")).toBeNull();
    expect(exposureWarning("0.0.0.0")).toMatch(/no authentication/);
    expect(exposureWarning("192.168.1.20")).toMatch(/other machines/);
  });
});
