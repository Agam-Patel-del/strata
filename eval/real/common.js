// @ts-check

// Helpers shared by the real-repository evaluations: labels reference symbols by
// location ("path:line[+k]") in a commit, resolved through the extractor's blob cache.

import { gunzipSync } from "node:zlib";
import { EXTRACTOR_VERSION } from "../../packages/core/src/index.js";
import { git } from "../../bench/repos.js";

/**
 * @param {string} repoDir
 * @param {string} commit
 */
export function resolveCommit(repoDir, commit) {
  return git(["rev-parse", `${commit}^{commit}`], repoDir);
}

/**
 * Resolves "path:line[+k]" references to extracted symbols of the blob at a commit.
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoDir
 */
export function makeResolver(db, repoDir) {
  const selectBlob = db.prepare(
    "SELECT status, symbols_json FROM blob_symbols WHERE blob_oid = ? AND extractor_version = ?",
  );
  /** @type {Map<string, Array<{ qualifiedName: string, startLine: number, endLine: number }>|null>} */
  const cache = new Map();
  /** @param {string} commit @param {string} path */
  const symbolsAt = (commit, path) => {
    const key = `${commit}:${path}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    let symbols = null;
    try {
      const blob = git(["rev-parse", `${commit}:${path}`], repoDir);
      const row =
        /** @type {{ status: string, symbols_json: Buffer|null }|undefined} */ (
          selectBlob.get(blob, EXTRACTOR_VERSION)
        );
      if (row?.symbols_json) {
        symbols = JSON.parse(gunzipSync(row.symbols_json).toString("utf8"));
      }
    } catch {
      symbols = null;
    }
    cache.set(key, symbols);
    return symbols;
  };
  return {
    symbolsAt,
    /**
     * @param {string} commit
     * @param {string} ref "path:line" or "path:line+k"
     * @returns {string|null} qualified name, or null when nothing starts there
     */
    resolve(commit, ref) {
      const m = ref.match(/^(.*):(\d+)(?:\+(\d+))?$/);
      if (!m) return null;
      const [, path, line, nth] = m;
      const symbols = symbolsAt(commit, path);
      if (!symbols) return null;
      const here = symbols
        .filter((s) => s.startLine === Number(line))
        .sort(
          (a, b) =>
            b.endLine - a.endLine ||
            (a.qualifiedName < b.qualifiedName
              ? -1
              : a.qualifiedName > b.qualifiedName
                ? 1
                : 0),
        );
      return here[Number(nth ?? 0)]?.qualifiedName ?? null;
    },
    /**
     * Inverse of resolve: the reference for a qualified name in the blob at a commit.
     * @param {string} commit @param {string} path @param {string} name
     */
    refFor(commit, path, name) {
      const symbols = symbolsAt(commit, path);
      const sym = symbols?.find((s) => s.qualifiedName === name);
      if (!symbols || !sym) return `${path}:?${name}`;
      const here = symbols
        .filter((s) => s.startLine === sym.startLine)
        .sort(
          (a, b) =>
            b.endLine - a.endLine ||
            (a.qualifiedName < b.qualifiedName
              ? -1
              : a.qualifiedName > b.qualifiedName
                ? 1
                : 0),
        );
      const k = here.indexOf(sym);
      return `${path}:${sym.startLine}${k > 0 ? `+${k}` : ""}`;
    },
  };
}

/** @param {string} repoDir @param {string} commit */
export function firstParent(repoDir, commit) {
  return git(["rev-parse", `${commit}^1`], repoDir);
}
