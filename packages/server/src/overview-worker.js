// @ts-check

// Computes the repository overview on its own read-only connection, so the
// server's main thread keeps answering other requests meanwhile.
import { parentPort, workerData } from "node:worker_threads";
import { openReadOnlyDatabase } from "@strata/core";
import { computeOverview } from "./overview.js";

const db = openReadOnlyDatabase(
  /** @type {{ dbPath: string }} */ (workerData).dbPath,
);
try {
  parentPort?.postMessage(computeOverview(db));
} finally {
  db.close();
}
