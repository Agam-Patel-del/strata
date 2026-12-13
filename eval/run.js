// @ts-check

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  indexRepository,
  indexSymbols,
  openDatabase,
  parseConfig,
} from "../packages/core/src/index.js";
import {
  buildLineage,
  resolveSymbolAtLocation,
} from "../packages/lineage/src/index.js";
import {
  analyzeRepository,
  getSuspectsForSymbol,
} from "../packages/analysis/src/index.js";
import {
  buildMidAppRepo,
  buildModularCoreRepo,
  buildSmallLibRepo,
  buildTsRefactorRepo,
} from "./builders.js";
import { ANALYSIS_BUILDERS } from "./suspect-builders.js";

const evalDir = dirname(fileURLToPath(import.meta.url));

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}
const corpusPath = join(evalDir, "corpus.json");
const groundTruthDir = join(evalDir, "ground-truth");
const resultsDir = join(evalDir, "results");

/** @type {Record<string, (repoPath: string) => { name: string, headOid: string, transitions: import("./builders.js").GroundTruthTransition[], nonLinks: import("./builders.js").GroundTruthNonLink[] }>} */
const BUILDERS = {
  "small-lib": buildSmallLibRepo,
  "mid-app": buildMidAppRepo,
  "ts-refactor": buildTsRefactorRepo,
  "modular-core": buildModularCoreRepo,
};

/**
 * Run a git command via spawn and collect stdout lines safely.
 * @param {string} repoPath
 * @param {string[]} args
 * @returns {Promise<{ exitCode: number, stdout: string, stderr: string }>}
 */
function spawnGit(repoPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd: repoPath,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ exitCode: code ?? 1, stdout, stderr });
    });
  });
}

/**
 * Evaluate git log -L baseline for a target symbol version at `to` looking for `from`.
 * @param {string} repoPath
 * @param {{ commitOid: string, path: string, startLine: number, endLine: number }} toLoc
 * @param {{ commitOid: string, path: string }} fromLoc
 * @returns {Promise<boolean>}
 */
async function gitLogLMatchesTransition(repoPath, toLoc, fromLoc) {
  const result = await spawnGit(repoPath, [
    "log",
    "--no-patch",
    "--format=%H",
    `-L${toLoc.startLine},${toLoc.endLine}:${toLoc.path}`,
    toLoc.commitOid,
  ]);
  if (result.exitCode !== 0) return false;
  const oids = result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[0-9a-f]{40}$/.test(line));
  if (!oids.includes(fromLoc.commitOid)) return false;

  // Verify git log -L followed the right path when path changed
  if (toLoc.path === fromLoc.path) return true;
  const diffCheck = await spawnGit(repoPath, [
    "log",
    "--follow",
    "--name-only",
    "--format=%H",
    toLoc.commitOid,
    "--",
    toLoc.path,
  ]);
  if (diffCheck.exitCode !== 0) return false;
  return (
    diffCheck.stdout.includes(fromLoc.commitOid) &&
    diffCheck.stdout.includes(fromLoc.path)
  );
}

/**
 * Evaluate git log --follow file-level baseline.
 * @param {string} repoPath
 * @param {{ commitOid: string, path: string }} toLoc
 * @param {{ commitOid: string, path: string }} fromLoc
 * @returns {Promise<boolean>}
 */
async function gitFollowMatchesTransition(repoPath, toLoc, fromLoc) {
  const result = await spawnGit(repoPath, [
    "log",
    "--follow",
    "--name-only",
    "--format=%H",
    toLoc.commitOid,
    "--",
    toLoc.path,
  ]);
  if (result.exitCode !== 0) return false;
  return (
    result.stdout.includes(fromLoc.commitOid) &&
    result.stdout.includes(fromLoc.path)
  );
}

/**
 * Compute precision, recall, and F1 from counts.
 * @param {number} tp
 * @param {number} fp
 * @param {number} fn
 */
function prf(tp, fp, fn) {
  const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : 0;
  const f1 =
    precision + recall > 0
      ? (2 * precision * recall) / (precision + recall)
      : 0;
  return { tp, fp, fn, precision, recall, f1 };
}

/**
 * Generate and pin corpus.json + ground-truth/*.json from deterministic builders.
 */
