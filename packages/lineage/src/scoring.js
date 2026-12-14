// @ts-check

import { createHash } from "node:crypto";
import { EXTRACTOR_VERSION } from "@strata/core";

export const SKETCH_LENGTH = 64;

/**
 * @typedef {object} SymbolSnapshot
 * @property {string} qualifiedName
 * @property {string} kind
 * @property {number} startLine
 * @property {number} endLine
 * @property {string} signatureHash
 * @property {string} bodyHash
 * @property {string} normalizedHash
 * @property {string} [bodyNormalizedHash] absent in parse results cached before it
 * @property {string} [exactTokenHash]
 * @property {string} [alphaHash]
 * @property {number[]} sketch
 * @property {number} tokenCount
 * @property {string[]} [aliases] other names bound to the same function in one
 *   statement (`a.old = a.new = function () {}`: `a.new` has alias `a.old`)
 * @property {string} [refs] distinct identifiers the symbol uses (extractor 10+),
 *   joined with NUL as loaded by the builder
 */

/**
 * @typedef {SymbolSnapshot & { symbolId: number, versionId: number, path: string }} ActiveSymbol
 */

/**
 * @typedef {object} ScoreBreakdown
 * @property {number} score
 * @property {number} bodySimilarity
 * @property {number} signatureSimilarity
 * @property {number} positionProximity
 * @property {number} parentContextMatch
 */

/**
 * Encode a 64-element MinHash sketch as a compact little-endian buffer.
 * @param {number[]} sketch
 * @returns {Buffer}
 */
export function encodeSketch(sketch) {
  const buffer = Buffer.allocUnsafe(sketch.length * 4);
  for (let index = 0; index < sketch.length; index += 1) {
    buffer.writeUInt32LE((sketch[index] ?? 0) >>> 0, index * 4);
  }
  return buffer;
}

/**
 * Decode a compact little-endian buffer back into a MinHash sketch array.
 * @param {Buffer} buffer
 * @returns {number[]}
 */
export function decodeSketch(buffer) {
  const count = Math.floor(buffer.length / 4);
  const sketch = new Array(count);
  for (let index = 0; index < count; index += 1) {
    sketch[index] = buffer.readUInt32LE(index * 4);
  }
  return sketch;
}

/**
 * Estimate Jaccard similarity between two MinHash sketches.
 * @param {number[]} sketchA
 * @param {number[]} sketchB
 * @returns {number}
 */
export function estimateMinhashJaccard(sketchA, sketchB) {
  const length = Math.min(sketchA.length, sketchB.length);
  if (length === 0) return 0;
  let matches = 0;
  for (let index = 0; index < length; index += 1) {
    if (sketchA[index] === sketchB[index]) matches += 1;
  }
  return matches / length;
}

/**
 * Estimate set containment |inner ∩ outer| / |inner| from MinHash sketches and token counts.
 * @param {number[]} sketchInner
 * @param {number} tokensInner
 * @param {number[]} sketchOuter
 * @param {number} tokensOuter
 * @returns {{ jaccard: number, containment: number }}
 */
export function estimateContainment(
  sketchInner,
  tokensInner,
  sketchOuter,
  tokensOuter,
) {
  const jaccard = estimateMinhashJaccard(sketchInner, sketchOuter);
  if (tokensInner <= 0 || tokensOuter <= 0) {
    return { jaccard, containment: 0 };
  }
  const estimatedIntersection =
    (jaccard * (tokensInner + tokensOuter)) / (1 + jaccard);
  const containment = Math.min(
    1,
    Math.max(0, estimatedIntersection / tokensInner),
  );
  return { jaccard, containment };
}

/**
 * Index of the dot that separates a qualified name's last segment, or -1. Dots inside
 * brackets (`<anon@a.b:1>`, `it("uses a.b")`) or quoted strings are not separators.
 * @param {string} qualifiedName
 */
function lastSeparator(qualifiedName) {
  let depth = 0;
  let quoted = false;
  let last = -1;
  for (let i = 0; i < qualifiedName.length; i += 1) {
    const ch = qualifiedName[i];
    if (quoted) {
      if (ch === "\\") i += 1;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === "(" || ch === "[" || ch === "<") depth += 1;
    else if (ch === ")" || ch === "]" || ch === ">")
      depth = Math.max(0, depth - 1);
    else if (ch === "." && depth === 0) last = i;
  }
  return last;
}

