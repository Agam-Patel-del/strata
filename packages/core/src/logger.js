// @ts-check

import pino from "pino";

/**
 * Create the project JSON logger with a stable service label. Logs go to stderr by
 * default, so command results on stdout stay machine-readable.
 * @param {{ level?: string, destination?: number }} [options]
 * @returns {import("pino").Logger}
 */
export function createLogger(options = {}) {
  return pino(
    {
      name: "strata",
      level: options.level ?? process.env.LOG_LEVEL ?? "info",
    },
    pino.destination({ fd: options.destination ?? 2, sync: true }),
  );
}
