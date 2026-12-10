// @ts-check

import { runBisect } from "./bisect.js";
import {
  classifyChanges,
  classifySymbolVersion,
  getCommitChangeSummary,
} from "./classify.js";
import {
  getCochangeForFile,
  getCochangeForSymbol,
  isMassFormatOrRenameCommit,
  mineCochange,
} from "./cochange.js";
import { getRefactorAttribution } from "./refactor.js";
import {
  isBugFixCommit,
  isTrivialDiffLine,
  parseDiffDeletedRanges,
  parsePorcelainBlame,
  runSzz,
} from "./szz.js";
import { computeSuspects, getSuspectsForSymbol } from "./suspects.js";

/**
 * Run the full Stage 4/M4 analysis pipeline: classification, co-change, SZZ, and suspect ranking.
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoPath
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number }} [options]
 */
export async function analyzeRepository(db, repoPath, config, options = {}) {
  const classification = classifyChanges(db, config, options);
  const cochange = mineCochange(db, config, options);
  const szz = await runSzz(db, repoPath, config, options);
  const suspects = computeSuspects(db, config, { rebuild: true });

  db.pragma("optimize");
  db.pragma("analyze");

  return {
    classification,
    cochange,
    szz,
    suspects,
  };
}

export {
  classifyChanges,
  classifySymbolVersion,
  computeSuspects,
  getCochangeForFile,
  getCochangeForSymbol,
  getCommitChangeSummary,
  getRefactorAttribution,
  getSuspectsForSymbol,
  isBugFixCommit,
  isMassFormatOrRenameCommit,
  isTrivialDiffLine,
  mineCochange,
  parseDiffDeletedRanges,
  parsePorcelainBlame,
  runBisect,
  runSzz,
};
