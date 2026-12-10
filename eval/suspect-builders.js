// @ts-check

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * @typedef {object} SuspectGroundTruthCase
 * @property {string} id
 * @property {string} path
 * @property {number} line
 * @property {string} bugIntroducingOid
 * @property {string} fixOid
 * @property {string[]} decoyOids
 */

/**
 * @typedef {object} AnalysisGroundTruthRepo
 * @property {string} name
 * @property {string} headOid
 * @property {SuspectGroundTruthCase[]} suspectCases
 * @property {Array<{ commitOid: string, path: string, qualifiedName: string, expectedClass: string }>} classificationCases
 * @property {Array<{ commitOid: string, reason: 'mass_format'|'too_many_files' }>} excludedCommits
 */

/**
 * @param {string} repoDir
 */
function initRepo(repoDir) {
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Eval Bot"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "eval@strata.local"], {
    cwd: repoDir,
  });
}

/**
 * @param {string} repoDir
 * @param {Record<string, string|null>} files
 * @param {string} message
 * @param {number} timestampSec
 * @returns {string}
 */
function commit(repoDir, files, message, timestampSec) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repoDir, rel);
    if (content === null) {
      rmSync(abs, { force: true });
    } else {
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content, "utf8");
    }
  }
  execFileSync("git", ["add", "-A"], { cwd: repoDir });
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: `${timestampSec} +0000`,
    GIT_COMMITTER_DATE: `${timestampSec} +0000`,
  };
  execFileSync("git", ["commit", "-m", message], { cwd: repoDir, env });
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoDir,
    encoding: "utf8",
  }).trim();
}

/**
 * Build deterministic repo 1: pricing bug + mass-format decoy + co-change.
 * @param {string} repoDir
 * @returns {AnalysisGroundTruthRepo}
 */
export function buildSzzPricingRepo(repoDir) {
  initRepo(repoDir);
  const t0 = 1_710_000_000;

  const c1 = commit(
    repoDir,
    {
      "src/price.js": [
        "export function applyDiscount(amount, pct) {",
        "  const bounded = Math.min(100, Math.max(0, pct));",
        "  return amount * (1 - bounded / 100);",
        "}",
      ].join("\n"),
      "src/tax.js": "export function tax(v) {\n  return v * 0.1;\n}\n",
      "src/log.js": "export function log(msg) {\n  return `[log] ${msg}`;\n}\n",
    },
    "feat: initial pricing and tax",
    t0,
  );

  // Bug-introducing commit
  const bugOid = commit(
    repoDir,
    {
      "src/price.js": [
        "export function applyDiscount(amount, pct) {",
        "  return amount * (1 - pct / 100);",
        "}",
      ].join("\n"),
      "src/tax.js": "export function tax(v) {\n  return v * 0.12;\n}\n",
    },
    "feat: simplify discount calculation",
    t0 + 3600,
  );

  // Mass format decoy across all 3 files
  const formatOid = commit(
    repoDir,
    {
      "src/price.js": [
        "export function applyDiscount( amount, pct ) {",
        "  return amount * ( 1 - pct / 100 );",
        "}",
      ].join("\n"),
      "src/tax.js": "export function tax( v ) {\n  return v * 0.12;\n}\n",
      "src/log.js":
        "export function log( msg ) {\n  return `[log] ${msg}`;\n}\n",
    },
    "style: format codebase",
    t0 + 7200,
  );

  // Fix commit
  const fixOid = commit(
    repoDir,
    {
      "src/price.js": [
        "export function applyDiscount( amount, pct ) {",
        "  const safe = Math.min( 100, Math.max( 0, pct ) );",
        "  return amount * ( 1 - safe / 100 );",
        "}",
      ].join("\n"),
    },
    "fix: clamp discount percentage (#12)",
    t0 + 10800,
  );

  return {
    name: "szz-pricing",
    headOid: fixOid,
    suspectCases: [
      {
        id: "pricing-discount",
        path: "src/price.js",
        line: 2,
        bugIntroducingOid: bugOid,
        fixOid,
        decoyOids: [formatOid],
      },
    ],
    classificationCases: [
      {
        commitOid: c1,
        path: "src/price.js",
        qualifiedName: "applyDiscount",
        expectedClass: "add",
      },
      {
        commitOid: bugOid,
        path: "src/price.js",
        qualifiedName: "applyDiscount",
        expectedClass: "behavior",
      },
      {
        commitOid: formatOid,
        path: "src/price.js",
        qualifiedName: "applyDiscount",
        expectedClass: "format",
      },
      {
        commitOid: fixOid,
        path: "src/price.js",
        qualifiedName: "applyDiscount",
        expectedClass: "behavior",
      },
    ],
    excludedCommits: [{ commitOid: formatOid, reason: "mass_format" }],
  };
}

/**
 * Build deterministic repo 2: bug -> file rename -> comment edit -> fix.
 * @param {string} repoDir
 * @returns {AnalysisGroundTruthRepo}
 */
