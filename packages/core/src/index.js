// @ts-check

export { parseConfig, configSchema } from "./config/index.js";
export {
  migrateDatabase,
  openDatabase,
  openReadOnlyDatabase,
  resetDerivedData,
  resetHistoryIndex,
} from "./db/index.js";
export { createLogger } from "./logger.js";
export {
  getIndexStatus,
  indexRepository,
  resolveCommit,
} from "./git/history.js";
export {
  collectGarbage,
  COLLECT_GARBAGE_MIN_HEAP_BYTES,
  createHeartbeatMonitor,
  createMemoryGuard,
  createSignalCoordinator,
  runStepsCooperative,
  runStepsSync,
  ResumablePipelineError,
} from "./pipeline/runtime.js";
export {
  EXTRACTOR_VERSION,
  indexSymbols,
  isExcluded,
  languageForPath,
} from "./parse/index.js";

export { collectWithBudget, createQueryBudget } from "./query/budget.js";
export {
  listRegisteredRepos,
  registerRepo,
  registryPath,
  repoIdForPath,
  strataHome,
  unregisterRepo,
} from "./registry.js";
