// @ts-check

import { runStepsCooperative } from "@strata/core";
import { runBisect } from "./bisect.js";
import {
  classifyChanges,
  classifyChangesSteps,
  classifySymbolVersion,
  getCommitChangeSummary,
} from "./classify.js";
import {
  getCochangeForFile,
  getCochangeForSymbol,
  isMassFormatOrRenameCommit,
  mineCochange,
  mineCochangeSteps,
} from "./cochange.js";
import {
  buildImportGraph,
  buildImportGraphSteps,
  importEdgesAtSeq,
  importEdgesOfPathAtSeq,
  resolveImport,
} from "./imports.js";
import { getRefactorAttribution } from "./refactor.js";
import {
  isBugFixCommit,
  isTrivialDiffLine,
  parseDiffDeletedRanges,
  parsePorcelainBlame,
  runSzz,
  unquoteGitPath,
} from "./szz.js";
import { computeSuspects, getSuspectsForSymbol } from "./suspects.js";

/**
 * Run the full Stage 4/M4 analysis pipeline: classification, co-change, SZZ, and suspect ranking.
 *
 * Each stage is checkpointed. With `signal`, classification and co-change yield to the
 * event loop between chunks and SZZ between commits; on abort the current stage stops
 * at its last checkpoint, later stages are skipped (suspects keep their previous,
 * complete ranking), and `interrupted` is true. The next run resumes each stage.
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoPath
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number, signal?: AbortSignal, heapLimitBytes?: number, onHeartbeat?: (info: { stage: string, processed: number, ratePerSec: number, rssMb: number }) => void }} [options]
 */
export async function analyzeRepository(db, repoPath, config, options = {}) {
  const cooperative = {
    signal: options.signal,
    heapLimitBytes: options.heapLimitBytes,
    onHeartbeat: options.onHeartbeat,
  };
  const stageOptions = {
    rebuild: options.rebuild,
    stopAfterSeq: options.stopAfterSeq,
  };
  const classifyRun = await runStepsCooperative(
    classifyChangesSteps(db, config, stageOptions),
    { stage: "analysis_classify", ...cooperative },
  );
  const cochangeRun = classifyRun.interrupted
    ? null
    : await runStepsCooperative(mineCochangeSteps(db, config, stageOptions), {
        stage: "analysis_cochange",
        ...cooperative,
      });
  const importsRun =
    cochangeRun === null || cochangeRun.interrupted
      ? null
      : await runStepsCooperative(
          buildImportGraphSteps(db, config, {
            stopAfterSeq: options.stopAfterSeq,
          }),
          { stage: "analysis_imports", ...cooperative },
        );
  const szzSkipped = importsRun === null || importsRun.interrupted;
  const szz = szzSkipped
    ? {
        fixCommitsScanned: 0,
        linksCreated: 0,
        filteredRefactors: 0,
        issueCount: 0,
        lastSeq: 0,
        remainingCommits: 0,
        stoppedBy: null,
        interrupted: true,
      }
    : await runSzz(db, repoPath, config, {
        ...stageOptions,
        signal: options.signal,
      });
  const interrupted = szzSkipped || szz.interrupted;
  const suspects = interrupted
    ? { symbolsProcessed: 0, suspectsWritten: 0, incremental: false }
    : computeSuspects(db, config, { rebuild: options.rebuild });

  if (!interrupted) {
    db.pragma("optimize");
    db.pragma("analyze");
  }

  return {
    interrupted,
    classification: classifyRun.result ?? {
      versionsClassified: 0,
      countsByClass: {},
      lastSeq: 0,
    },
    cochange: cochangeRun?.result ?? {
      commitsProcessed: 0,
      excludedTooManyFiles: 0,
      excludedMassChange: 0,
      symbolPairs: 0,
      filePairs: 0,
      lastSeq: 0,
    },
    imports: importsRun?.result ?? {
      commitsProcessed: 0,
      edgesAdded: 0,
      edgesRemoved: 0,
      unresolved: 0,
      lastSeq: 0,
    },
    szz,
    suspects,
  };
}

export {
  buildImportGraph,
  buildImportGraphSteps,
  importEdgesAtSeq,
  importEdgesOfPathAtSeq,
  resolveImport,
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
  unquoteGitPath,
};
