// @ts-check

import { createHash } from "node:crypto";
import {
  collectWithBudget,
  createQueryBudget,
  runStepsSync,
} from "@strata/core";

const COMMIT_CHUNK_SIZE = 500;
const MAX_PAIR_BUFFER = 20_000;
const FILE_ID_CACHE_MAX = 5_000;

/**
 * Bounded LRU cache mapping file paths to integer file IDs.
 */
class FileIdCache {
  /** @param {number} maxEntries */
  constructor(maxEntries) {
    this.maxEntries = maxEntries;
    /** @type {Map<string, number>} */
    this.map = new Map();
  }

  /**
   * @param {string} path
   * @returns {number|undefined}
   */
  get(path) {
    const val = this.map.get(path);
    if (val === undefined) return undefined;
    this.map.delete(path);
    this.map.set(path, val);
    return val;
  }

  /**
   * @param {string} path
   * @param {number} id
   */
  set(path, id) {
    if (this.map.has(path)) this.map.delete(path);
    this.map.set(path, id);
    if (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }
}

/**
 * Compute deterministic config hash for co-change mining settings.
 * @param {import("@strata/core/config").StrataConfig} config
 * @returns {string}
 */
function computeCochangeConfigHash(config) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        maxFilesPerCommitForCochange:
          config.limits.maxFilesPerCommitForCochange,
        cochangeMaxSymbolsPerCommit:
          config.analysis.cochangeMaxSymbolsPerCommit,
        recencyHalfLifeDays: config.cochange.recencyHalfLifeDays,
        minSupport: config.cochange.minSupport,
        // 2: decayed support stored as a log2 sum against a fixed anchor.
        // 3: sums are a left fold in commit order (bit-identical for any run split).
        decayFormula: 3,
      }),
    )
    .digest("hex");
}

/**
 * Determine whether a commit is a mass format/rename/move commit that should be excluded from co-change.
 * @param {Array<{ status: string, similarity: number|null }>} fileChanges
 * @param {Array<{ change_class: string|null }>} symbolVersions
 * @returns {boolean}
 */
export function isMassFormatOrRenameCommit(fileChanges, symbolVersions) {
  if (symbolVersions.length >= 3) {
    const nonFormatRename = symbolVersions.some(
      (sv) =>
        sv.change_class !== "format" &&
        sv.change_class !== "rename" &&
        sv.change_class !== "move",
    );
    if (!nonFormatRename) {
      return true;
    }
  }

  if (fileChanges.length >= 5) {
    const allPureRenames = fileChanges.every(
      (fc) => fc.status === "R" && (fc.similarity ?? 0) === 100,
    );
    if (allPureRenames) {
      return true;
    }
  }

  return false;
}

/**
 * Stream commits in seq order and aggregate symbol-level and file-level co-change into SQLite.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number }} [options]
 * @returns {{ commitsProcessed: number, excludedTooManyFiles: number, excludedMassChange: number, symbolPairs: number, filePairs: number, lastSeq: number }}
 */
export function mineCochange(db, config, options = {}) {
  return runStepsSync(mineCochangeSteps(db, config, options));
}

/**
 * `mineCochange` as a generator that yields after each commit chunk. Pair counts are
 * only durable at `flushBatch`; an aborted run redoes commits after that checkpoint.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number }} [options]
 * @returns {Generator<void, ReturnType<typeof mineCochange>, void>}
 */
