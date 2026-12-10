import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { createCli, EXIT_CODES } from "../src/index.js";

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
});
