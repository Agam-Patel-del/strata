// @ts-check

import { leafName } from "./format.js";

/**
 * @typedef {{ symbolId: number, qualifiedName: string, path: string, startLine: number, changeClass: string|null, commitOid: string, authoredAt: number, authorName: string|null, message: string|null }} RecentRow
 * @typedef {{ name: string, symbolId: number, path: string, startLine: number, changeClass: string|null, count: number }} RecentSymbol
 * @typedef {{ commitOid: string, message: string|null, authoredAt: number, authorName: string|null, symbols: RecentSymbol[], more: number, total: number }} RecentCommit
 */

/**
 * Latest changes, one entry per commit (newest first, as the rows come).
 * Within a commit, the same name with the same change counts once, with how
 * many symbols share it: a flag added to seven forks of a file reads
 * "enableFlag ×7", not seven rows. Named symbols come before anonymous ones.
 * At most `maxCommits` commits and `maxSymbols` names each; `more` counts the
 * names left out.
 * @param {ReadonlyArray<RecentRow>} rows newest first
 * @param {number} maxCommits
 * @param {number} maxSymbols
 * @returns {RecentCommit[]}
 */
export function groupRecent(rows, maxCommits, maxSymbols) {
  /** @type {RecentCommit[]} */
  const commits = [];
  /** @type {Map<string, { commit: RecentCommit, byName: Map<string, RecentSymbol>, all: RecentSymbol[] }>} */
  const open = new Map();
  for (const row of rows) {
    let entry = open.get(row.commitOid);
    if (!entry) {
      if (commits.length >= maxCommits) continue;
      const commit = {
        commitOid: row.commitOid,
        message: row.message,
        authoredAt: row.authoredAt,
        authorName: row.authorName,
        symbols: [],
        more: 0,
        total: 0,
      };
      entry = { commit, byName: new Map(), all: [] };
      open.set(row.commitOid, entry);
      commits.push(commit);
    }
    entry.commit.total += 1;
    const name = leafName(row.qualifiedName);
    const key = `${name}\u0000${row.changeClass ?? ""}`;
    const seen = entry.byName.get(key);
    if (seen) {
      seen.count += 1;
      continue;
    }
    const symbol = {
      name,
      symbolId: row.symbolId,
      path: row.path,
      startLine: row.startLine,
      changeClass: row.changeClass,
      count: 1,
    };
    entry.byName.set(key, symbol);
    entry.all.push(symbol);
  }
  for (const { commit, all } of open.values()) {
    // Named symbols first: an anonymous callback says less than its function.
    const named = all.filter((x) => !x.name.startsWith("<anon"));
    const anonymous = all.filter((x) => x.name.startsWith("<anon"));
    commit.symbols = [...named, ...anonymous].slice(0, maxSymbols);
    commit.more = all.length - commit.symbols.length;
  }
  return commits;
}
