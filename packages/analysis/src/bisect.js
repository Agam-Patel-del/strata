// @ts-check

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MAX_CAPTURED_OUTPUT_CHARS = 1_048_576;

/**
 * Append to a bounded buffer that keeps the *last* `max` characters: git prints
 * the bisect verdict at the end, after all of the test command's output.
 * @param {string} buffer
 * @param {string} chunk
 * @param {number} max
 */
function appendTail(buffer, chunk, max) {
  const next = buffer + chunk;
  return next.length > max ? next.slice(next.length - max) : next;
}

/**
 * Run a git command via spawn and collect stdout/stderr (bounded, tail kept).
 * @param {string} cwd
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @returns {Promise<{ exitCode: number, stdout: string, stderr: string, timedOut: boolean }>}
 */
function spawnGit(cwd, args, timeoutMs = 60_000) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      timer.refresh();
      stdout = appendTail(stdout, chunk, MAX_CAPTURED_OUTPUT_CHARS);
    });
    child.stderr.on("data", (chunk) => {
      timer.refresh();
      stderr = appendTail(stderr, chunk, 262_144);
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve({ exitCode: code ?? 1, stdout, stderr, timedOut });
      }
    });
  });
}

/**
 * Run `git bisect run` in a temporary detached worktree with per-step timeout and guaranteed cleanup.
 * This is the only Strata feature allowed to identify a commit as introducing a failure.
 * @param {{ repoPath: string, goodRev: string, badRev: string, cmd: string, stepTimeoutMs?: number }} options
 * @returns {Promise<{ introducedCommitOid: string|null, steps: number, summary: string, output: string }>}
 */
export async function runBisect(options) {
  const { repoPath, goodRev, badRev, cmd } = options;
  const stepTimeoutMs = options.stepTimeoutMs ?? 30_000;

  if (!cmd || cmd.trim().length === 0) {
    throw new Error("Bisect command (--cmd) must not be empty");
  }

  const tempRoot = mkdtempSync(join(tmpdir(), "strata-bisect-"));
  const worktreeDir = join(tempRoot, "wt");
  const runnerPath = join(tempRoot, "step-runner.mjs");

  // Write a small Node step runner so each bisect step has an enforced timeout without execSync
  writeFileSync(
    runnerPath,
    `import { spawn } from "node:child_process";
const timeoutMs = Number.parseInt(process.argv[2], 10) || 30000;
const cmd = process.argv[3];
// Run the test in its own process group so a timeout kills everything it started.
const child = spawn("sh", ["-c", cmd], { stdio: "inherit", detached: true });
const killGroup = () => {
  try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
};
const timer = setTimeout(() => { killGroup(); process.exit(125); }, timeoutMs);
child.on("exit", (code) => { clearTimeout(timer); killGroup(); process.exit(code ?? 1); });
child.on("error", () => { clearTimeout(timer); process.exit(125); });
`,
    "utf8",
  );

  let worktreeCreated = false;

  const cleanup = async () => {
    if (worktreeCreated) {
      try {
        await spawnGit(worktreeDir, ["bisect", "reset"], 10_000);
      } catch {
        // best-effort cleanup
      }
      try {
        await spawnGit(
          repoPath,
          ["worktree", "remove", "--force", worktreeDir],
          15_000,
        );
      } catch {
        // best-effort cleanup
      }
    }
    rmSync(tempRoot, { recursive: true, force: true });
  };

  const onSignal = () => {
    void cleanup().finally(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const addRes = await spawnGit(
      repoPath,
      ["worktree", "add", "--detach", worktreeDir, badRev],
      30_000,
    );
    if (addRes.exitCode !== 0) {
      throw new Error(
        `Failed to create temporary bisect worktree: ${addRes.stderr.trim() || addRes.stdout.trim()}`,
      );
    }
    worktreeCreated = true;

    const startRes = await spawnGit(
      worktreeDir,
      ["bisect", "start", badRev, goodRev],
      15_000,
    );
    if (startRes.exitCode !== 0) {
      throw new Error(
        `git bisect start failed: ${startRes.stderr.trim() || startRes.stdout.trim()}`,
      );
    }

    const runRes = await spawnGit(
      worktreeDir,
      [
        "bisect",
        "run",
        process.execPath,
        runnerPath,
        String(stepTimeoutMs),
        cmd,
      ],
      Math.max(stepTimeoutMs * 20, 120_000),
    );

    const combined = `${runRes.stdout}\n${runRes.stderr}`.trim();
    // The verdict comes from the bisect log ("# first 'bad' commit: [oid] ..."),
    // which is small and does not depend on how much the test command printed.
    const logRes = await spawnGit(worktreeDir, ["bisect", "log"], 15_000);
    const logMatch = /^# first '?bad'? commit: \[([0-9a-f]{40})\]/m.exec(
      logRes.stdout,
    );
    const outputMatch = /([0-9a-f]{40}) is the first '?bad'? commit/i.exec(
      combined,
    );
    const introducedCommitOid = logMatch
      ? logMatch[1]
      : outputMatch
        ? outputMatch[1]
        : null;
    // One "git bisect good|bad|skip <oid>" line per tested commit.
    const stepMatches = logRes.stdout.match(/^git bisect (?:good|bad|skip) /gm);
    const steps = stepMatches ? stepMatches.length : 0;

    if (!introducedCommitOid && runRes.exitCode !== 0) {
      throw new Error(
        `git bisect run failed without identifying a commit: ${combined.slice(0, 500)}`,
      );
    }

    const summary = introducedCommitOid
      ? `Commit ${introducedCommitOid} introduced the failure`
      : "Bisect completed without isolating a single bad commit";

    return {
      introducedCommitOid,
      steps,
      summary,
      output: combined,
    };
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    await cleanup();
  }
}