/**
 * Extract the enclosing parent context from a symbol's qualified name.
 * @param {string} qualifiedName
 * @returns {string}
 */
export function parentContext(qualifiedName) {
  const sep = lastSeparator(qualifiedName);
  if (sep === -1 && qualifiedName.startsWith("<anon@")) {
    const match = qualifiedName.match(/^<anon@(.+):\d+>$/);
    if (!match || match[1] === "<module>") return "";
    return match[1];
  }
  return sep === -1 ? "" : qualifiedName.slice(0, sep);
}

/**
 * The identifier a symbol declares, or null when it declares none: anonymous
 * functions (`<anon@...>`) and callbacks named after a call (`it("parses")`).
 * A lineage edge is a rename only when this changes; a new qualified name caused by a
 * renamed parent or a shifted position is not a rename.
 * @param {string} qualifiedName
 * @returns {string|null}
 */
export function declaredName(qualifiedName) {
  const base = baseName(qualifiedName);
  if (base.startsWith("<anon@")) return null;
  if (/\("(?:[^"\\]|\\.)*"\)(?:#\d+)?$/.test(base)) return null;
  return base;
}

/**
 * Extract the unqualified base symbol name from a qualified name.
 * @param {string} qualifiedName
 * @returns {string}
 */
export function baseName(qualifiedName) {
  const sep = lastSeparator(qualifiedName);
  return sep === -1 ? qualifiedName : qualifiedName.slice(sep + 1);
}

/**
 * Split an identifier into normalized lowercase subtokens for name similarity.
 * @param {string} name
 * @returns {string[]}
 */
export function splitIdentifierTokens(name) {
  const spaced = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .toLowerCase();
  return spaced ? spaced.split(/\s+/) : [];
}

/**
 * Score signature similarity using exact signature hash and identifier subtoken overlap.
 * @param {SymbolSnapshot} oldSymbol
 * @param {SymbolSnapshot} newSymbol
 * @returns {number}
 */
export function signatureSimilarity(oldSymbol, newSymbol) {
  if (
    oldSymbol.signatureHash &&
    newSymbol.signatureHash &&
    oldSymbol.signatureHash === newSymbol.signatureHash
  ) {
    return 1;
  }
  const oldBase = baseName(oldSymbol.qualifiedName);
  const newBase = baseName(newSymbol.qualifiedName);
  if (oldBase && oldBase === newBase && !oldBase.startsWith("<anon@")) {
    return 0.6;
  }
  const oldTokens = new Set(splitIdentifierTokens(oldBase));
  const newTokens = new Set(splitIdentifierTokens(newBase));
  if (oldTokens.size === 0 || newTokens.size === 0) return 0;
  let intersection = 0;
  for (const token of oldTokens) {
    if (newTokens.has(token)) intersection += 1;
  }
  const union = oldTokens.size + newTokens.size - intersection;
  return union > 0 ? 0.5 * (intersection / union) : 0;
}

/**
 * Score relative line-position proximity within a file.
 * @param {SymbolSnapshot} oldSymbol
 * @param {SymbolSnapshot} newSymbol
 * @param {number} oldMaxLine
 * @param {number} newMaxLine
 * @returns {number}
 */
export function positionProximity(
  oldSymbol,
  newSymbol,
  oldMaxLine,
  newMaxLine,
) {
  const span = Math.max(oldMaxLine, newMaxLine, 50);
  const delta = Math.abs(oldSymbol.startLine - newSymbol.startLine);
  return Math.max(0, 1 - delta / span);
}

/**
 * Compute the weighted similarity score and component breakdown for a symbol pair.
 * @param {SymbolSnapshot} oldSymbol
 * @param {SymbolSnapshot} newSymbol
 * @param {import("@strata/core/config").StrataConfig["lineage"]["weights"]} weights
 * @param {{ crossFile?: boolean, oldMaxLine?: number, newMaxLine?: number }} [options]
 * @returns {ScoreBreakdown}
 */