export function* mineCochangeSteps(db, config, options = {}) {
  const configHash = computeCochangeConfigHash(config);
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );

  const prevHash = /** @type {{ value: string }|undefined} */ (
    getMeta.get("analysis_cochange_config_hash")
  )?.value;
  const shouldRebuild =
    Boolean(options.rebuild) ||
    (prevHash !== undefined && prevHash !== configHash);

  if (shouldRebuild) {
    db.transaction(() => {
      db.prepare("DELETE FROM cochange").run();
      db.prepare("DELETE FROM cochange_pairs").run();
      db.prepare("DELETE FROM cochange_counts").run();
      db.prepare(
        "DELETE FROM index_issues WHERE stage = 'analysis' AND kind = 'too_many_symbols_for_cochange'",
      ).run();
      db.prepare(
        "DELETE FROM meta WHERE key IN ('analysis_cochange_last_seq', 'analysis_cochange_config_hash', 'analysis_cochange_ref_ts')",
      ).run();
    })();
  }

  const lastSeqRaw = /** @type {{ value: string }|undefined} */ (
    getMeta.get("analysis_cochange_last_seq")
  )?.value;
  let lastSeq = lastSeqRaw ? Number.parseInt(lastSeqRaw, 10) : 0;
  const stopAfterSeq = options.stopAfterSeq ?? null;

  const halfLifeDays = config.cochange.recencyHalfLifeDays;
  const maxFiles = config.limits.maxFilesPerCommitForCochange;
  const maxSymbols = config.analysis.cochangeMaxSymbolsPerCommit;

  const selectCommits = db.prepare(`
    SELECT oid, seq, authored_at, file_count, skipped_reason
    FROM commits
    WHERE seq > ? AND (? IS NULL OR seq <= ?)
    ORDER BY seq ASC
    LIMIT ?
  `);
  const selectFileChanges = db.prepare(`
    SELECT path, status, similarity
    FROM file_changes
    WHERE commit_oid = ?
    ORDER BY path ASC
    LIMIT ?
  `);
  const selectSymbolVersions = db.prepare(`
    SELECT DISTINCT symbol_id, change_class
    FROM symbol_versions
    WHERE commit_seq = ?
    ORDER BY symbol_id ASC
  `);
  const insertFile = db.prepare(
    "INSERT OR IGNORE INTO files (path) VALUES (?)",
  );
  const selectFileId = db.prepare("SELECT id FROM files WHERE path = ?");
  const upsertCount = db.prepare(`
    INSERT INTO cochange_counts (item_id, level, commit_count)
    VALUES (?, ?, ?)
    ON CONFLICT(item_id, level) DO UPDATE SET
      commit_count = cochange_counts.commit_count + excluded.commit_count
  `);
  // Pair totals are a left fold over commits in history order: a pair's buffered
  // value starts from its stored totals and each commit's term is added in turn, then
  // written back whole. Floating-point addition is not associative, so summing a batch
  // first and merging it into the stored value would make the last bits depend on
  // where runs and batches stopped; the fold gives identical values for any split.
  const selectPair = db.prepare(
    "SELECT support, decayed_log2 FROM cochange_pairs WHERE a = ? AND b = ? AND level = ?",
  );
  const upsertPair = db.prepare(`
    INSERT INTO cochange_pairs (a, b, level, support, decayed_log2)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(a, b, level) DO UPDATE SET
      support = excluded.support,
      decayed_log2 = excluded.decayed_log2
  `);
  const insertIssue = db.prepare(`
    INSERT INTO index_issues (commit_oid, path, blob_oid, stage, kind, detail)
    SELECT ?, NULL, NULL, 'analysis', 'too_many_symbols_for_cochange', ?
    WHERE NOT EXISTS (
      SELECT 1 FROM index_issues INDEXED BY idx_issues_commit
      WHERE commit_oid = ? AND stage = 'analysis' AND kind = 'too_many_symbols_for_cochange'
    )
  `);

  const fileCache = new FileIdCache(FILE_ID_CACHE_MAX);

  /**
   * @param {string} path
   * @returns {number}
   */
  const resolveFileId = (path) => {
    const cached = fileCache.get(path);
    if (cached !== undefined) return cached;
    insertFile.run(path);
    const row = /** @type {{ id: number }} */ (selectFileId.get(path));
    fileCache.set(path, row.id);
    return row.id;
  };

  /** @type {Map<string, { itemId: number, level: string, count: number }>} */
  const countBuffer = new Map();
  /** @type {Map<string, { a: number, b: number, level: string, support: number, decayed: number }>} */
  const pairBuffer = new Map();
  /** @type {Array<{ oid: string, detail: string }>} */
  const pendingIssues = [];
  let commitsInBatch = 0;
  let batchMaxSeq = lastSeq;

  const flushBatch = () => {
    if (
      commitsInBatch === 0 &&
      countBuffer.size === 0 &&
      pairBuffer.size === 0 &&
      pendingIssues.length === 0
    ) {
      return;
    }
    const sortedCounts = [...countBuffer.values()].sort(
      (x, y) => x.level.localeCompare(y.level) || x.itemId - y.itemId,
    );
    const sortedPairs = [...pairBuffer.values()].sort(
      (x, y) => x.level.localeCompare(y.level) || x.a - y.a || x.b - y.b,
    );
    db.transaction(() => {
      for (const c of sortedCounts) {
        upsertCount.run(c.itemId, c.level, c.count);
      }
      for (const p of sortedPairs) {
        upsertPair.run(p.a, p.b, p.level, p.support, p.decayed);
      }
      for (const issue of pendingIssues) {
        insertIssue.run(issue.oid, issue.detail, issue.oid);
      }
      lastSeq = batchMaxSeq;
      setMeta.run("analysis_cochange_last_seq", String(lastSeq));
      setMeta.run("analysis_cochange_config_hash", configHash);
    })();

    countBuffer.clear();
    pairBuffer.clear();
    pendingIssues.length = 0;
    commitsInBatch = 0;
  };

  /**
   * @param {number} itemId
   * @param {'symbol'|'file'} level
   */
  const addCount = (itemId, level) => {
    const key = `${level}\u0000${itemId}`;
    const existing = countBuffer.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      countBuffer.set(key, { itemId, level, count: 1 });
    }
  };

  /**
   * @param {number[]} ids
   * @param {'symbol'|'file'} level
   * @param {number} decay log2 of this commit's decay term
   */
  const addPairs = (ids, level, decay) => {
    for (let i = 0; i < ids.length; i++) {
      addCount(ids[i], level);
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i];
        const b = ids[j];
        const key = `${level}\u0000${a}\u0000${b}`;
        const existing = pairBuffer.get(key);
        if (existing) {
          existing.support += 1;
          existing.decayed = log2Add(existing.decayed, decay);
        } else {
          const stored =
            /** @type {{ support: number, decayed_log2: number }|undefined} */ (
              selectPair.get(a, b, level)
            );
          pairBuffer.set(
            key,
            stored
              ? {
                  a,
                  b,
                  level,
                  support: stored.support + 1,
                  decayed: log2Add(stored.decayed_log2, decay),
                }
              : { a, b, level, support: 1, decayed: decay },
          );
        }
      }
    }
  };

  let commitsProcessed = 0;
  let excludedTooManyFiles = 0;
  let excludedMassChange = 0;
  let cursorSeq = lastSeq;

  while (true) {
    const commits =
      /** @type {Array<{ oid: string, seq: number, authored_at: number, file_count: number, skipped_reason: string|null }>} */ (
        selectCommits.all(
          cursorSeq,
          stopAfterSeq,
          stopAfterSeq,
          COMMIT_CHUNK_SIZE,
        )
      );
    if (commits.length === 0) break;

    for (const commit of commits) {
      cursorSeq = commit.seq;
      batchMaxSeq = commit.seq;
      commitsProcessed += 1;
      commitsInBatch += 1;

      if (commit.skipped_reason !== null || commit.file_count > maxFiles) {
        excludedTooManyFiles += 1;
      } else {
        const fileChanges =
          /** @type {Array<{ path: string, status: string, similarity: number|null }>} */ (
            selectFileChanges.all(commit.oid, maxFiles + 1)
          );
        const symbolVersions =
          /** @type {Array<{ symbol_id: number, change_class: string|null }>} */ (
            selectSymbolVersions.all(commit.seq)
          );

        if (fileChanges.length > maxFiles) {
          excludedTooManyFiles += 1;
        } else if (isMassFormatOrRenameCommit(fileChanges, symbolVersions)) {
          excludedMassChange += 1;
        } else {
          // log2 of 2^(t / halfLife): relative to a fixed anchor (epoch 0), so
          // results do not depend on which run mined the commit. Normalized to
          // the newest commit when the cochange table is materialized.
          const decay = commit.authored_at / 86_400 / halfLifeDays;

          // File-level co-change
          if (fileChanges.length >= 2) {
            const fileIds = Array.from(
              new Set(fileChanges.map((fc) => resolveFileId(fc.path))),
            ).sort((a, b) => a - b);
            if (fileIds.length >= 2) {
              addPairs(fileIds, "file", decay);
            }
          } else if (fileChanges.length === 1) {
            addCount(resolveFileId(fileChanges[0].path), "file");
          }

          // Symbol-level co-change
          const symbolIds = Array.from(
            new Set(symbolVersions.map((sv) => sv.symbol_id)),
          ).sort((a, b) => a - b);
          if (symbolIds.length > maxSymbols) {
            pendingIssues.push({
              oid: commit.oid,
              detail: `Commit touches ${symbolIds.length} symbols (limit ${maxSymbols}); skipped symbol-level co-change`,
            });
          } else if (symbolIds.length >= 2) {
            addPairs(symbolIds, "symbol", decay);
          } else if (symbolIds.length === 1) {
            addCount(symbolIds[0], "symbol");
          }
        }
      }

      if (
        commitsInBatch >= config.pipeline.batchCommits ||
        pairBuffer.size >= MAX_PAIR_BUFFER
      ) {
        flushBatch();
      }
    }
    yield;
  }

  flushBatch();
  if (prevHash !== configHash || lastSeqRaw === undefined) {
    setMeta.run("analysis_cochange_config_hash", configHash);
    if (lastSeqRaw === undefined) {
      setMeta.run("analysis_cochange_last_seq", String(lastSeq));
    }
  }

  materializeCochange(db, config, lastSeq);

  const symbolPairs = /** @type {{ count: number }} */ (
    db
      .prepare("SELECT COUNT(*) AS count FROM cochange WHERE level = 'symbol'")
      .get()
  ).count;
  const filePairs = /** @type {{ count: number }} */ (
    db
      .prepare("SELECT COUNT(*) AS count FROM cochange WHERE level = 'file'")
      .get()
  ).count;

  return {
    commitsProcessed,
    excludedTooManyFiles,
    excludedMassChange,
    symbolPairs,
    filePairs,
    lastSeq,
  };
}

