// @ts-check

import { up as initialSchema } from "./001-initial-schema.js";
import { up as lineageStateSchema } from "./002-lineage-state.js";
import { up as analysisTablesSchema } from "./003-analysis-tables.js";
import { up as incrementalIndexes } from "./004-incremental-analysis.js";
import { up as lookupIndexes } from "./005-lookup-indexes.js";
import { up as importGraph } from "./006-import-graph.js";
import { up as issueIndexes } from "./007-issue-indexes.js";
import { up as bodyNormalizedHash } from "./008-body-normalized-hash.js";
import { up as identifierHashes } from "./009-identifier-hashes.js";
import { up as symbolsClosedIndex } from "./010-symbols-closed-index.js";

/**
 * @typedef {{ version: number, name: string, up: (db: import("better-sqlite3").Database) => void }} Migration
 */

/** @type {Migration[]} */
export const migrations = [
  { version: 1, name: "initial-schema", up: initialSchema },
  { version: 2, name: "lineage-state", up: lineageStateSchema },
  { version: 3, name: "analysis-tables", up: analysisTablesSchema },
  { version: 4, name: "incremental-analysis", up: incrementalIndexes },
  { version: 5, name: "lookup-indexes", up: lookupIndexes },
  { version: 6, name: "import-graph", up: importGraph },
  { version: 7, name: "issue-indexes", up: issueIndexes },
  { version: 8, name: "body-normalized-hash", up: bodyNormalizedHash },
  { version: 9, name: "identifier-hashes", up: identifierHashes },
  { version: 10, name: "symbols-closed-index", up: symbolsClosedIndex },
];