export function scoreSymbolPair(oldSymbol, newSymbol, weights, options = {}) {
  let bodySimilarity;
  if (
    oldSymbol.bodyHash &&
    newSymbol.bodyHash &&
    oldSymbol.bodyHash === newSymbol.bodyHash
  ) {
    bodySimilarity = 1;
  } else if (
    oldSymbol.normalizedHash &&
    newSymbol.normalizedHash &&
    oldSymbol.normalizedHash === newSymbol.normalizedHash
  ) {
    bodySimilarity = 0.95;
  } else {
    bodySimilarity = estimateMinhashJaccard(oldSymbol.sketch, newSymbol.sketch);
  }

  const sigSim = signatureSimilarity(oldSymbol, newSymbol);
  const parentMatch =
    parentContext(oldSymbol.qualifiedName) ===
    parentContext(newSymbol.qualifiedName)
      ? 1
      : 0;

  if (options.crossFile) {
    const activeWeight = weights.body + weights.signature + weights.context;
    const score =
      activeWeight > 0
        ? (weights.body * bodySimilarity +
            weights.signature * sigSim +
            weights.context * parentMatch) /
          activeWeight
        : 0;
    return {
      score,
      bodySimilarity,
      signatureSimilarity: sigSim,
      positionProximity: 0,
      parentContextMatch: parentMatch,
    };
  }

  const posProx = positionProximity(
    oldSymbol,
    newSymbol,
    options.oldMaxLine ?? 1,
    options.newMaxLine ?? 1,
  );
  const totalWeight =
    weights.body + weights.signature + weights.position + weights.context;
  const score =
    totalWeight > 0
      ? (weights.body * bodySimilarity +
          weights.signature * sigSim +
          weights.position * posProx +
          weights.context * parentMatch) /
        totalWeight
      : 0;

  return {
    score,
    bodySimilarity,
    signatureSimilarity: sigSim,
    positionProximity: posProx,
    parentContextMatch: parentMatch,
  };
}

/**
 * Version of the matching rules. Bump when the matcher would produce different edges
 * for the same symbols, so existing indexes rebuild their lineage.
 * 2: an edge is `renamed` only when the declared name changes (see declaredName).
 * 3: split/merge pieces must not be nested in the successor, their code must have
 *    left the source (arrived in the target), and they must cover half of a deleted
 *    (added) symbol.
 * 4: one new symbol with the identical body of 2+ deleted symbols in other files is
 *    a cross-file merge of all of them.
 * 5: a new symbol whose aliases include an unmatched old name is that symbol
 *    renamed (`a.old = a.new = function`).
 * 6: commits skipped by the symbol pass load no cached blobs (identical results
 *    whether history is indexed in one run or several).
 * 7: a deleted symbol absorbed into a grown symbol need not be smaller than it,
 *    and the grown symbol's own edge is a merge unless it is a rename or move
 *    (in-file and cross-file).
 * 8: an in-file merge source whose containment ties between targets (small
 *    symbols saturate at 1.00) goes to the target with the higher pair score.
 */
export const MATCHER_VERSION = 8;

/**
 * Compute a deterministic hash of all configuration values that affect lineage output.
 * @param {import("@strata/core/config").StrataConfig} config
 * @returns {string}
 */
export function computeLineageConfigHash(config) {
  const payload = JSON.stringify({
    matcherVersion: MATCHER_VERSION,
    extractorVersion: EXTRACTOR_VERSION,
    history: {
      mode: config.history.mode,
      renameThreshold: config.history.renameThreshold,
    },
    limits: {
      maxFilesPerCommitForSymbols: config.limits.maxFilesPerCommitForSymbols,
      maxCandidatePairsPerFile: config.limits.maxCandidatePairsPerFile,
    },
    lineage: {
      similarityThreshold: config.lineage.similarityThreshold,
      weights: {
        body: config.lineage.weights.body,
        signature: config.lineage.weights.signature,
        position: config.lineage.weights.position,
        context: config.lineage.weights.context,
      },
    },
    exclude: config.exclude,
  });
  return createHash("sha256").update(payload).digest("hex");
}
