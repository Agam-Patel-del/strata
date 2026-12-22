// @ts-check

import { leafName } from "./format.js";

/**
 * @typedef {{ symbolId: number, qualifiedName: string, path: string, startLine: number, changeClass: string|null, commitOid: string }} RecentRow
 * @typedef {{ authoredAt: number, authorName: string|null, message: string|null, total?: number }} RecentCommitInfo
 * @typedef {{ name: string, symbolId: number, path: string, startLine: number, changeClass: string|null, count: number }} RecentSymbol
 * @typedef {{ commitOid: string, message: string|null, authoredAt: number, authorName: string|null, symbols: RecentSymbol[], more: number, total: number }} RecentCommit
 */

/**
 * Latest changes, one entry per commit (newest first, as the rows come).
 * Within a commit, the same name with the same change counts once, with how
 * many symbols share it: a flag added to seven forks of a file reads
 * "enableFlag ×7", not seven rows. Named symbols come before anonymous ones.
 * At most `maxCommits` commits and `maxSymbols` names each; `more` counts the
 * symbols not shown, so the chips and `more` add up to `total`.
 * `total` is the commit's count from the server when it sent one (it sends at
 * most a few rows per commit), else the rows counted here.
 * @param {ReadonlyArray<RecentRow>} rows newest first
 * @param {Readonly<Record<string, RecentCommitInfo>>} info each commit's date, author and subject
 * @param {number} maxCommits
 * @param {number} maxSymbols
 * @returns {RecentCommit[]}
 */
export function groupRecent(rows, info, maxCommits, maxSymbols) {
  /** @type {RecentCommit[]} */
  const commits = [];
  /** @type {Map<string, { commit: RecentCommit, byName: Map<string, RecentSymbol>, all: RecentSymbol[] }>} */
  const open = new Map();
  for (const row of rows) {
    let entry = open.get(row.commitOid);
    if (!entry) {
      if (commits.length >= maxCommits) continue;
      const about = info[row.commitOid];
      const commit = {
        commitOid: row.commitOid,
        message: about?.message ?? null,
        authoredAt: about?.authoredAt ?? 0,
        authorName: about?.authorName ?? null,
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
    const sent = info[commit.commitOid]?.total;
    if (typeof sent === "number" && sent > commit.total) commit.total = sent;
    // Named symbols first: an anonymous callback says less than its function.
    const named = all.filter((x) => !x.name.startsWith("<anon"));
    const anonymous = all.filter((x) => x.name.startsWith("<anon"));
    commit.symbols = [...named, ...anonymous].slice(0, maxSymbols);
    // Everything not shown, including rows the server did not send and test
    // code the list left out, so the chips and "+N more" add up to the total.
    const shown = commit.symbols.reduce((n, x) => n + x.count, 0);
    commit.more = Math.max(0, commit.total - shown);
  }
  return commits;
}
