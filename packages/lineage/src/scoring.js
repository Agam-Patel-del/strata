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
 * @property {number[]} sketch
 * @property {number} tokenCount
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
 * Extract the enclosing parent context from a symbol's qualified name.
 * @param {string} qualifiedName
 * @returns {string}
 */
export function parentContext(qualifiedName) {
  if (qualifiedName.startsWith("<anon@")) {
    const match = qualifiedName.match(/^<anon@(.+):\d+>$/);
    if (!match || match[1] === "<module>") return "";
    return match[1];
  }
  const lastDot = qualifiedName.lastIndexOf(".");
  return lastDot === -1 ? "" : qualifiedName.slice(0, lastDot);
}

/**
 * Extract the unqualified base symbol name from a qualified name.
 * @param {string} qualifiedName
 * @returns {string}
 */
export function baseName(qualifiedName) {
  if (qualifiedName.startsWith("<anon@")) return qualifiedName;
  const lastDot = qualifiedName.lastIndexOf(".");
  return lastDot === -1 ? qualifiedName : qualifiedName.slice(lastDot + 1);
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
 * Compute a deterministic hash of all configuration values that affect lineage output.
 * @param {import("@strata/core/config").StrataConfig} config
 * @returns {string}
 */
export function computeLineageConfigHash(config) {
  const payload = JSON.stringify({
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