/**
 * Rebuild the filtered `cochange` table from `cochange_pairs`/`cochange_counts`.
 *
 * Recency decay is relative to the newest mined commit, so a new commit changes every
 * pair's weight by a common factor; the table is therefore always rebuilt, as one
 * set-based statement in one transaction (readers never see a partial table). Pair
 * sums store log2(sum of 2^(t/halfLife)), so weight = 2^(decayed_log2 - newest/halfLife)
 * equals the sum of 0.5^((newest - t)/halfLife). The sums are folded in commit order,
 * so they are bit-identical however runs were split (see `upsertPair`).
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {number} lastSeq
 */
function materializeCochange(db, config, lastSeq) {
  const newest = /** @type {{ ts: number|null }} */ (
    db
      .prepare("SELECT MAX(authored_at) AS ts FROM commits WHERE seq <= ?")
      .get(lastSeq)
  ).ts;
  const newestLog2 =
    (newest ?? 0) / 86_400 / config.cochange.recencyHalfLifeDays;
  db.transaction(() => {
    db.prepare("DELETE FROM cochange").run();
    db.prepare(
      `INSERT INTO cochange (a, b, level, support, confidence_ab, confidence_ba, weight)
       SELECT p.a, p.b, p.level, p.support,
              CAST(p.support AS REAL) / ca.commit_count AS confidence_ab,
              CAST(p.support AS REAL) / cb.commit_count AS confidence_ba,
              pow(2, min(p.decayed_log2 - ?, 1023)) * ((CAST(p.support AS REAL) / ca.commit_count + CAST(p.support AS REAL) / cb.commit_count) / 2.0) AS weight
       FROM cochange_pairs p
       JOIN cochange_counts ca ON ca.item_id = p.a AND ca.level = p.level
       JOIN cochange_counts cb ON cb.item_id = p.b AND cb.level = p.level
       WHERE p.support >= ? AND ca.commit_count > 0 AND cb.commit_count > 0
       ORDER BY p.level ASC, p.a ASC, p.b ASC`,
    ).run(newestLog2, config.cochange.minSupport);
  })();
}