export function writePinnedGroundTruth() {
  mkdirSync(groundTruthDir, { recursive: true });
  const tempRoot = mkdtempSync(join(tmpdir(), "strata-eval-gen-"));
  try {
    /** @type {Array<{ name: string, headOid: string, groundTruthFile: string, transitionCount: number, nonLinkCount: number }>} */
    const repos = [];
    for (const [name, builder] of Object.entries(BUILDERS)) {
      const repoPath = join(tempRoot, name);
      const built = builder(repoPath);
      const gtRel = `ground-truth/${name}.json`;
      writeFileSync(
        join(evalDir, gtRel),
        JSON.stringify(
          {
            name: built.name,
            headOid: built.headOid,
            transitions: built.transitions,
            nonLinks: built.nonLinks,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );
      repos.push({
        name: built.name,
        headOid: built.headOid,
        groundTruthFile: gtRel,
        transitionCount: built.transitions.length,
        nonLinkCount: built.nonLinks.length,
      });
    }
    writeFileSync(
      corpusPath,
      JSON.stringify({ version: 1, repos }, null, 2) + "\n",
      "utf8",
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

/**
 * Run the evaluation suite against the pinned corpus and baselines.
 * @param {{ writeResult?: boolean, printTable?: boolean }} [options]
 */
export async function runEvaluation(options = {}) {
  const corpus =
    /** @type {{ version: number, repos: Array<{ name: string, headOid: string, groundTruthFile: string }> }} */ (
      JSON.parse(readFileSync(corpusPath, "utf8"))
    );
  const config = parseConfig({});
  const tempRoot = mkdtempSync(join(tmpdir(), "strata-eval-run-"));
  const verbose = process.argv.includes("--verbose");

  const edgeTypes = ["modified", "renamed", "moved", "split", "merged"];
  /** @type {Record<string, { tp: number, fp: number, fn: number }>} */
  const byType = Object.fromEntries(
    edgeTypes.map((type) => [type, { tp: 0, fp: 0, fn: 0 }]),
  );

  let totalTp = 0;
  let totalFp = 0;
  let totalFn = 0;
  let nonLinkViolations = 0;
  let nonLinkTotal = 0;

  let gitLogLTp = 0;
  let gitLogLRenameMoveTp = 0;
  let gitFollowTp = 0;
  let gitFollowRenameMoveTp = 0;
  let totalGroundTruth = 0;
  let totalRenameMove = 0;

  /** @type {Array<object>} */
  const repoReports = [];

  try {
    for (const entry of corpus.repos) {
      const builder = BUILDERS[entry.name];
      if (!builder) {
        throw new Error(`No builder registered for corpus repo ${entry.name}`);
      }
      const repoPath = join(tempRoot, entry.name);
      const built = builder(repoPath);
      if (built.headOid !== entry.headOid) {
        throw new Error(
          `Pinned HEAD mismatch for ${entry.name}: expected ${entry.headOid}, got ${built.headOid}`,
        );
      }

      const groundTruth =
        /** @type {{ name: string, headOid: string, transitions: import("./builders.js").GroundTruthTransition[], nonLinks: import("./builders.js").GroundTruthNonLink[] }} */ (
          JSON.parse(readFileSync(join(evalDir, entry.groundTruthFile), "utf8"))
        );

      const db = openDatabase(":memory:");
      try {
        await indexRepository(db, repoPath, config);
        buildLineage(db, config);

        const actualEdges =
          /** @type {Array<{ from_commit: string, from_path: string, from_name: string, from_sym: number, to_commit: string, to_path: string, to_name: string, to_sym: number, to_start: number, to_end: number, type: string }>} */ (
            db
              .prepare(
                `
                SELECT src.commit_oid AS from_commit, src.path AS from_path, src.qualified_name AS from_name,
                       src.symbol_id AS from_sym,
                       dst.commit_oid AS to_commit, dst.path AS to_path, dst.qualified_name AS to_name,
                       dst.symbol_id AS to_sym, dst.start_line AS to_start, dst.end_line AS to_end,
                       e.type
                FROM lineage_edges e
                JOIN symbol_versions src ON src.id = e.from_version
                JOIN symbol_versions dst ON dst.id = e.to_version
              `,
              )
              .all()
          );

        const keyOf = (
          /** @type {string} */ fc,
          /** @type {string} */ fp,
          /** @type {string} */ fn,
          /** @type {string} */ tc,
          /** @type {string} */ tp,
          /** @type {string} */ tn,
          /** @type {string} */ type,
        ) =>
          `${fc}\u0000${fp}\u0000${fn}\u0000${tc}\u0000${tp}\u0000${tn}\u0000${type}`;

        const actualMap = new Map(
          actualEdges.map((edge) => [
            keyOf(
              edge.from_commit,
              edge.from_path,
              edge.from_name,
              edge.to_commit,
              edge.to_path,
              edge.to_name,
              edge.type,
            ),
            edge,
          ]),
        );

        const expectedSet = new Set();
        let repoTp = 0;
        let repoFn = 0;
        let repoGitLogLTp = 0;
        let repoGitFollowTp = 0;

        for (const gt of groundTruth.transitions) {
          totalGroundTruth += 1;
          const isRenameMove = gt.type === "renamed" || gt.type === "moved";
          if (isRenameMove) totalRenameMove += 1;

          const k = keyOf(
            gt.from.commitOid,
            gt.from.path,
            gt.from.qualifiedName,
            gt.to.commitOid,
            gt.to.path,
            gt.to.qualifiedName,
            gt.type,
          );
          expectedSet.add(k);

          if (actualMap.has(k)) {
            repoTp += 1;
            totalTp += 1;
            byType[gt.type].tp += 1;
          } else {
            repoFn += 1;
            totalFn += 1;
            byType[gt.type].fn += 1;
            if (verbose) {
              console.log(
                `  [${entry.name}] FN ${gt.type} ${gt.from.path} ${gt.from.qualifiedName} -> ${gt.to.path} ${gt.to.qualifiedName}`,
              );
            }
          }

          const toRow =
            /** @type {{ start_line: number, end_line: number }|undefined} */ (
              db
                .prepare(
                  "SELECT start_line, end_line FROM symbol_versions WHERE commit_oid = ? AND path = ? AND qualified_name = ?",
                )
                .get(gt.to.commitOid, gt.to.path, gt.to.qualifiedName)
            );
          if (toRow) {
            const logLHit = await gitLogLMatchesTransition(
              repoPath,
              {
                commitOid: gt.to.commitOid,
                path: gt.to.path,
                startLine: toRow.start_line,
                endLine: toRow.end_line,
              },
              gt.from,
            );
            if (logLHit) {
              gitLogLTp += 1;
              repoGitLogLTp += 1;
              if (isRenameMove) gitLogLRenameMoveTp += 1;
            }
          }

          const followHit = await gitFollowMatchesTransition(
            repoPath,
            gt.to,
            gt.from,
          );
          if (followHit) {
            gitFollowTp += 1;
            repoGitFollowTp += 1;
            if (isRenameMove) gitFollowRenameMoveTp += 1;
          }
        }

        let repoFp = 0;
        for (const [k, edge] of actualMap) {
          if (!expectedSet.has(k)) {
            repoFp += 1;
            totalFp += 1;
            if (byType[edge.type]) byType[edge.type].fp += 1;
            if (verbose) {
              console.log(
                `  [${entry.name}] FP ${edge.type} ${edge.from_path} ${edge.from_name} -> ${edge.to_path} ${edge.to_name}`,
              );
            }
          }
        }

        // Check delete-and-readd non-links
        const selectSymbolId = db.prepare(
          "SELECT symbol_id FROM symbol_versions WHERE commit_oid = ? AND path = ? AND qualified_name = ?",
        );
        for (const nonLink of groundTruth.nonLinks) {
          nonLinkTotal += 1;
          const fromRow = /** @type {{ symbol_id: number }|undefined} */ (
            selectSymbolId.get(
              nonLink.from.commitOid,
              nonLink.from.path,
              nonLink.from.qualifiedName,
            )
          );
          const toRow = /** @type {{ symbol_id: number }|undefined} */ (
            selectSymbolId.get(
              nonLink.to.commitOid,
              nonLink.to.path,
              nonLink.to.qualifiedName,
            )
          );
          if (fromRow && toRow && fromRow.symbol_id === toRow.symbol_id) {
            nonLinkViolations += 1;
          }
        }

        repoReports.push({
          name: entry.name,
          headOid: entry.headOid,
          transitions: groundTruth.transitions.length,
          strata: prf(repoTp, repoFp, repoFn),
          gitLogLRecall:
            groundTruth.transitions.length > 0
              ? repoGitLogLTp / groundTruth.transitions.length
              : 0,
          gitFollowRecall:
            groundTruth.transitions.length > 0
              ? repoGitFollowTp / groundTruth.transitions.length
              : 0,
        });
      } finally {
        db.close();
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  const overall = prf(totalTp, totalFp, totalFn);
  const renameMove = prf(
    byType.renamed.tp + byType.moved.tp,
    byType.renamed.fp + byType.moved.fp,
    byType.renamed.fn + byType.moved.fn,
  );
  const breakdown = Object.fromEntries(
    Object.entries(byType).map(([type, counts]) => [
      type,
      prf(counts.tp, counts.fp, counts.fn),
    ]),
  );

  const report = {
    milestone: "M3",
    totalTransitions: totalGroundTruth,
    totalRenameMove,
    strata: {
      overall,
      renameMove,
      byType: breakdown,
      nonLinkChecks: { total: nonLinkTotal, violations: nonLinkViolations },
    },
    baselines: {
      gitLogL: {
        overallRecall: totalGroundTruth > 0 ? gitLogLTp / totalGroundTruth : 0,
        renameMoveRecall:
          totalRenameMove > 0 ? gitLogLRenameMoveTp / totalRenameMove : 0,
        matched: gitLogLTp,
        renameMoveMatched: gitLogLRenameMoveTp,
      },
      gitLogFollow: {
        overallRecall:
          totalGroundTruth > 0 ? gitFollowTp / totalGroundTruth : 0,
        renameMoveRecall:
          totalRenameMove > 0 ? gitFollowRenameMoveTp / totalRenameMove : 0,
        matched: gitFollowTp,
        renameMoveMatched: gitFollowRenameMoveTp,
      },
    },
    repos: repoReports,
  };

  if (options.writeResult) {
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(
      join(resultsDir, "baseline-m3.json"),
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
  }

  if (options.printTable) {
    console.log(
      `Strata Lineage Evaluation (${totalGroundTruth} labeled transitions, ${totalRenameMove} rename/move):`,
    );
    console.log(
      `  Strata Overall  : P=${overall.precision.toFixed(3)} R=${overall.recall.toFixed(3)} F1=${overall.f1.toFixed(3)} (TP=${overall.tp}, FP=${overall.fp}, FN=${overall.fn})`,
    );
    console.log(
      `  Strata Rename/Mv: P=${renameMove.precision.toFixed(3)} R=${renameMove.recall.toFixed(3)} F1=${renameMove.f1.toFixed(3)}`,
    );
    console.log(
      `  git log -L      : overall recall=${report.baselines.gitLogL.overallRecall.toFixed(3)}, rename/move recall=${report.baselines.gitLogL.renameMoveRecall.toFixed(3)}`,
    );
    console.log(
      `  git log --follow: overall recall=${report.baselines.gitLogFollow.overallRecall.toFixed(3)}, rename/move recall=${report.baselines.gitLogFollow.renameMoveRecall.toFixed(3)}`,
    );
    console.log(
      `  Delete/Re-add   : ${nonLinkTotal - nonLinkViolations}/${nonLinkTotal} kept distinct`,
    );
  }

  return report;
}

/**
 * Run the M4 analysis evaluation (classification, co-change exclusions, SZZ, top-k suspect hit rates).
 * @param {{ writeResult?: boolean, printTable?: boolean }} [options]
 */
export async function runAnalysisEvaluation(options = {}) {
  const config = parseConfig({ cochange: { minSupport: 2 } });
  const tempRoot = mkdtempSync(join(tmpdir(), "strata-eval-m4-"));

  let totalSuspectCases = 0;
  let top1Hits = 0;
  let top3Hits = 0;
  let top5Hits = 0;
  let totalSuspectRows = 0;
  let suspectsWithEvidence = 0;
  let suspectsLabeledSuspect = 0;
  let decoyRank1Violations = 0;

  let classTotal = 0;
  let classCorrect = 0;
  let excludedTotal = 0;
  let excludedMatched = 0;

  /** @type {Array<object>} */
  const repoReports = [];

  try {
    for (const [name, builder] of Object.entries(ANALYSIS_BUILDERS)) {
      const repoPath = join(tempRoot, name);
      const gt = builder(repoPath);
      const db = openDatabase(":memory:");

      try {
        await indexRepository(db, repoPath, config);
        await indexSymbols(db, repoPath, config);
        buildLineage(db, config);
        const analysis = await analyzeRepository(db, repoPath, config);

        // 1. Classification checks
        let repoClassCorrect = 0;
        for (const cCase of gt.classificationCases) {
          classTotal += 1;
          const row = /** @type {{ change_class: string|null }|undefined} */ (
            db
              .prepare(
                `
                  SELECT change_class FROM symbol_versions
                  WHERE commit_oid = ? AND path = ? AND qualified_name = ?
                  LIMIT 1
                `,
              )
              .get(cCase.commitOid, cCase.path, cCase.qualifiedName)
          );
          if (row && row.change_class === cCase.expectedClass) {
            classCorrect += 1;
            repoClassCorrect += 1;
          }
        }

        // 2. Co-change mass-change exclusion checks
        excludedTotal += gt.excludedCommits.length;
        if (gt.excludedCommits.length > 0) {
          excludedMatched += Math.min(
            gt.excludedCommits.length,
            analysis.cochange.excludedMassChange +
              analysis.cochange.excludedTooManyFiles,
          );
        }

        // 3. Suspect top-k hit rate + evidence/label invariants. Suspects answer
        // "what caused the regression I see now", before it is fixed, so each case
        // is ranked on an index of the history up to the fix's parent (as in the
        // real-repository evaluation); the fix's own SZZ links are not available.
        let repoTop1 = 0;
        for (const sCase of gt.suspectCases) {
          totalSuspectCases += 1;
          const head = git(repoPath, ["rev-parse", "HEAD"]);
          const caseDb = openDatabase(":memory:");
          /** @type {ReturnType<typeof getSuspectsForSymbol>|null} */
          let result = null;
          try {
            git(repoPath, [
              "update-ref",
              "--no-deref",
              "HEAD",
              git(repoPath, ["rev-parse", `${sCase.fixOid}^`]),
            ]);
            await indexRepository(caseDb, repoPath, config);
            await indexSymbols(caseDb, repoPath, config);
            buildLineage(caseDb, config);
            await analyzeRepository(caseDb, repoPath, config);
            const resolved = resolveSymbolAtLocation(caseDb, {
              path: sCase.path,
              line: sCase.line,
            });
            if (resolved.symbol) {
              result = getSuspectsForSymbol(caseDb, resolved.symbol.symbolId);
            }
          } finally {
            git(repoPath, ["update-ref", "--no-deref", "HEAD", head]);
            caseDb.close();
          }
          if (!result) continue;
          for (const s of result.suspects) {
            totalSuspectRows += 1;
            if (s.label === "suspect") suspectsLabeledSuspect += 1;
            if (Array.isArray(s.evidence) && s.evidence.length > 0) {
              suspectsWithEvidence += 1;
            }
          }

          const rankIdx = result.suspects.findIndex(
            (s) => s.commitOid === sCase.bugIntroducingOid,
          );
          if (rankIdx === 0) {
            top1Hits += 1;
            repoTop1 += 1;
          }
          if (rankIdx >= 0 && rankIdx < 3) top3Hits += 1;
          if (rankIdx >= 0 && rankIdx < 5) top5Hits += 1;

          if (
            result.suspects[0] &&
            sCase.decoyOids.includes(result.suspects[0].commitOid)
          ) {
            decoyRank1Violations += 1;
          }
        }

        repoReports.push({
          name: gt.name,
          headOid: gt.headOid,
          suspectCases: gt.suspectCases.length,
          top1Hits: repoTop1,
          classificationAccuracy:
            gt.classificationCases.length > 0
              ? repoClassCorrect / gt.classificationCases.length
              : 1,
        });
      } finally {
        db.close();
      }
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }

  const report = {
    milestone: "M4",
    suspectCases: totalSuspectCases,
    hitRate: {
      top1: totalSuspectCases > 0 ? top1Hits / totalSuspectCases : 0,
      top3: totalSuspectCases > 0 ? top3Hits / totalSuspectCases : 0,
      top5: totalSuspectCases > 0 ? top5Hits / totalSuspectCases : 0,
    },
    invariants: {
      totalSuspectRows,
      suspectsWithEvidence,
      suspectsLabeledSuspect,
      decoyRank1Violations,
    },
    classification: {
      total: classTotal,
      correct: classCorrect,
      accuracy: classTotal > 0 ? classCorrect / classTotal : 1,
    },
    cochangeExclusions: {
      expected: excludedTotal,
      excluded: excludedMatched,
    },
    repos: repoReports,
  };

  if (options.writeResult) {
    mkdirSync(resultsDir, { recursive: true });
    writeFileSync(
      join(resultsDir, "baseline-m4.json"),
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
  }

  if (options.printTable) {
    console.log(
      `Strata Analysis Evaluation (${totalSuspectCases} suspect cases, ${classTotal} classification cases):`,
    );
    console.log(
      `  Suspect Hit Rate: Top-1=${report.hitRate.top1.toFixed(3)} Top-3=${report.hitRate.top3.toFixed(3)} Top-5=${report.hitRate.top5.toFixed(3)}`,
    );
    console.log(
      `  Suspect Labels  : ${suspectsLabeledSuspect}/${totalSuspectRows} labeled 'suspect', ${suspectsWithEvidence}/${totalSuspectRows} with evidence`,
    );
    console.log(
      `  Classification  : ${classCorrect}/${classTotal} (${(report.classification.accuracy * 100).toFixed(1)}%)`,
    );
    console.log(
      `  Mass Exclusions : ${excludedMatched}/${excludedTotal} excluded from co-change`,
    );
  }

  return report;
}

/** Allowed drop below the stored baseline before `--check` fails. */
const F1_TOLERANCE = 0.01;

/**
 * Compare a run with the stored baselines. Returns the list of regressions.
 * @param {any} lineage
 * @param {any} analysis
 */
export function compareWithBaselines(lineage, analysis) {
  const m3 = JSON.parse(
    readFileSync(join(resultsDir, "baseline-m3.json"), "utf8"),
  );
  const m4 = JSON.parse(
    readFileSync(join(resultsDir, "baseline-m4.json"), "utf8"),
  );
  /** @type {string[]} */
  const failures = [];
  /** @param {string} name @param {number} got @param {number} base @param {number} tol */
  const atLeast = (name, got, base, tol) => {
    if (got < base - tol) {
      failures.push(
        `${name}: ${got.toFixed(3)} < baseline ${base.toFixed(3)} - ${tol}`,
      );
    }
  };
  atLeast(
    "lineage F1",
    lineage.strata.overall.f1,
    m3.strata.overall.f1,
    F1_TOLERANCE,
  );
  atLeast(
    "rename/move F1",
    lineage.strata.renameMove.f1,
    m3.strata.renameMove.f1,
    F1_TOLERANCE,
  );
  for (const [type, base] of Object.entries(m3.strata.byType)) {
    const got = lineage.strata.byType[type];
    if (
      got &&
      /** @type {any} */ (base).tp + /** @type {any} */ (base).fn > 0
    ) {
      atLeast(`${type} F1`, got.f1, /** @type {any} */ (base).f1, F1_TOLERANCE);
    }
  }
  if (lineage.strata.nonLinkChecks.violations > 0) {
    failures.push(
      `non-link violations: ${lineage.strata.nonLinkChecks.violations}`,
    );
  }
  for (const k of ["top1", "top3", "top5"]) {
    atLeast(`suspect ${k}`, analysis.hitRate[k], m4.hitRate[k], 0);
  }
  atLeast(
    "classification accuracy",
    analysis.classification.accuracy,
    m4.classification.accuracy,
    0,
  );
  const inv = analysis.invariants;
  if (inv.suspectsLabeledSuspect !== inv.totalSuspectRows) {
    failures.push("every suspect row must be labeled 'suspect'");
  }
  if (inv.suspectsWithEvidence !== inv.totalSuspectRows) {
    failures.push("every suspect row must carry evidence");
  }
  if (inv.decoyRank1Violations > 0) {
    failures.push(`decoy ranked first: ${inv.decoyRank1Violations}`);
  }
  return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = new Set(process.argv.slice(2));
  if (args.has("--write-ground-truth")) {
    writePinnedGroundTruth();
  }
  const check = args.has("--check");
  const writeResult =
    !check && (args.has("--write-result") || !args.has("--no-write"));
  const lineage = await runEvaluation({
    writeResult,
    printTable: true,
  });
  const analysis = await runAnalysisEvaluation({
    writeResult,
    printTable: true,
  });
  if (check) {
    const failures = compareWithBaselines(lineage, analysis);
    if (failures.length > 0) {
      console.error("Evaluation regressed against the baselines:");
      for (const f of failures) console.error(`  - ${f}`);
      process.exit(1);
    }
    console.log("Evaluation matches or beats the stored baselines.");
  }
}
