#!/usr/bin/env node
// @ts-check

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import v8 from "node:v8";

/**
 * Heap limit to run with, in MiB: STRATA_HEAP_MB, else the 4096 STRATA.md asks
 * for. The memory guard pauses work at 80 percent of whatever limit is in force.
 */
const HEAP_MB = (() => {
  const fromEnv = Number.parseInt(process.env.STRATA_HEAP_MB ?? "", 10);
  return Number.isInteger(fromEnv) && fromEnv >= 256 ? fromEnv : 4096;
})();
/** Set in the relaunched process, so it never relaunches again. */
const RELAUNCH_ENV = "STRATA_HEAP_RELAUNCHED";

/**
 * Whether the heap limit was set explicitly, on the command line or in
 * NODE_OPTIONS; an explicit choice is kept as it is.
 * @returns {boolean}
 */
function heapLimitChosen() {
  const flag = /--max-old-space-size\b/;
  return (
    process.execArgv.some((a) => flag.test(a)) ||
    flag.test(process.env.NODE_OPTIONS ?? "")
  );
}

/**
 * Run this script again under Node with `--max-old-space-size`, passing through
 * stdio and the exit status. Ctrl-C reaches both processes (same process
 * group); this one waits for the child and reports how it ended.
 * @returns {Promise<void>}
 */
function relaunchWithHeap() {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        ...process.execArgv,
        `--max-old-space-size=${HEAP_MB}`,
        fileURLToPath(import.meta.url),
        ...process.argv.slice(2),
      ],
      { stdio: "inherit", env: { ...process.env, [RELAUNCH_ENV]: "1" } },
    );
    /** @type {NodeJS.Signals[]} */
    const forwarded = ["SIGINT", "SIGTERM", "SIGHUP"];
    const forward = (/** @type {NodeJS.Signals} */ signal) => {
      child.kill(signal);
    };
    for (const signal of forwarded) process.on(signal, forward);
    child.on("error", (err) => {
      process.stderr.write(`Error: could not start Node: ${err.message}\n`);
      process.exitCode = 1;
      resolve();
    });
    child.on("exit", (code, signal) => {
      for (const s of forwarded) process.off(s, forward);
      if (signal) {
        process.kill(process.pid, signal);
        return;
      }
      process.exitCode = code ?? 1;
      resolve();
    });
  });
}

async function main() {
  const { createCli } = await import("./index.js");
  try {
    await createCli().parseAsync(process.argv);
  } catch (err) {
    // Commands report expected failures themselves; this catches the rest
    // (a corrupt index, a bug) with one line instead of a stack trace.
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Error: ${message}\n`);
    if (process.env.STRATA_DEBUG && err instanceof Error && err.stack) {
      process.stderr.write(`${err.stack}\n`);
    } else {
      process.stderr.write("Set STRATA_DEBUG=1 for the stack trace.\n");
    }
    process.exitCode = 1;
  }
}

if (
  !process.env[RELAUNCH_ENV] &&
  !heapLimitChosen() &&
  v8.getHeapStatistics().heap_size_limit < HEAP_MB * 1024 * 1024
) {
  await relaunchWithHeap();
} else {
  await main();
}