/**
 * log2(2^x + 2^y) without overflow.
 * @param {number} x
 * @param {number} y
 */
function log2Add(x, y) {
  const hi = Math.max(x, y);
  return hi + Math.log2(1 + Math.pow(2, -Math.abs(x - y)));
}

/**
 * Query co-change partners for a symbol with confidence and weight.
 * @param {import("better-sqlite3").Database} db
 * @param {number} symbolId
 * @param {{ limit?: number, budget?: ReturnType<typeof createQueryBudget> }} [options] stops at
 *   the budget (`budget.exceeded` is then true) with the rows read so far
 * @returns {Array<{ symbolId: number, path: string|null, qualifiedName: string|null, kind: string|null, support: number, confidence: number, reverseConfidence: number, weight: number }>}
 */
export function getCochangeForSymbol(db, symbolId, options = {}) {
  const limit = Math.min(options.limit ?? 50, 200);
  const rows =
    /** @type {{ rows: Array<{ partner_id: number, support: number, confidence: number, reverse_confidence: number, weight: number, path: string|null, qualified_name: string|null, kind: string|null }>, partial: boolean }} */ (
      collectWithBudget(
        db.prepare(
          `
          SELECT partner_id, support, confidence, reverse_confidence, weight,
                 COALESCE(ls.path, latest.path) AS path,
                 COALESCE(ls.qualified_name, latest.qualified_name) AS qualified_name,
                 COALESCE(ls.kind, latest.kind) AS kind
          FROM (
            SELECT b AS partner_id, support, confidence_ab AS confidence, confidence_ba AS reverse_confidence, weight
            FROM cochange
            WHERE level = 'symbol' AND a = ?
            UNION ALL
            SELECT a AS partner_id, support, confidence_ba AS confidence, confidence_ab AS reverse_confidence, weight
            FROM cochange
            WHERE level = 'symbol' AND b = ?
          ) pairs
          LEFT JOIN lineage_state ls ON ls.symbol_id = pairs.partner_id
          LEFT JOIN symbol_versions latest ON latest.id = (
            SELECT sv.id FROM symbol_versions sv
            WHERE sv.symbol_id = pairs.partner_id
            ORDER BY sv.commit_seq DESC, sv.id DESC
            LIMIT 1
          )
          ORDER BY weight DESC, support DESC, partner_id ASC
          LIMIT ?
        `,
        ),
        [symbolId, symbolId, limit],
        {
          maxRows: limit,
          budget: options.budget ?? createQueryBudget(Infinity),
        },
      )
    ).rows;

  return rows.map((row) => ({
    symbolId: row.partner_id,
    path: row.path,
    qualifiedName: row.qualified_name,
    kind: row.kind,
    support: row.support,
    confidence: row.confidence,
    reverseConfidence: row.reverse_confidence,
    weight: row.weight,
  }));
}

