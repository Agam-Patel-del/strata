// @ts-check

import { z } from "zod";

const positiveInteger = z.number().int().positive();

export const configSchema = z
  .object({
    history: z
      .object({
        mode: z.enum(["first-parent", "full"]).default("first-parent"),
        since: z.string().nullable().default(null),
        renameThreshold: z.number().int().min(0).max(100).default(50),
      })
      .default({}),
    limits: z
      .object({
        maxBlobBytes: positiveInteger.default(1_048_576),
        // Commits over this many files are not parsed (`too_many_files`): their
        // files keep their prior symbols until next changed. It guards against
        // vendoring-scale commits; the parse pass streams, so large codemods and
        // imports below it are parsed like any commit.
        maxFilesPerCommitForSymbols: positiveInteger.default(5_000),
        // SZZ neither blames nor scans as a fix a commit over this many files:
        // codemods and mass reformatting are not plausible bug introducers.
        maxFilesPerCommitForBlame: positiveInteger.default(300),
        maxFilesPerCommitForCochange: positiveInteger.default(30),
        parseTimeoutMs: positiveInteger.default(5_000),
        // V8 heap cap per parse worker. A blob that exceeds it kills only that worker
        // (recorded as worker_out_of_memory), never the indexer. A 1 MB file of many
        // small functions needs 128-256 MB.
        parseWorkerHeapMb: positiveInteger.default(512),
        // Process RSS the symbol pass aims to stay under. Parse workers dominate
        // its memory: the pool starts with the workers it fits and grows while
        // RSS leaves room (see parse/worker-budget.js). Other stages are not
        // governed by it. With one worker the pass still needs ~350-600 MB.
        memoryBudgetMb: positiveInteger.default(1024),
        gitInactivityTimeoutMs: positiveInteger.default(60_000),
        maxCandidatePairsPerFile: positiveInteger.default(200_000),
      })
      .default({}),
    pipeline: z
      .object({
        workers: z.union([z.literal("auto"), positiveInteger]).default("auto"),
        queueCapacity: positiveInteger.default(2_000),
        batchCommits: positiveInteger.default(500),
        workerRecycleAfter: positiveInteger.default(5_000),
      })
      .default({}),
    lineage: z
      .object({
        similarityThreshold: z.number().min(0).max(1).default(0.7),
        weights: z
          .object({
            body: z.number().min(0).max(1).default(0.6),
            signature: z.number().min(0).max(1).default(0.2),
            position: z.number().min(0).max(1).default(0.1),
            context: z.number().min(0).max(1).default(0.1),
          })
          .default({}),
      })
      .default({}),
    cochange: z
      .object({
        recencyHalfLifeDays: positiveInteger.default(365),
        minSupport: positiveInteger.default(3),
      })
      .default({}),
    analysis: z
      .object({
        bugFixKeywords: z
          .array(z.string().min(1))
          .default([
            "fix",
            "fixes",
            "fixed",
            "bug",
            "regression",
            "hotfix",
            "patch",
            "defect",
            "crash",
          ]),
        cochangeMaxSymbolsPerCommit: positiveInteger.default(100),
        szzMaxBlameLinesPerHunk: positiveInteger.default(200),
        szzMaxFixCommits: positiveInteger.default(2_000),
        // Wall time one SZZ run may take. No new chunk of commits is started after
        // it; the next run resumes from the checkpoint (like szzMaxFixCommits).
        szzTimeBudgetMs: positiveInteger.default(600_000),
      })
      .default({}),
    exclude: z
      .array(z.string().min(1))
      .default([
        "node_modules/**",
        "dist/**",
        "build/**",
        "**/*.min.js",
        "**/package-lock.json",
        "**/pnpm-lock.yaml",
        "**/yarn.lock",
        "**/bun.lockb",
      ]),
  })
  .strict();

/**
 * @typedef {z.infer<typeof configSchema>} StrataConfig
 */

/**
 * Parse and validate user-supplied configuration, applying documented defaults.
 * @param {unknown} input
 * @returns {StrataConfig}
 */
export function parseConfig(input) {
  return configSchema.parse(input);
}
