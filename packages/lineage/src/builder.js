// @ts-check

import { gunzipSync } from "node:zlib";
import {
  EXTRACTOR_VERSION,
  resetDerivedData,
  runStepsCooperative,
  runStepsSync,
} from "@strata/core";
import { matchCommit } from "./matcher.js";
import { computeLineageConfigHash, decodeSketch } from "./scoring.js";

const COMMIT_CHUNK_SIZE = 500;
const FILE_CHANGE_CHUNK_SIZE = 500;
const MAX_BATCH_ROWS = 50_000;
const BLOB_CACHE_MAX_ENTRIES = 1_000;

/**
 * Bounded LRU cache for decompressed blob symbol lists.
 */
class BlobSymbolCache {
  /** @param {number} maxEntries */
  constructor(maxEntries) {
    this.maxEntries = maxEntries;
    /** @type {Map<string, import("./matcher.js").BlobLoadResult>} */
    this.map = new Map();
  }

  /**
   * @param {string} key
   * @returns {import("./matcher.js").BlobLoadResult|undefined}
   */
  get(key) {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  /**
   * @param {string} key
   * @param {import("./matcher.js").BlobLoadResult} value
   */
  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }
}

/**
 * @param {import("better-sqlite3").Database} db
 * @param {string} key
 * @returns {string|null}
 */
function getMeta(db, key) {
  const row = /** @type {{ value: string }|undefined} */ (
    db.prepare("SELECT value FROM meta WHERE key = ?").get(key)
  );
  return row?.value ?? null;
}

/**
 * Load checkpointed active symbol state from SQLite into a path-keyed map.
 * @param {import("better-sqlite3").Database} db
 * @returns {{ state: Map<string, import("./scoring.js").ActiveSymbol[]>, activeSymbols: number }}
 */
function loadCheckpointedState(db) {
  /** @type {Map<string, import("./scoring.js").ActiveSymbol[]>} */
  const state = new Map();
  const rows =
    /** @type {Array<{ symbol_id: number, version_id: number, path: string, qualified_name: string, kind: string, start_line: number, end_line: number, signature_hash: string, body_hash: string, normalized_hash: string, sketch: Buffer, token_count: number }>} */ (
      db
        .prepare(
          `
          SELECT symbol_id, version_id, path, qualified_name, kind,
                 start_line, end_line, signature_hash, body_hash,
                 normalized_hash, sketch, token_count
          FROM lineage_state
          ORDER BY path ASC, start_line ASC, qualified_name ASC, kind ASC, symbol_id ASC
        `,
        )
        .all()
    );

  for (const row of rows) {
    let list = state.get(row.path);
    if (!list) {
      list = [];
      state.set(row.path, list);
    }
    list.push({
      symbolId: row.symbol_id,
      versionId: row.version_id,
      path: row.path,
      qualifiedName: row.qualified_name,
      kind: row.kind,
      startLine: row.start_line,
      endLine: row.end_line,
      signatureHash: row.signature_hash,
      bodyHash: row.body_hash,
      normalizedHash: row.normalized_hash,
      sketch: decodeSketch(row.sketch),
      tokenCount: row.token_count,
    });
  }
  return { state, activeSymbols: rows.length };
}

/**
 * Count active symbols across all paths in `currentState`.
 * @param {Map<string, import("./scoring.js").ActiveSymbol[]>} state
 * @returns {number}
 */
function countActiveSymbols(state) {
  let count = 0;
  for (const list of state.values()) count += list.length;
  return count;
}

/**
 * Clear lineage and everything analysis derived from it (suspects, SZZ links and
 * co-change reference symbol IDs; classification and co-change checkpoints point at
 * old versions) so lineage can be rebuilt from cached blob symbols and analysis
 * recomputes against the new identities on its next run.
 * @param {import("better-sqlite3").Database} db
 */
function resetLineageTables(db) {
  resetDerivedData(db);
}

/**
 * @typedef {{ commitsProcessed: number, symbolsCreated: number, versionsCreated: number, edgesCreated: number, activeSymbols: number, issueCount: number, rebuilt: boolean, lastSeq: number }} LineageResult
 */

/**
 * Build or incrementally resume symbol identity and lineage edges across indexed commits.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number }} [options]
 * @returns {LineageResult}
 */
export function buildLineage(db, config, options = {}) {
  return runStepsSync(buildLineageSteps(db, config, options));
}

/**
 * Cooperative variant of `buildLineage`: yields to the event loop between commit
 * chunks, stops at a chunk boundary when `signal` aborts (the last committed batch
 * is the checkpoint), emits heartbeats and checks memory.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number, signal?: AbortSignal, heapLimitBytes?: number, onHeartbeat?: (info: { stage: string, processed: number, ratePerSec: number, rssMb: number }) => void }} [options]
 * @returns {Promise<LineageResult & { interrupted: boolean }>}
 */
