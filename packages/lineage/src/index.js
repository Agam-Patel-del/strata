// @ts-check

export {
  buildLineage,
  buildLineageAsync,
  buildLineageSteps,
} from "./builder.js";
export { matchCommit } from "./matcher.js";
export {
  getLineageStats,
  getSymbolHistory,
  getSymbolIssueSummary,
  getSymbolHistoryPage,
  parseHistoryCursor,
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
