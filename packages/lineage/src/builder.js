// @ts-check

import { gunzipSync } from "node:zlib";
import {
  collectGarbage,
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
/**
 * Estimated bytes of pending mutations before a batch is written, so a batch of
 * many large rows (long paths and names, evidence JSON) is bounded too. See
 * `estimateMutationBytes`.
 */
const MAX_BATCH_BYTES = 32 * 1_048_576;
/** Fixed cost per pending row: the object, its numbers and small strings. */
const ROW_OVERHEAD_BYTES = 128;
const BLOB_CACHE_MAX_ENTRIES = 1_000;
/**
 * Byte budget of the blob symbol cache. Entries hold a blob's decompressed symbol
 * JSON as bytes, outside the V8 heap, so the budget is the cache's real size; a hit
 * saves the SQLite read and decompression and parses again. Caching parsed symbols
 * instead kept them alive long enough to reach the old generation, and their
 * turnover (React: 70,874 blobs, 4.3 GB of JSON) let the heap grow to about four
 * times its live size: React lineage peaked at 834-897 MB with parsed entries and
 * 668 MB with bytes, about 10 s (14%) slower. The cache only saves work: lineage
 * output is the same at any size.
 */
export const BLOB_CACHE_MAX_BYTES = 64 * 1024 * 1024;
/** Cost charged for an entry with no symbols (missing, skipped, failed blobs). */
const BLOB_CACHE_ENTRY_OVERHEAD = 256;

/**
 * @typedef {{ maxBytes: number, maxEntries: number, peakBytes: number, peakEntries: number, hits: number, misses: number, evictions: number }} BlobCacheStats
 */

/**
 * A cached blob: its status and, for parsed blobs, the decompressed symbol JSON.
 * @typedef {{ status: import("./matcher.js").BlobLoadResult["status"], json: Buffer|null, skipKind: string|null }} CachedBlob
 */

/**
 * LRU cache of blobs' decompressed symbol JSON, bounded by entries and by bytes.
 * An entry larger than the whole budget is not kept.
 */
export class BlobSymbolCache {
  /**
   * @param {number} maxEntries
   * @param {number} maxBytes
   */
  constructor(maxEntries, maxBytes) {
    this.maxEntries = maxEntries;
    this.maxBytes = maxBytes;
    /** @type {Map<string, { value: CachedBlob, cost: number }>} */
    this.map = new Map();
    this.bytes = 0;
    /** @type {BlobCacheStats} */
    this.stats = {
      maxBytes,
      maxEntries,
      peakBytes: 0,
      peakEntries: 0,
      hits: 0,
      misses: 0,
      evictions: 0,
    };
  }

  /**
   * @param {string} key
   * @returns {CachedBlob|undefined}
   */
  get(key) {
    const entry = this.map.get(key);
    if (entry === undefined) {
      this.stats.misses += 1;
      return undefined;
    }
    this.stats.hits += 1;
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  /**
   * @param {string} key
   * @param {CachedBlob} value
   * @param {number} sizeBytes decompressed size of the entry's symbol JSON
   */
  set(key, value, sizeBytes) {
    const existing = this.map.get(key);
    if (existing) {
      this.map.delete(key);
      this.bytes -= existing.cost;
    }
    const cost = BLOB_CACHE_ENTRY_OVERHEAD + sizeBytes;
    if (cost > this.maxBytes) return;
    this.map.set(key, { value, cost });
    this.bytes += cost;
    while (this.map.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      const evicted = /** @type {{ cost: number }} */ (
        this.map.get(oldest.value)
      );
      this.map.delete(oldest.value);
      this.bytes -= evicted.cost;
      this.stats.evictions += 1;
    }
    if (this.bytes > this.stats.peakBytes) this.stats.peakBytes = this.bytes;
    if (this.map.size > this.stats.peakEntries) {
      this.stats.peakEntries = this.map.size;
    }
  }

  /** Drop every entry (memory relief); counted as evictions. */
  clear() {
    this.stats.evictions += this.map.size;
    this.map.clear();
    this.bytes = 0;
  }
}

/**
 * Parse a cached blob's symbols. Each call returns new objects, so the matcher
 * never shares symbols between loads.
 * @param {CachedBlob} cached
 * @returns {import("./matcher.js").BlobLoadResult}
 */
function toLoadResult(cached) {
  if (cached.json === null) {
    return { status: cached.status, symbols: [], skipKind: cached.skipKind };
  }
  /** @type {import("./scoring.js").SymbolSnapshot[]} */
  const symbols = JSON.parse(cached.json.toString("utf8"));
  // One string per symbol instead of an array of names: files hold thousands of
  // symbols, and the names are read only by name evidence.
  for (const sym of symbols) {
    if (Array.isArray(sym.refs)) sym.refs = sym.refs.join("\u0000");
  }
  return { status: cached.status, symbols, skipKind: cached.skipKind };
}

/**
 * Memory lineage itself holds: the V8 heap in use (live objects and garbage not
 * yet collected) and buffers outside it. RSS is not used because it includes
 * memory earlier stages in the same process (parse workers) left retained.
 */
function lineageMemoryBytes() {
  const usage = process.memoryUsage();
  return usage.heapUsed + usage.arrayBuffers;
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
 * @typedef {{ symbol_id: number, version_id: number, path: string, qualified_name: string, kind: string, start_line: number, end_line: number, signature_hash: string, body_hash: string, normalized_hash: string, sketch: Buffer, token_count: number }} StateRow
 */

/**
 * The active symbol state by path, read from the checkpoint (`lineage_state`) the
 * first time a path is used. The matcher only reads, replaces and removes the
 * paths a commit changes, so an incremental run loads those paths instead of the
 * whole state (React: 361 of 3,981 paths for 100 commits; loading all took 0.7 s
 * of a 1.5 s pass). A path once read, set or deleted is held in memory from then
 * on; the rows of other paths are exactly the checkpoint, since a written batch
 * only changes rows of paths this run touched. Lists keep the order a full load
 * gave them (start line, qualified name, kind, symbol ID).
 * @extends {Map<string, import("./scoring.js").ActiveSymbol[]>}
 */
export class CheckpointedState extends Map {
  /**
   * @param {((path: string) => StateRow[])|null} loadPath reads one path's rows;
   *   null when the checkpoint is empty (a run from the first commit)
   */
  constructor(loadPath) {
    super();
    this.loadPath = loadPath;
    /** @type {Set<string>} paths read from the checkpoint or changed in memory */
    this.touched = new Set();
    this.pathsLoaded = 0;
  }

  /** @param {string} path */
  get(path) {
    if (this.loadPath !== null && !this.touched.has(path)) {
      this.touched.add(path);
      this.pathsLoaded += 1;
      const rows = this.loadPath(path);
      if (rows.length > 0) super.set(path, rows.map(toActiveSymbol));
    }
    return super.get(path);
  }

  /**
   * @param {string} path
   * @param {import("./scoring.js").ActiveSymbol[]} symbols
   */
  set(path, symbols) {
    this.touched?.add(path);
    return super.set(path, symbols);
  }

  /** @param {string} path */
  delete(path) {
    this.touched.add(path);
    return super.delete(path);
  }
}

/**
 * Symbols held in memory across the paths of `state`.
 * @param {Map<string, import("./scoring.js").ActiveSymbol[]>} state
 */
function countStateSymbols(state) {
  let count = 0;
  for (const list of state.values()) count += list.length;
  return count;
}

/**
 * @param {StateRow} row
 * @returns {import("./scoring.js").ActiveSymbol}
 */
function toActiveSymbol(row) {
  return {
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
  };
}

/**
 * Upper-bound estimate of the memory a commit's mutations hold until written:
 * a fixed cost per row plus its variable strings and buffers (a string counted
 * at two bytes a character; most are one-byte strings shared with the snapshot).
 * @param {import("./matcher.js").CommitMutations} m
 */
export function estimateMutationBytes(m) {
  let bytes =
    ROW_OVERHEAD_BYTES *
    (m.newSymbols.length +
      m.closedSymbols.length +
      m.newVersions.length +
      m.newEdges.length +
      m.stateUpserts.length +
      m.stateDeletes.length +
      m.issues.length);
  let chars = 0;
  for (const v of m.newVersions) {
    chars +=
      v.commitOid.length +
      v.path.length +
      v.qualifiedName.length +
      v.signatureHash.length +
      v.bodyHash.length +
      v.normalizedHash.length +
      (v.bodyNormalizedHash?.length ?? 0) +
      (v.exactTokenHash?.length ?? 0) +
      (v.alphaHash?.length ?? 0);
  }
  for (const e of m.newEdges) chars += e.type.length + e.reason.length;
  for (const u of m.stateUpserts) {
    chars +=
      u.path.length +
      u.qualifiedName.length +
      u.signatureHash.length +
      u.bodyHash.length +
      u.normalizedHash.length;
    bytes += u.encodedSketch.length;
  }
  for (const i of m.issues) {
    chars += i.commitOid.length + i.path.length + i.detail.length;
  }
  return bytes + 2 * chars;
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
 * @typedef {{ commitsProcessed: number, symbolsCreated: number, versionsCreated: number, edgesCreated: number, statePathsLoaded: number, stateSymbolsInMemory: number, issueCount: number, rebuilt: boolean, lastSeq: number, blobCache: BlobCacheStats|null, writeBatchPeakBytes: number|null, memoryReliefs: number|null }} LineageResult
 */

/**
 * Build or incrementally resume symbol identity and lineage edges across indexed commits.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number, blobCacheBytes?: number, writeBatchBytes?: number, memoryBudgetBytes?: number, memoryUsage?: () => number }} [options]
 * @returns {LineageResult}
 */
export function buildLineage(db, config, options = {}) {
  const result = runStepsSync(buildLineageSteps(db, config, options));
  // The run's state is garbage now; collect it before later stages build on the
  // heap limit it left (see collectGarbage).
  collectGarbage();
  return result;
}

/**
 * Cooperative variant of `buildLineage`: yields to the event loop between commit
 * chunks, stops at a chunk boundary when `signal` aborts (the last committed batch
 * is the checkpoint), emits heartbeats and checks memory.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number, blobCacheBytes?: number, writeBatchBytes?: number, memoryBudgetBytes?: number, memoryUsage?: () => number, signal?: AbortSignal, heapLimitBytes?: number, onHeartbeat?: (info: { stage: string, processed: number, ratePerSec: number, rssMb: number }) => void }} [options]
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
  collectGarbage();
  if (run.interrupted) {
    const lastSeq = Number(getMeta(db, "lineage_last_seq") ?? "0");
    return {
      commitsProcessed: 0,
      symbolsCreated: 0,
      versionsCreated: 0,
      edgesCreated: 0,
      statePathsLoaded: 0,
      stateSymbolsInMemory: 0,
      issueCount: 0,
      rebuilt: false,
      lastSeq,
      blobCache: null,
      writeBatchPeakBytes: null,
      memoryReliefs: null,
      interrupted: true,
    };
  }
  return { ...run.result, interrupted: false };
}

/**
 * The lineage pass as a generator that yields after each commit chunk.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number, blobCacheBytes?: number, writeBatchBytes?: number, memoryBudgetBytes?: number, memoryUsage?: () => number }} [options]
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

  const selectStatePath = db.prepare(`
    SELECT symbol_id, version_id, path, qualified_name, kind,
           start_line, end_line, signature_hash, body_hash,
           normalized_hash, sketch, token_count
    FROM lineage_state
    WHERE path = ?
    ORDER BY start_line ASC, qualified_name ASC, kind ASC, symbol_id ASC
  `);
  const currentState = new CheckpointedState(
    lastProcessedSeq > 0
      ? (path) => /** @type {StateRow[]} */ (selectStatePath.all(path))
      : null,
  );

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

  const blobCache = new BlobSymbolCache(
    BLOB_CACHE_MAX_ENTRIES,
    options.blobCacheBytes ?? BLOB_CACHE_MAX_BYTES,
  );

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
    if (cached) return toLoadResult(cached);

    const row =
      /** @type {{ status: "ok"|"partial"|"skipped"|"failed", symbols_json: Buffer|null }|undefined} */ (
        selectBlob.get(blobOid, EXTRACTOR_VERSION)
      );
    /** @type {CachedBlob} */
    let entry;
    if (!row) {
      entry = { status: "missing", json: null, skipKind: null };
    } else if (row.status === "ok" || row.status === "partial") {
      entry = {
        status: row.status,
        json: row.symbols_json ? gunzipSync(row.symbols_json) : null,
        skipKind: null,
      };
    } else {
      let skipKind = null;
      if (row.status === "skipped") {
        const issueRow = /** @type {{ kind: string }|undefined} */ (
          selectBlobSkipIssue.get(blobOid)
        );
        skipKind = issueRow?.kind ?? null;
      }
      entry = { status: row.status, json: null, skipKind };
    }
    blobCache.set(blobOid, entry, entry.json?.length ?? 0);
    return toLoadResult(entry);
  };

  let commitsProcessed = 0;
  let symbolsCreated = 0;
  let versionsCreated = 0;
  let edgesCreated = 0;

  /** @type {Array<{ seq: number, mutations: import("./matcher.js").CommitMutations }>} */
  let pendingBatch = [];
  let pendingRowCount = 0;
  let pendingBytes = 0;
  let peakPendingBytes = 0;

  const flushBatch = () => {
    if (pendingBatch.length === 0) return;
    const batch = pendingBatch;
    pendingBatch = [];
    pendingRowCount = 0;
    pendingBytes = 0;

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

  // Flush and release on a bound: when the memory lineage holds passes the
  // budget, write the pending batch and empty the blob cache, so what stays is
  // the active symbol state and the commit being matched. Neither changes the
  // output. Usage includes garbage not yet collected, so relief can come early;
  // with nothing pending and an empty cache there is nothing to release.
  const memoryBudgetBytes =
    options.memoryBudgetBytes ?? config.limits.memoryBudgetMb * 1_048_576;
  const memoryUsage = options.memoryUsage ?? lineageMemoryBytes;
  let memoryReliefs = 0;
  const relieveMemoryIfOverBudget = () => {
    if (pendingBatch.length === 0 && blobCache.map.size === 0) return;
    if (memoryUsage() <= memoryBudgetBytes) return;
    flushBatch();
    blobCache.clear();
    memoryReliefs += 1;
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
      pendingBytes += estimateMutationBytes(mutations);
      if (pendingBytes > peakPendingBytes) peakPendingBytes = pendingBytes;

      if (
        pendingBatch.length >= config.pipeline.batchCommits ||
        pendingRowCount >= MAX_BATCH_ROWS ||
        pendingBytes >= (options.writeBatchBytes ?? MAX_BATCH_BYTES)
      ) {
        flushBatch();
      }
      // About 3 us per check.
      relieveMemoryIfOverBudget();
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
    // Size of the in-memory state: the paths this run read from the checkpoint
    // and the symbols held for the paths it touched.
    statePathsLoaded: currentState.pathsLoaded,
    stateSymbolsInMemory: countStateSymbols(currentState),
    issueCount,
    rebuilt: shouldRebuild,
    lastSeq: lastProcessedSeq,
    blobCache: { ...blobCache.stats },
    // Estimated bytes (see estimateMutationBytes); MAX_BATCH_BYTES bounds it.
    writeBatchPeakBytes: peakPendingBytes,
    // Times the memory budget made lineage flush early and empty its cache.
    memoryReliefs,
  };
}
