// @ts-check

import { gzipSync } from "node:zlib";
import { cpus } from "node:os";
import { fileURLToPath } from "node:url";
import { Piscina } from "piscina";
import {
  createHeartbeatMonitor,
  createMemoryGuard,
} from "../pipeline/runtime.js";
import { CatFileBatch } from "./cat-file.js";

export const EXTRACTOR_VERSION = 1;
const MAX_FILES_IN_FLIGHT_PER_WORKER = 4;

/**
 * @param {string} path
 * @returns {"tsx"|null}
 */
export function languageForPath(path) {
  const extension = path.toLowerCase().split(".").at(-1);
  return ["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx"].includes(
    extension ?? "",
  )
    ? "tsx"
    : null;
}

/**
 * Match a slash-separated path against the project's simple glob patterns.
 * @param {string} path
 * @param {string[]} patterns
 */
export function isExcluded(path, patterns) {
  const normalizedPath = path.replaceAll("\\", "/");
  if (
    normalizedPath
      .split("/")
      .some((segment) => ["node_modules", "dist", "build"].includes(segment))
  ) {
    return true;
  }
  return patterns.some((pattern) => {
    let expression = "";
    for (let index = 0; index < pattern.length; index += 1) {
      const character = pattern[index];
      if (character === "*" && pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          expression += "(?:.*/)?";
        } else {
          expression += ".*";
        }
      } else if (character === "*") {
        expression += "[^/]*";
      } else if (character === "?") {
        expression += "[^/]";
      } else {
        expression += character.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
      }
    }
    return new RegExp(`^${expression}$`).test(normalizedPath);
  });
}

const issueInsertSql = `
    INSERT INTO index_issues (commit_oid, path, blob_oid, stage, kind, detail)
    SELECT ?, ?, ?, 'symbol-index', ?, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM index_issues
      WHERE commit_oid IS ? AND path IS ? AND blob_oid IS ?
        AND stage = 'symbol-index' AND kind = ? AND detail = ?
    )
  `;

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Parse each distinct supported historical blob, using the compressed versioned
 * cache before any object-size or content request is made to Git.
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoPath
 * @param {import("../config/index.js").StrataConfig} config
 * @param {{ signal?: AbortSignal, heapLimitBytes?: number, onHeartbeat?: (info: { stage: string, processed: number, ratePerSec: number, rssMb: number }) => void }} [options]
 * @returns {Promise<{ parsed: number, skipped: number, failed: number, partial: number }>}
 */
