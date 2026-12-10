// @ts-check

import pino from "pino";

/**
 * Create the project JSON logger with a stable service label.
 * @param {{ level?: string }} [options]
 * @returns {import("pino").Logger}
 */
export function createLogger(options = {}) {
  return pino({
    name: "strata",
    level: options.level ?? process.env.LOG_LEVEL ?? "info",
  });
}