export function buildSzzRenameChainRepo(repoDir) {
  initRepo(repoDir);
  const t0 = 1_710_100_000;

  commit(
    repoDir,
    {
      "src/clamp.js": [
        "export function clamp(val, min, max) {",
        "  if (val < min) return min;",
        "  if (val > max) return max;",
        "  return val;",
        "}",
      ].join("\n"),
    },
    "feat: add clamp",
    t0,
  );

  const bugOid = commit(
    repoDir,
    {
      "src/clamp.js": [
        "export function clamp(val, min, max) {",
        "  if (val < min) return min;",
        "  if (val >= max) return max - 1;",
        "  return val;",
        "}",
      ].join("\n"),
    },
    "feat: adjust upper bound",
    t0 + 3600,
  );

  const renameOid = commit(
    repoDir,
    {
      "src/clamp.js": null,
      "src/bounds.js": [
        "export function clamp(val, min, max) {",
        "  if (val < min) return min;",
        "  if (val >= max) return max - 1;",
        "  return val;",
        "}",
      ].join("\n"),
    },
    "refactor: rename clamp.js to bounds.js",
    t0 + 7200,
  );

  const commentOid = commit(
    repoDir,
    {
      "src/bounds.js": [
        "export function clamp(val, min, max) {",
        "  if (val < min) return min;",
        "  // check upper bound",
        "  if (val >= max) return max - 1;",
        "  return val;",
        "}",
      ].join("\n"),
    },
    "docs: add inline comment",
    t0 + 10800,
  );

  const fixOid = commit(
    repoDir,
    {
      "src/bounds.js": [
        "export function clamp(val, min, max) {",
        "  if (val < min) return min;",
        "  // check upper bound",
        "  if (val > max) return max;",
        "  return val;",
        "}",
      ].join("\n"),
    },
    "bug: off-by-one in clamp",
    t0 + 14400,
  );

  return {
    name: "szz-rename-chain",
    headOid: fixOid,
    suspectCases: [
      {
        id: "clamp-off-by-one",
        path: "src/bounds.js",
        line: 4,
        bugIntroducingOid: bugOid,
        fixOid,
        decoyOids: [renameOid, commentOid],
      },
    ],
    classificationCases: [
      {
        commitOid: renameOid,
        path: "src/bounds.js",
        qualifiedName: "clamp",
        expectedClass: "move",
      },
      {
        commitOid: commentOid,
        path: "src/bounds.js",
        qualifiedName: "clamp",
        expectedClass: "format",
      },
    ],
    excludedCommits: [],
  };
}

/**
 * Build deterministic repo 3: bug -> signature change -> fix.
 * @param {string} repoDir
 * @returns {AnalysisGroundTruthRepo}
 */
export function buildSzzSignatureRepo(repoDir) {
  initRepo(repoDir);
  const t0 = 1_710_200_000;

  commit(
    repoDir,
    {
      "src/parser.js": [
        "export function parseCount(input) {",
        "  if (input == null) return 0;",
        "  return Number.parseInt(input, 10);",
        "}",
      ].join("\n"),
    },
    "feat: initial parser",
    t0,
  );

  const bugOid = commit(
    repoDir,
    {
      "src/parser.js": [
        "export function parseCount(input) {",
        "  if (input == null) return 0;",
        "  return Number.parseInt(input, 8);",
        "}",
      ].join("\n"),
    },
    "feat: parse octal counts",
    t0 + 3600,
  );

  const sigOid = commit(
    repoDir,
    {
      "src/parser.js": [
        "export function parseCount(input, fallback = 0) {",
        "  if (input == null) return 0;",
        "  return Number.parseInt(input, 8);",
        "}",
      ].join("\n"),
    },
    "feat: add optional fallback parameter",
    t0 + 7200,
  );

  const fixOid = commit(
    repoDir,
    {
      "src/parser.js": [
        "export function parseCount(input, fallback = 0) {",
        "  if (input == null) return 0;",
        "  return Number.parseInt(input, 10);",
        "}",
      ].join("\n"),
    },
    "regression: parse base-10 in parseCount",
    t0 + 10800,
  );

  return {
    name: "szz-signature-decoy",
    headOid: fixOid,
    suspectCases: [
      {
        id: "parser-null-guard",
        path: "src/parser.js",
        line: 3,
        bugIntroducingOid: bugOid,
        fixOid,
        decoyOids: [sigOid],
      },
    ],
    classificationCases: [
      {
        commitOid: sigOid,
        path: "src/parser.js",
        qualifiedName: "parseCount",
        expectedClass: "signature",
      },
    ],
    excludedCommits: [],
  };
}

export const ANALYSIS_BUILDERS = {
  "szz-pricing": buildSzzPricingRepo,
  "szz-rename-chain": buildSzzRenameChainRepo,
  "szz-signature-decoy": buildSzzSignatureRepo,
};