export async function indexSymbols(db, repoPath, config, options = {}) {
  const cpuCount = cpus().length;
  const workerCount =
    config.pipeline.workers === "auto"
      ? Math.min(Math.max(1, cpuCount - 1), 8)
      : config.pipeline.workers;
  const maxInFlight = Math.max(
    1,
    Math.min(
      config.pipeline.queueCapacity,
      workerCount * MAX_FILES_IN_FLIGHT_PER_WORKER,
    ),
  );
  const createWorkerPool = () =>
    new Piscina({
      filename: fileURLToPath(new URL("./worker.js", import.meta.url)),
      minThreads: 1,
      maxThreads: workerCount,
      maxQueue: maxInFlight,
    });
  let pool = createWorkerPool();
  let submittedSinceRecycle = 0;
  const sizeReader = new CatFileBatch(
    repoPath,
    "--batch-check",
    config.limits.gitInactivityTimeoutMs,
  );
  const contentReader = new CatFileBatch(
    repoPath,
    "--batch",
    config.limits.gitInactivityTimeoutMs,
  );

  const insertCache = db.prepare(`
    INSERT INTO blob_symbols
      (blob_oid, extractor_version, language, status, symbols_json)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(blob_oid, extractor_version) DO UPDATE SET
      language = excluded.language,
      status = excluded.status,
      symbols_json = excluded.symbols_json
  `);
  const setMeta = db.prepare(`
    INSERT INTO meta (key, value) VALUES ('extractor_version', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  const cachedBlob = db.prepare(
    "SELECT 1 FROM blob_symbols WHERE blob_oid = ? AND extractor_version = ?",
  );
  const insertIssue = db.prepare(issueInsertSql);
  const commits = db.prepare(`
    SELECT oid, seq FROM commits
    WHERE skipped_reason IS NULL AND seq > ?
    ORDER BY seq
    LIMIT ?
  `);
  const changesForCommit = db.prepare(`
    SELECT path, old_path, old_blob, new_blob
    FROM file_changes
    WHERE commit_oid = ? AND (? IS NULL OR path > ?)
    ORDER BY path
    LIMIT ?
  `);
  const rowBatchSize = 500;
  /** @type {Array<{ oid: string, language: string, status: string, symbols: Buffer|null }>} */
  let cacheBatch = [];
  let parsed = 0;
  let skipped = 0;
  let failed = 0;
  let partial = 0;

  const flushCache = () => {
    if (cacheBatch.length === 0) return;
    const records = cacheBatch;
    db.transaction(() => {
      for (const record of records) {
        insertCache.run(
          record.oid,
          EXTRACTOR_VERSION,
          record.language,
          record.status,
          record.symbols,
        );
      }
    })();
    for (const record of records) queuedCacheOids.delete(record.oid);
    cacheBatch = [];
    setMeta.run(EXTRACTOR_VERSION);
  };

  /** @type {Array<{ oid: string, promise: Promise<{ status: "ok"|"partial", symbols: Array<object>, partialReason: string|null }>, path: string, commitOid: string, language: string }>} */
  const pending = [];
  /** @type {Map<string, Promise<unknown>>} */
  const active = new Map();
  /** @type {Set<string>} */
  const queuedCacheOids = new Set();
  /** @type {Array<{ key: string, commitOid: string|null, path: string, oid: string, kind: string, detail: string }>} */
  const issueBatch = [];

  /**
   * @param {string|null} commitOid
   * @param {string} path
   * @param {string} oid
   * @param {string} kind
   * @param {string} detail
   */
  const queueIssue = (commitOid, path, oid, kind, detail) => {
    const key = `${commitOid ?? ""}\u0000${path}\u0000${oid}\u0000${kind}\u0000${detail}`;
    if (issueBatch.some((issue) => issue.key === key)) return;
    issueBatch.push({ key, commitOid, path, oid, kind, detail });
  };

  const flushIssues = () => {
    if (issueBatch.length === 0) return;
    const records = issueBatch.splice(0);
    db.transaction(() => {
      for (const issue of records) {
        insertIssue.run(
          issue.commitOid,
          issue.path,
          issue.oid,
          issue.kind,
          issue.detail,
          issue.commitOid,
          issue.path,
          issue.oid,
          issue.kind,
          issue.detail,
        );
      }
    })();
  };

  /**
   * @param {{ oid: string, promise: Promise<{ status: "ok"|"partial", symbols: Array<object>, partialReason: string|null }>, path: string, commitOid: string, language: string }} task
   */
  const finishTask = async (task) => {
    let result;
    try {
      result = await task.promise;
      const compressed = gzipSync(Buffer.from(JSON.stringify(result.symbols)));
      cacheBatch.push({
        oid: task.oid,
        language: task.language,
        status: result.status,
        symbols: compressed,
      });
      if (result.status === "partial") {
        partial += 1;
        queueIssue(
          task.commitOid,
          task.path,
          task.oid,
          "parse_partial",
          result.partialReason ?? "Parser returned a partial extraction",
        );
      } else {
        parsed += 1;
      }
    } catch (error) {
      const detail = errorMessage(error);
      const isTimeout =
        detail.includes("parse_timeout") ||
        detail.toLowerCase().includes("abort");
      cacheBatch.push({
        oid: task.oid,
        language: task.language,
        status: "failed",
        symbols: null,
      });
      failed += 1;
      queueIssue(
        task.commitOid,
        task.path,
        task.oid,
        isTimeout ? "parse_timeout" : "parse_failed",
        detail,
      );
    } finally {
      active.delete(task.oid);
      queuedCacheOids.add(task.oid);
    }
    if (cacheBatch.length >= 500) flushCache();
    if (issueBatch.length >= 100) flushIssues();
  };

  /**
   * @param {string} oid
   * @param {string} path
   * @param {string} commitOid
   * @param {string} language
   */
  const enqueueBlob = async (oid, path, commitOid, language) => {
    if (
      cachedBlob.get(oid, EXTRACTOR_VERSION) ||
      active.has(oid) ||
      queuedCacheOids.has(oid)
    ) {
      return;
    }

    if (isExcluded(path, config.exclude)) {
      cacheBatch.push({
        oid,
        language,
        status: "skipped",
        symbols: null,
      });
      queuedCacheOids.add(oid);
      skipped += 1;
      return;
    }

    try {
      const metadata = await sizeReader.check(oid);
      if (!metadata.found || metadata.type !== "blob") {
        cacheBatch.push({
          oid,
          language,
          status: "failed",
          symbols: null,
        });
        queuedCacheOids.add(oid);
        failed += 1;
        queueIssue(
          commitOid,
          path,
          oid,
          "missing_blob",
          metadata.found
            ? `Expected blob object but found ${metadata.type}`
            : "Git object is missing",
        );
        return;
      }
      if (metadata.size === null) {
        throw new Error("git cat-file did not return an object size");
      }
      if (metadata.size > config.limits.maxBlobBytes) {
        cacheBatch.push({
          oid,
          language,
          status: "skipped",
          symbols: null,
        });
        queuedCacheOids.add(oid);
        skipped += 1;
        queueIssue(
          commitOid,
          path,
          oid,
          "blob_too_large",
          `Blob is ${metadata.size} bytes; configured maximum is ${config.limits.maxBlobBytes}`,
        );
        return;
      }

      const object = await contentReader.read(oid);
      if (!object.found || object.content === null) {
        cacheBatch.push({
          oid,
          language,
          status: "failed",
          symbols: null,
        });
        queuedCacheOids.add(oid);
        failed += 1;
        queueIssue(
          commitOid,
          path,
          oid,
          "missing_blob",
          "Git object is missing",
        );
        return;
      }

      if (object.content.subarray(0, 8192).includes(0)) {
        cacheBatch.push({
          oid,
          language,
          status: "skipped",
          symbols: null,
        });
        queuedCacheOids.add(oid);
        skipped += 1;
        queueIssue(commitOid, path, oid, "binary", "Blob contains a NUL byte");
        return;
      }

      const source = new TextDecoder("utf-8", { fatal: false }).decode(
        object.content,
      );
      if (source.startsWith("version https://git-lfs.github.com/spec/v1")) {
        cacheBatch.push({
          oid,
          language,
          status: "skipped",
          symbols: null,
        });
        queuedCacheOids.add(oid);
        skipped += 1;
        queueIssue(
          commitOid,
          path,
          oid,
          "lfs_pointer",
          "Blob is a Git LFS pointer",
        );
        return;
      }

      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        config.limits.parseTimeoutMs + 250,
      );
      const promise = pool
        .run(
          {
            source,
            language,
            timeoutMs: config.limits.parseTimeoutMs,
          },
          { signal: controller.signal },
        )
        .finally(() => clearTimeout(timeout));
      submittedSinceRecycle += 1;
      active.set(oid, promise);
      pending.push({ oid, promise, path, commitOid, language });
    } catch (error) {
      const detail = errorMessage(error);
      const isTimeout = detail.includes("inactivity timeout");
      cacheBatch.push({
        oid,
        language,
        status: "failed",
        symbols: null,
      });
      queuedCacheOids.add(oid);
      failed += 1;
      queueIssue(
        commitOid,
        path,
        oid,
        isTimeout ? "git_timeout" : "blob_read_failed",
        detail,
      );
    }
  };

  const heartbeat = createHeartbeatMonitor({
    stage: "symbol_index",
    onHeartbeat: options.onHeartbeat,
  });

  /** @param {boolean} [checkMemory] */
  const drainAndFlush = async (checkMemory = false) => {
    while (pending.length > 0) {
      const task = pending.shift();
      if (task) await finishTask(task);
    }
    flushCache();
    flushIssues();
    if (checkMemory) {
      await pool.close();
      pool = createWorkerPool();
      submittedSinceRecycle = 0;
    }
  };

  const memoryGuard = createMemoryGuard({
    stage: "symbol_index",
    heapLimitBytes: options.heapLimitBytes,
    onPressure: () => drainAndFlush(true),
  });

  try {
    let lastSeq = -1;
    while (true) {
      if (options.signal?.aborted) break;
      const commitBatch = /** @type {{ oid: string, seq: number }[]} */ (
        commits.all(lastSeq, rowBatchSize)
      );
      if (commitBatch.length === 0) break;

      for (const commit of commitBatch) {
        if (options.signal?.aborted) break;
        lastSeq = commit.seq;
        heartbeat.beat(1);
        /** @type {string|null} */
        let lastPath = null;
        while (true) {
          if (options.signal?.aborted) break;
          const changeBatch =
            /** @type {{ path: string, old_path: string|null, old_blob: string|null, new_blob: string|null }[]} */ (
              changesForCommit.all(commit.oid, lastPath, lastPath, rowBatchSize)
            );
          if (changeBatch.length === 0) break;

          for (const change of changeBatch) {
            if (options.signal?.aborted) break;
            lastPath = change.path;
            const oldPath = change.old_path ?? change.path;
            const blobPaths = [
              { oid: change.old_blob, path: oldPath },
              { oid: change.new_blob, path: change.path },
            ];

            for (const blob of blobPaths) {
              if (options.signal?.aborted) break;
              if (!blob.oid) continue;
              const language = languageForPath(blob.path);
              if (!language) continue;
              await enqueueBlob(blob.oid, blob.path, commit.oid, language);

              if (pending.length >= maxInFlight) {
                const oldest = pending.shift();
                if (oldest) await finishTask(oldest);
              }
              if (submittedSinceRecycle >= config.pipeline.workerRecycleAfter) {
                await drainAndFlush(true);
              }
              if (cacheBatch.length >= 500) flushCache();
              if (issueBatch.length >= 100) flushIssues();
            }
          }
        }
        await memoryGuard.check();
      }
    }

    await drainAndFlush(false);
    setMeta.run(EXTRACTOR_VERSION);
    db.pragma("optimize");
    db.pragma("analyze");
    return { parsed, skipped, failed, partial };
  } finally {
    heartbeat.stop();
    await Promise.allSettled([sizeReader.close(), contentReader.close()]);
    await pool.close();
  }
}
