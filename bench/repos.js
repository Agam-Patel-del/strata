// @ts-check

// Pinned public repositories shared by the real-repo benchmark (bench/real.js)
// and the real-repo evaluation (eval/real/run.js).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const benchDir = dirname(fileURLToPath(import.meta.url));
export const rootDir = join(benchDir, "..");
const cacheDir = join(rootDir, ".cache", "bench-repos");

/**
 * `stress` repos (hours to index) are benchmarked only when named:
 * `node bench/real.js vscode`.
 * @typedef {{ name: string, url: string, sha: string, kind?: string, stress?: boolean }} PinnedRepo
 */

/** @returns {PinnedRepo[]} */
export function pinnedRepos() {
  return JSON.parse(readFileSync(join(benchDir, "repos.json"), "utf8")).repos;
}

/**
 * @param {string[]} args
 * @param {string} [cwd]
 */
export function git(args, cwd) {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  }
  return res.stdout.trim();
}

/**
 * Bare clone under .cache/bench-repos (once) with HEAD pinned to the listed SHA.
 * @param {PinnedRepo} repo
 * @returns {string} the repository directory
 */
export function prepareRepo(repo) {
  const dir = join(cacheDir, `${repo.name}.git`);
  if (!existsSync(dir)) {
    mkdirSync(cacheDir, { recursive: true });
    console.error(`[${repo.name}] cloning ${repo.url} ...`);
    git(["clone", "--quiet", "--bare", repo.url, dir]);
  }
  const has = spawnSync("git", ["cat-file", "-e", `${repo.sha}^{commit}`], {
    cwd: dir,
  });
  if (has.status !== 0) git(["fetch", "--quiet", "origin", repo.sha], dir);
  git(["update-ref", "--no-deref", "HEAD", repo.sha], dir);
  return dir;
}