export async function buildLineageAsync(db, config, options = {}) {
  const run = await runStepsCooperative(
    buildLineageSteps(db, config, options),
    {
      stage: "lineage",
      signal: options.signal,
      heapLimitBytes: options.heapLimitBytes,
      onHeartbeat: options.onHeartbeat,
    },
  );
  if (run.interrupted) {
    const lastSeq = Number(getMeta(db, "lineage_last_seq") ?? "0");
    return {
      commitsProcessed: 0,
      symbolsCreated: 0,
      versionsCreated: 0,
      edgesCreated: 0,
      activeSymbols: 0,
      issueCount: 0,
      rebuilt: false,
      lastSeq,
      interrupted: true,
    };
  }
  return { ...run.result, interrupted: false };
}

/**
 * The lineage pass as a generator that yields after each commit chunk.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number }} [options]
 * @returns {Generator<void, LineageResult, void>}
 */
export function* buildLineageSteps(db, config, options = {}) {
  const configHash = computeLineageConfigHash(config);
  const previousHash = getMeta(db, "lineage_config_hash");
  // Set by the symbol pass when a blob that failed transiently earlier is now
  // parsed. If lineage already went past that commit, it used preserved prior state
  // there, so rebuild from cached blobs (no re-parsing) to pick up the real symbols.
  const dirtyFromRaw = getMeta(db, "lineage_dirty_from_seq");
  const processedRaw = getMeta(db, "lineage_last_seq");
  const dirtyFromSeq = dirtyFromRaw === null ? null : Number(dirtyFromRaw);
  const dirtyRebuild =
    dirtyFromSeq !== null &&
    processedRaw !== null &&
    dirtyFromSeq <= Number(processedRaw);
  if (dirtyFromRaw !== null) {
    db.prepare("DELETE FROM meta WHERE key = 'lineage_dirty_from_seq'").run();
  }
  const shouldRebuild =
    Boolean(options.rebuild) ||
    dirtyRebuild ||
    (previousHash !== null && previousHash !== configHash);

  if (shouldRebuild) {
    resetLineageTables(db);
  }

  const lastSeqRaw = getMeta(db, "lineage_last_seq");
  let lastProcessedSeq = lastSeqRaw ? Number(lastSeqRaw) : 0;
  if (!Number.isSafeInteger(lastProcessedSeq) || lastProcessedSeq < 0) {
    lastProcessedSeq = 0;
  }

  const loaded =
    lastProcessedSeq > 0
      ? loadCheckpointedState(db)
      : {
          state:
            /** @type {Map<string, import("./scoring.js").ActiveSymbol[]>} */ (
              new Map()
            ),
          activeSymbols: 0,
        };
  const currentState = loaded.state;

  const maxSymbolRow = /** @type {{ maxId: number }} */ (
    db.prepare("SELECT COALESCE(MAX(id), 0) AS maxId FROM symbols").get()
  );
  const maxVersionRow = /** @type {{ maxId: number }} */ (
    db
      .prepare("SELECT COALESCE(MAX(id), 0) AS maxId FROM symbol_versions")
      .get()
  );
  let nextSymbolIdCounter = (maxSymbolRow.maxId ?? 0) + 1;
  let nextVersionIdCounter = (maxVersionRow.maxId ?? 0) + 1;

  const allocIds = {
    nextSymbolId: () => nextSymbolIdCounter++,
    nextVersionId: () => nextVersionIdCounter++,
  };

  const blobCache = new BlobSymbolCache(BLOB_CACHE_MAX_ENTRIES);

  const selectCommits = db.prepare(`
    SELECT oid, seq, skipped_reason
    FROM commits
    WHERE seq > ? AND (? IS NULL OR seq <= ?)
    ORDER BY seq ASC
    LIMIT ?
  `);
  const selectChanges = db.prepare(`
    SELECT path, old_path, status, similarity, old_blob, new_blob
    FROM file_changes
    WHERE commit_oid = ? AND (? IS NULL OR path > ?)
    ORDER BY path ASC
    LIMIT ?
  `);
  const selectBlob = db.prepare(`
    SELECT status, symbols_json
    FROM blob_symbols
    WHERE blob_oid = ? AND extractor_version = ?
  `);
  const selectBlobSkipIssue = db.prepare(`
    SELECT kind
    FROM index_issues INDEXED BY idx_issues_blob
    WHERE blob_oid = ? AND stage = 'symbol-index'
    ORDER BY id DESC
    LIMIT 1
  `);

  const insertSymbol = db.prepare(`
    INSERT INTO symbols (id, kind, first_commit_seq, last_commit_seq)
    VALUES (?, ?, ?, NULL)
  `);
  const closeSymbol = db.prepare(`
    UPDATE symbols SET last_commit_seq = ? WHERE id = ?
  `);
  const insertVersion = db.prepare(`
    INSERT INTO symbol_versions (
      id, symbol_id, commit_oid, commit_seq, path, qualified_name, kind,
      start_line, end_line, signature_hash, body_hash, normalized_hash,
      body_normalized_hash, exact_token_hash, alpha_hash, change_class
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `);
  const insertEdge = db.prepare(`
    INSERT OR IGNORE INTO lineage_edges (from_version, to_version, type, score, reason)
    VALUES (?, ?, ?, ?, ?)
  `);
  const upsertState = db.prepare(`
    INSERT INTO lineage_state (
      symbol_id, version_id, path, qualified_name, kind,
      start_line, end_line, signature_hash, body_hash, normalized_hash,
      sketch, token_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(symbol_id) DO UPDATE SET
      version_id = excluded.version_id,
      path = excluded.path,
      qualified_name = excluded.qualified_name,
      kind = excluded.kind,
      start_line = excluded.start_line,
      end_line = excluded.end_line,
      signature_hash = excluded.signature_hash,
      body_hash = excluded.body_hash,
      normalized_hash = excluded.normalized_hash,
      sketch = excluded.sketch,
      token_count = excluded.token_count
  `);
  const deleteState = db.prepare(`
    DELETE FROM lineage_state WHERE symbol_id = ?
  `);
  // The duplicate check is pinned to its index: statistics gathered while the table
  // was tiny make the planner scan instead, which is quadratic for a commit that
  // records an issue per file (a skipped 100,000-file commit).
  const insertIssue = db.prepare(`
    INSERT INTO index_issues (commit_oid, path, blob_oid, stage, kind, detail)
    SELECT ?, ?, ?, 'lineage', ?, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM index_issues INDEXED BY idx_issues_path
      WHERE commit_oid IS ? AND path IS ? AND blob_oid IS ?
        AND stage = 'lineage' AND kind = ? AND detail = ?
    )
  `);
  const setMeta = db.prepare(`
    INSERT INTO meta (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);

  /**
   * @param {string} blobOid
   * @param {string} _path
   * @returns {import("./matcher.js").BlobLoadResult}
   */
  const loadBlob = (blobOid, _path) => {
    const cached = blobCache.get(blobOid);
    if (cached) return cached;

    const row =
      /** @type {{ status: "ok"|"partial"|"skipped"|"failed", symbols_json: Buffer|null }|undefined} */ (
        selectBlob.get(blobOid, EXTRACTOR_VERSION)
      );
    if (!row) {
      /** @type {import("./matcher.js").BlobLoadResult} */
      const result = { status: "missing", symbols: [], skipKind: null };
      blobCache.set(blobOid, result);
      return result;
    }

    if (row.status === "ok" || row.status === "partial") {
      /** @type {import("./scoring.js").SymbolSnapshot[]} */
      const symbols = row.symbols_json
        ? JSON.parse(gunzipSync(row.symbols_json).toString("utf8"))
        : [];
      // One string per symbol instead of an array of names: cached files hold
      // thousands of symbols, and the names are read only by name evidence.
      for (const sym of symbols) {
        if (Array.isArray(sym.refs)) sym.refs = sym.refs.join("\u0000");
      }
      /** @type {import("./matcher.js").BlobLoadResult} */
      const result = { status: row.status, symbols, skipKind: null };
      blobCache.set(blobOid, result);
      return result;
    }

    let skipKind = null;
    if (row.status === "skipped") {
      const issueRow = /** @type {{ kind: string }|undefined} */ (
        selectBlobSkipIssue.get(blobOid)
      );
      skipKind = issueRow?.kind ?? null;
    }
    /** @type {import("./matcher.js").BlobLoadResult} */
    const result = { status: row.status, symbols: [], skipKind };
    blobCache.set(blobOid, result);
    return result;
  };

  let commitsProcessed = 0;
  let symbolsCreated = 0;
  let versionsCreated = 0;
  let edgesCreated = 0;

  /** @type {Array<{ seq: number, mutations: import("./matcher.js").CommitMutations }>} */
  let pendingBatch = [];
  let pendingRowCount = 0;

  const flushBatch = () => {
    if (pendingBatch.length === 0) return;
    const batch = pendingBatch;
    pendingBatch = [];
    pendingRowCount = 0;

    db.transaction(() => {
      let maxSeqInBatch = lastProcessedSeq;
      for (const entry of batch) {
        const m = entry.mutations;
        for (const sym of m.newSymbols) {
          insertSymbol.run(sym.id, sym.kind, sym.firstCommitSeq);
          symbolsCreated += 1;
        }
        for (const ver of m.newVersions) {
          insertVersion.run(
            ver.id,
            ver.symbolId,
            ver.commitOid,
            ver.commitSeq,
            ver.path,
            ver.qualifiedName,
            ver.kind,
            ver.startLine,
            ver.endLine,
            ver.signatureHash,
            ver.bodyHash,
            ver.normalizedHash,
            ver.bodyNormalizedHash,
            ver.exactTokenHash,
            ver.alphaHash,
          );
          versionsCreated += 1;
        }
        for (const edge of m.newEdges) {
          const info = insertEdge.run(
            edge.fromVersion,
            edge.toVersion,
            edge.type,
            edge.score,
            edge.reason,
          );
          edgesCreated += info.changes;
        }
        for (const closed of m.closedSymbols) {
          closeSymbol.run(closed.lastCommitSeq, closed.symbolId);
        }
        for (const upsert of m.stateUpserts) {
          upsertState.run(
            upsert.symbolId,
            upsert.versionId,
            upsert.path,
            upsert.qualifiedName,
            upsert.kind,
            upsert.startLine,
            upsert.endLine,
            upsert.signatureHash,
            upsert.bodyHash,
            upsert.normalizedHash,
            upsert.encodedSketch,
            upsert.tokenCount,
          );
        }
        for (const symbolId of m.stateDeletes) {
          deleteState.run(symbolId);
        }
        for (const issue of m.issues) {
          insertIssue.run(
            issue.commitOid,
            issue.path,
            issue.blobOid,
            issue.kind,
            issue.detail,
            issue.commitOid,
            issue.path,
            issue.blobOid,
            issue.kind,
            issue.detail,
          );
        }
        if (entry.seq > maxSeqInBatch) maxSeqInBatch = entry.seq;
      }
      lastProcessedSeq = maxSeqInBatch;
      setMeta.run("lineage_last_seq", String(lastProcessedSeq));
      setMeta.run("lineage_config_hash", configHash);
    })();
  };

  const stopAfterSeq = options.stopAfterSeq ?? null;
  let cursorSeq = lastProcessedSeq;

  while (true) {
    const commitRows =
      /** @type {Array<{ oid: string, seq: number, skipped_reason: string|null }>} */ (
        selectCommits.all(
          cursorSeq,
          stopAfterSeq,
          stopAfterSeq,
          COMMIT_CHUNK_SIZE,
        )
      );
    if (commitRows.length === 0) break;

    for (const commitRow of commitRows) {
      cursorSeq = commitRow.seq;
      /** @type {import("./matcher.js").FileChangeInput[]} */
      const changes = [];
      /** @type {string|null} */
      let lastPath = null;

      while (true) {
        const changeRows =
          /** @type {Array<{ path: string, old_path: string|null, status: string, similarity: number|null, old_blob: string|null, new_blob: string|null }>} */ (
            selectChanges.all(
              commitRow.oid,
              lastPath,
              lastPath,
              FILE_CHANGE_CHUNK_SIZE,
            )
          );
        if (changeRows.length === 0) break;
        for (const row of changeRows) {
          lastPath = row.path;
          changes.push({
            path: row.path,
            oldPath: row.old_path,
            status: row.status,
            similarity: row.similarity,
            oldBlob: row.old_blob,
            newBlob: row.new_blob,
          });
        }
      }

      const mutations = matchCommit(
        {
          oid: commitRow.oid,
          seq: commitRow.seq,
          skippedReason: commitRow.skipped_reason,
        },
        changes,
        currentState,
        loadBlob,
        config,
        allocIds,
      );

      commitsProcessed += 1;
      pendingBatch.push({ seq: commitRow.seq, mutations });
      pendingRowCount +=
        mutations.newSymbols.length +
        mutations.newVersions.length +
        mutations.newEdges.length +
        mutations.closedSymbols.length +
        mutations.stateUpserts.length +
        mutations.stateDeletes.length;

      if (
        pendingBatch.length >= config.pipeline.batchCommits ||
        pendingRowCount >= MAX_BATCH_ROWS
      ) {
        flushBatch();
      }
    }
    yield;
  }

  flushBatch();
  if (previousHash !== configHash || lastSeqRaw === null) {
    setMeta.run("lineage_config_hash", configHash);
    if (lastSeqRaw === null) {
      setMeta.run("lineage_last_seq", String(lastProcessedSeq));
    }
  }

  db.pragma("optimize");
  db.pragma("analyze");

  const issueCount = /** @type {{ count: number }} */ (
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM index_issues WHERE stage = 'lineage'",
      )
      .get()
  ).count;

  return {
    commitsProcessed,
    symbolsCreated,
    versionsCreated,
    edgesCreated,
    activeSymbols: countActiveSymbols(currentState),
    issueCount,
    rebuilt: shouldRebuild,
    lastSeq: lastProcessedSeq,
  };
}