/**
 * Query co-change partners for a file path with confidence and weight.
 * @param {import("better-sqlite3").Database} db
 * @param {string} path
 * @param {{ limit?: number }} [options]
 * @returns {Array<{ path: string, support: number, confidence: number, reverseConfidence: number, weight: number }>}
 */
export function getCochangeForFile(db, path, options = {}) {
  const limit = Math.min(options.limit ?? 50, 200);
  const fileRow = /** @type {{ id: number }|undefined} */ (
    db.prepare("SELECT id FROM files WHERE path = ?").get(path)
  );
  if (!fileRow) return [];

  const rows =
    /** @type {Array<{ path: string, support: number, confidence: number, reverse_confidence: number, weight: number }>} */ (
      db
        .prepare(
          `
          SELECT f.path, pairs.support, pairs.confidence, pairs.reverse_confidence, pairs.weight
          FROM (
            SELECT b AS partner_id, support, confidence_ab AS confidence, confidence_ba AS reverse_confidence, weight
            FROM cochange
            WHERE level = 'file' AND a = ?
            UNION ALL
            SELECT a AS partner_id, support, confidence_ba AS confidence, confidence_ab AS reverse_confidence, weight
            FROM cochange
            WHERE level = 'file' AND b = ?
          ) pairs
          JOIN files f ON f.id = pairs.partner_id
          ORDER BY pairs.weight DESC, pairs.support DESC, f.path ASC
          LIMIT ?
        `,
        )
        .all(fileRow.id, fileRow.id, limit)
    );

  return rows.map((row) => ({
    path: row.path,
    support: row.support,
    confidence: row.confidence,
    reverseConfidence: row.reverse_confidence,
    weight: row.weight,
  }));
}
