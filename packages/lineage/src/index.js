// @ts-check

export { buildLineage } from "./builder.js";
export { matchCommit } from "./matcher.js";
export {
  getLineageStats,
  getSymbolHistory,
  getSymbolsAtCommit,
  resolveSymbolAtLocation,
} from "./queries.js";
export {
  baseName,
  computeLineageConfigHash,
  decodeSketch,
  encodeSketch,
  estimateContainment,
  estimateMinhashJaccard,
  parentContext,
  positionProximity,
  scoreSymbolPair,
  signatureSimilarity,
  splitIdentifierTokens,
} from "./scoring.js";
