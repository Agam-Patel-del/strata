// @ts-check

import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";

/**
 * A repository Strata has indexed, as recorded in the registry.
 * @typedef {object} RegisteredRepo
 * @property {string} id stable ID derived from the repository path
 * @property {string} name the repository directory's name
 * @property {string} path absolute repository path
 * @property {string} dbPath absolute index database path
 * @property {string} indexedAt ISO time of the last successful `strata index`
 */

/**
 * Directory holding Strata's per-user files: `STRATA_HOME`, or `~/.strata`.
 * @returns {string}
 */
export function strataHome() {
  return resolve(process.env.STRATA_HOME || join(homedir(), ".strata"));
}

/** @returns {string} */
export function registryPath() {
  return join(strataHome(), "repos.json");
}

/**
 * Stable ID for a repository path: the same path always gets the same ID.
 * @param {string} repoPath
 * @returns {string}
 */
export function repoIdForPath(repoPath) {
  return createHash("sha256")
    .update(resolve(repoPath))
    .digest("hex")
    .slice(0, 12);
}

/**
 * Read the registry. A missing or unreadable file is an empty registry; entries
 * that do not have the expected shape are dropped.
 * @returns {RegisteredRepo[]}
 */
export function listRegisteredRepos() {
  const file = registryPath();
  if (!existsSync(file)) return [];
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const list =
    parsed && typeof parsed === "object" && "repos" in parsed
      ? /** @type {{ repos: unknown }} */ (parsed).repos
      : [];
  if (!Array.isArray(list)) return [];
  return list.filter(
    (r) =>
      r &&
      typeof r.id === "string" &&
      typeof r.name === "string" &&
      typeof r.path === "string" &&
      typeof r.dbPath === "string" &&
      typeof r.indexedAt === "string",
  );
}

/**
 * Write the registry atomically (a temporary file renamed over the old one), with
 * repositories sorted by name and path.
 * @param {RegisteredRepo[]} repos
 */
function writeRegistry(repos) {
  const dir = strataHome();
  mkdirSync(dir, { recursive: true });
  const sorted = [...repos].sort(
    (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
  );
  const file = registryPath();
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ repos: sorted }, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * Record (or refresh) a repository after a successful index.
 * @param {{ repoPath: string, dbPath: string, indexedAt?: Date }} entry
 * @returns {RegisteredRepo}
 */
export function registerRepo(entry) {
  const path = resolve(entry.repoPath);
  /** @type {RegisteredRepo} */
  const repo = {
    id: repoIdForPath(path),
    name: basename(path) || path,
    path,
    dbPath: resolve(entry.dbPath),
    indexedAt: (entry.indexedAt ?? new Date()).toISOString(),
  };
  const others = listRegisteredRepos().filter((r) => r.id !== repo.id);
  writeRegistry([...others, repo]);
  return repo;
}

/**
 * Remove a repository from the registry (its index file is left alone).
 * @param {string} repoPathOrId a repository path or registry ID
 * @returns {RegisteredRepo|null} the removed entry, or null if none matched
 */
export function unregisterRepo(repoPathOrId) {
  const repos = listRegisteredRepos();
  const id = repos.some((r) => r.id === repoPathOrId)
    ? repoPathOrId
    : repoIdForPath(repoPathOrId);
  const match = repos.find((r) => r.id === id) ?? null;
  if (match) writeRegistry(repos.filter((r) => r.id !== id));
  return match;
}
