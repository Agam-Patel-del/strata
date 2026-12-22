// @ts-check

import { cpus } from "node:os";
import { fileURLToPath } from "node:url";
import { Piscina } from "piscina";
import {
  createHeartbeatMonitor,
  createMemoryGuard,
} from "../pipeline/runtime.js";
import { CatFileBatch, CatFileUnavailableError } from "./cat-file.js";
import { createWorkerBudget } from "./worker-budget.js";
import { ResumablePipelineError } from "../pipeline/runtime.js";

/**
 * Version of the extractor output stored in `blob_symbols`. Bump on any change to
 * extracted symbols or to what is cached; old rows are purged on the next index.
 * 2: exclusion is no longer cached per blob (cache held path-based skips), and
 *    transient read/watchdog failures are no longer cached.
 * 3: import specifiers are extracted and cached in `imports_json`.
 * 4: functions assigned to member paths (`app.listen = function`) and object
 *    properties (`{ parse: () => {} }`) are named by path instead of position.
 * 5: class fields holding functions are named `Class.field`; callbacks passed after
 *    a string argument are named `callee("string")` (tests, routes, getters).
 * 6: `.ts`/`.mts`/`.cts` use the TypeScript grammar; interfaces, type aliases, enums
 *    and namespaces are symbols (interface members `I.member`); overload signatures
 *    fold into their implementation; `export default class {}` is `default`.
 *    The cache is per blob: content seen under both a `.ts` and a `.tsx`/`.js`
 *    path keeps the result of its first parse.
 * 7: the body hash leaves out the declaration's own name, so a renamed function,
 *    class or method with an unchanged body matches by body hash. A function
 *    assigned through a chain (`a.old = a.new = function`) is named `a.new` with
 *    alias `a.old`.
 * 8: a normalized hash of the body alone (`bodyNormalizedHash`).
 * 9: identifier-preserving hashes (`exactTokenHash`, `alphaHash`).
 * 10: the identifiers each symbol uses (`refs`), so lineage can see a caller
 *    switch from an old name to a new one.
 */
export const EXTRACTOR_VERSION = 10;
/**
 * Files submitted but not yet finished, per worker. The loop waits for the
 * oldest one when the limit is reached, so a slow file stalls submission while
 * the other workers empty the queue: at 4, workers on vscode's last 1,000
 * commits were busy 62% of the time and the pass took 148 s; at 16, 90% and
 * 115 s (8 workers, output identical). Each file in flight holds its content,
 * at most `limits.maxBlobBytes`.
 */
const MAX_FILES_IN_FLIGHT_PER_WORKER = 16;
/**
 * Young-generation cap per parse worker. V8 sizes it from machine memory (64 MB
 * per worker on a 16 GB machine), and limits.parseWorkerHeapMb caps only the old
 * generation. 16 MB costs no measurable speed; 8 MB was 4% slower.
 */
const PARSE_WORKER_YOUNG_GENERATION_MB = 16;
/** Upper bound on oids remembered as transiently failed within one run. */
const MAX_TRANSIENT_FAILURES_TRACKED = 100_000;
/** Issue kinds whose blobs are not cached and are retried by the next run. */
/**
 * Cached parse failures that depend on a configured limit, not only on the content;
 * they are retried when the limits change.
 */
const LIMIT_DEPENDENT_FAILURE_KINDS = ["parse_timeout", "worker_out_of_memory"];

export const TRANSIENT_BLOB_ISSUE_KINDS = /** @type {const} */ ([
  "git_timeout",
  "blob_read_failed",
  "worker_watchdog_timeout",
]);

/**
 * Settings that change what the symbol pass caches. When they change, the
 * `symbols_last_seq` checkpoint is reset so earlier commits are rescanned
 * (cache hits make the rescan cheap).
 * @param {import("../config/index.js").StrataConfig} config
 */
function symbolCheckpointKey(config) {
  return JSON.stringify({
    extractorVersion: EXTRACTOR_VERSION,
    exclude: config.exclude,
    maxBlobBytes: config.limits.maxBlobBytes,
    parseTimeoutMs: config.limits.parseTimeoutMs,
    parseWorkerHeapMb: config.limits.parseWorkerHeapMb,
    // Which commits are parsed: a new cap rescans history (cached blobs are reused).
    maxFilesPerCommitForSymbols: config.limits.maxFilesPerCommitForSymbols,
  });
}

/**
 * @param {string} path
 * @returns {"typescript"|"tsx"|null}
 */
export function languageForPath(path) {
  const extension = path.toLowerCase().split(".").at(-1) ?? "";
  // TypeScript proper: the TSX grammar misreads `<T>(x) => x` and `<T>value`.
  if (["ts", "mts", "cts"].includes(extension)) return "typescript";
  // JavaScript and JSX: the TSX grammar parses both (and stray type syntax).
  return ["js", "mjs", "cjs", "jsx", "tsx"].includes(extension) ? "tsx" : null;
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

const LFS_POINTER_PREFIX = Buffer.from(
  "version https://git-lfs.github.com/spec/v1",
);

/**
 * Whether blob content is a Git LFS pointer: the text, after an optional UTF-8
 * byte order mark, starts with the LFS spec line. Checked on the bytes, so the
 * main thread never decodes blob content.
 * @param {Buffer} content
 */
export function isLfsPointer(content) {
  const start =
    content[0] === 0xef && content[1] === 0xbb && content[2] === 0xbf ? 3 : 0;
  return content
    .subarray(start, start + LFS_POINTER_PREFIX.length)
    .equals(LFS_POINTER_PREFIX);
}

// The duplicate check is pinned to its index (see lineage/builder.js insertIssue).
const issueInsertSql = `
    INSERT INTO index_issues (commit_oid, path, blob_oid, stage, kind, detail)
    SELECT ?, ?, ?, 'symbol-index', ?, ?
    WHERE NOT EXISTS (
      SELECT 1 FROM index_issues INDEXED BY idx_issues_path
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
 *
 * Resumable and incremental: progress is checkpointed in `meta.symbols_last_seq`
 * after each batch of commits is fully parsed and flushed, so a later run only scans
 * new commits, plus blobs whose earlier attempts failed transiently. On `signal`
 * abort, in-flight work is drained, the checkpoint is written for the last fully
 * processed commit, and `interrupted` is true.
 *
 * Memory: the parse worker pool starts with the workers `limits.memoryBudgetMb`
 * fits and grows while process RSS leaves room under it (see worker-budget.js).
 * The worker count never changes what is extracted or stored.
 * @param {{ signal?: AbortSignal, heapLimitBytes?: number, onHeartbeat?: (info: { stage: string, processed: number, ratePerSec: number, rssMb: number }) => void }} [options]
 * @returns {Promise<{ parsed: number, skipped: number, failed: number, partial: number, retried: number, interrupted: boolean, memory: ReturnType<ReturnType<typeof createWorkerBudget>["stats"]> }>}
 */
export async function indexSymbols(db, repoPath, config, options = {}) {
  const cpuCount = cpus().length;
  const maxWorkers =
    config.pipeline.workers === "auto"
      ? Math.min(Math.max(1, cpuCount - 1), 8)
      : config.pipeline.workers;
  const workerBudget = createWorkerBudget({
    maxWorkers,
    budgetMb: config.limits.memoryBudgetMb,
  });
  /** @param {number} workers */
  const inFlightFor = (workers) =>
    Math.max(
      1,
      Math.min(
        config.pipeline.queueCapacity,
        workers * MAX_FILES_IN_FLIGHT_PER_WORKER,
      ),
    );
  let maxInFlight = inFlightFor(workerBudget.workers());
  const createWorkerPool = () => {
    maxInFlight = inFlightFor(workerBudget.workers());
    return new Piscina({
      filename: fileURLToPath(new URL("./worker.js", import.meta.url)),
      minThreads: 1,
      maxThreads: workerBudget.workers(),
      // Piscina's default (0) ends a worker above minThreads as soon as it is
      // idle. Blobs are read from Git one at a time, so workers idle between jobs
      // and were respawned, each reloading the tree-sitter WASM: 84 thread starts
      // for 454 blobs on React's incremental run. The pool is closed explicitly on
      // a resize and at the end, and the memory budget already counts every worker.
      idleTimeout: 30_000,
      maxQueue: maxInFlight,
      resourceLimits: {
        maxOldGenerationSizeMb: config.limits.parseWorkerHeapMb,
        maxYoungGenerationSizeMb: PARSE_WORKER_YOUNG_GENERATION_MB,
      },
    });
  };
  let pool = createWorkerPool();
  /** Set when the memory budget resized the pool; the submission loop recreates it. */
  let resizePool = false;
  // A job waits behind at most MAX_FILES_IN_FLIGHT_PER_WORKER - 1 others on its
  // worker, each bounded by the in-worker timeout; add slack for worker startup.
  const watchdogMs =
    (MAX_FILES_IN_FLIGHT_PER_WORKER + 1) * config.limits.parseTimeoutMs + 2_000;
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
      (blob_oid, extractor_version, language, status, symbols_json, imports_json)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(blob_oid, extractor_version) DO UPDATE SET
      language = excluded.language,
      status = excluded.status,
      symbols_json = excluded.symbols_json,
      imports_json = excluded.imports_json
  `);
  const setMeta = db.prepare(`
    INSERT INTO meta (key, value) VALUES ('extractor_version', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `);
  const cachedBlob = db.prepare(
    "SELECT 1 FROM blob_symbols WHERE blob_oid = ? AND extractor_version = ?",
  );
  const insertIssue = db.prepare(issueInsertSql);
  // Rows from older extractor versions can never be read again; drop them so the
  // cache does not grow with every version bump. Cache rows are written with
  // `meta.extractor_version` set in the same transaction, so when it already
  // names this version there is nothing to drop, and the scan of the whole cache
  // (0.5 s on React) is skipped.
  const storedExtractorVersion = /** @type {{ value: string }|undefined} */ (
    db.prepare("SELECT value FROM meta WHERE key = 'extractor_version'").get()
  )?.value;
  // Stored as a number bound to a TEXT column, so it reads back as "9.0".
  if (
    storedExtractorVersion === undefined ||
    Number(storedExtractorVersion) !== EXTRACTOR_VERSION
  ) {
    db.prepare("DELETE FROM blob_symbols WHERE extractor_version <> ?").run(
      EXTRACTOR_VERSION,
    );
  }
  const commits = db.prepare(`
    SELECT oid, seq FROM commits
    WHERE skipped_reason IS NULL AND seq > ?
    ORDER BY seq
    LIMIT ?
  `);
  const getMetaValue = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMetaValue = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  const checkpointKey = symbolCheckpointKey(config);
  const storedKey = /** @type {{ value: string }|undefined} */ (
    getMetaValue.get("symbols_checkpoint_key")
  )?.value;
  if (storedKey !== checkpointKey) {
    // Failures caused by a limit rather than by the content are retried under the
    // new limits: drop their cache rows and issues; the rescan records them again
    // if they still fail.
    const limitKinds = LIMIT_DEPENDENT_FAILURE_KINDS.map((k) => `'${k}'`).join(
      ", ",
    );
    db.prepare(
      `DELETE FROM blob_symbols WHERE status = 'failed' AND blob_oid IN (
         SELECT blob_oid FROM index_issues
         WHERE stage = 'symbol-index' AND kind IN (${limitKinds}) AND blob_oid IS NOT NULL)`,
    ).run();
    db.prepare(
      `DELETE FROM index_issues WHERE stage = 'symbol-index' AND kind IN (${limitKinds})`,
    ).run();
    setMetaValue.run("symbols_last_seq", "0");
    setMetaValue.run("symbols_checkpoint_key", checkpointKey);
  }
  const startSeq = Number(
    /** @type {{ value: string }|undefined} */ (
      getMetaValue.get("symbols_last_seq")
    )?.value ?? "0",
  );
  const transientKindsSql = TRANSIENT_BLOB_ISSUE_KINDS.map(
    (kind) => `'${kind}'`,
  ).join(", ");
  const selectTransientIssues = db.prepare(`
    SELECT ii.id, ii.blob_oid, ii.path, ii.commit_oid, c.seq
    FROM index_issues ii
    LEFT JOIN commits c ON c.oid = ii.commit_oid
    WHERE ii.stage = 'symbol-index' AND ii.kind IN (${transientKindsSql})
      AND ii.blob_oid IS NOT NULL AND ii.id > ?
    ORDER BY ii.id
    LIMIT ?
  `);
  const deleteIssue = db.prepare("DELETE FROM index_issues WHERE id = ?");
  const selectCacheStatus = db.prepare(
    "SELECT status FROM blob_symbols WHERE blob_oid = ? AND extractor_version = ?",
  );
  const changesForCommit = db.prepare(`
    SELECT path, old_path, old_blob, new_blob
    FROM file_changes
    WHERE commit_oid = ? AND (? IS NULL OR path > ?)
    ORDER BY path
    LIMIT ?
  `);
  const rowBatchSize = 500;
  /** @type {Array<{ oid: string, language: string, status: string, symbols: Buffer|null, imports?: Buffer|null }>} */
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
          record.imports ?? null,
        );
      }
    })();
    for (const record of records) queuedCacheOids.delete(record.oid);
    cacheBatch = [];
    setMeta.run(EXTRACTOR_VERSION);
  };

  /** @typedef {{ oid: string, promise: Promise<import("./worker.js").ParsedBlob>, path: string, commitOid: string, language: string, watchdog: { fired: boolean } }} ParseTask */
  /** @type {ParseTask[]} */
  const pending = [];
  /**
   * Oids whose read or parse failed for a transient reason (Git timeout or a dead
   * process, or the hang watchdog). Not cached, so a later run retries them; kept
   * here so this run does not retry the same blob for every commit that touches it.
   * @type {Set<string>}
   */
  const transientFailures = new Set();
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

  /** @param {string} oid */
  const rememberTransientFailure = (oid) => {
    if (transientFailures.size < MAX_TRANSIENT_FAILURES_TRACKED) {
      transientFailures.add(oid);
    }
  };

  /** @param {Uint8Array} bytes structured clone turns a worker's Buffer into a Uint8Array */
  const asBuffer = (bytes) =>
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  /** @param {ParseTask} task */
  const finishTask = async (task) => {
    let result;
    try {
      result = await task.promise;
      cacheBatch.push({
        oid: task.oid,
        language: task.language,
        status: result.status,
        symbols: asBuffer(result.symbols),
        imports: asBuffer(result.imports),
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
      failed += 1;
      if (task.watchdog.fired) {
        // The worker never answered within the hang watchdog. This depends on load
        // and scheduling, so it is recorded but not cached: a later run retries it.
        rememberTransientFailure(task.oid);
        queueIssue(
          task.commitOid,
          task.path,
          task.oid,
          "worker_watchdog_timeout",
          `Parse worker did not finish within ${watchdogMs} ms (not cached; retried on the next run): ${detail}`,
        );
      } else {
        // In-worker parse/extraction timeouts and parser errors are properties of
        // the blob content, so they are cached and not retried.
        cacheBatch.push({
          oid: task.oid,
          language: task.language,
          status: "failed",
          symbols: null,
        });
        queueIssue(
          task.commitOid,
          task.path,
          task.oid,
          /** @type {any} */ (error)?.code === "ERR_WORKER_OUT_OF_MEMORY"
            ? "worker_out_of_memory"
            : detail.includes("parse_timeout")
              ? "parse_timeout"
              : "parse_failed",
          /** @type {any} */ (error)?.code === "ERR_WORKER_OUT_OF_MEMORY"
            ? `Parse worker exceeded limits.parseWorkerHeapMb (${config.limits.parseWorkerHeapMb} MB) and was replaced: ${detail}`
            : detail,
        );
      }
    } finally {
      active.delete(task.oid);
      if (!task.watchdog.fired) queuedCacheOids.add(task.oid);
      if (workerBudget.afterTask()) resizePool = true;
    }
    if (cacheBatch.length >= 500) flushCache();
    if (issueBatch.length >= 100) flushIssues();
  };

  /**
   * Read a blob's size, then its content, from the long-lived cat-file processes.
   * One retry covers a process that died or hung (it is respawned on the next
   * request); a second failure is reported to the caller.
   * @param {string} oid
   * @returns {Promise<{ kind: "missing", detail: string } | { kind: "too_large", size: number } | { kind: "content", content: Buffer }>}
   */
  const fetchBlob = async (oid) => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const metadata = await sizeReader.check(oid);
        if (!metadata.found || metadata.type !== "blob") {
          return {
            kind: "missing",
            detail: metadata.found
              ? `Expected blob object but found ${metadata.type}`
              : "Git object is missing",
          };
        }
        if (metadata.size === null) {
          throw new Error("git cat-file did not return an object size");
        }
        if (metadata.size > config.limits.maxBlobBytes) {
          return { kind: "too_large", size: metadata.size };
        }
        const object = await contentReader.read(oid);
        if (!object.found || object.content === null) {
          return { kind: "missing", detail: "Git object is missing" };
        }
        return { kind: "content", content: object.content };
      } catch (error) {
        if (error instanceof CatFileUnavailableError || attempt >= 1) {
          throw error;
        }
      }
    }
  };

  /**
   * @param {string} oid
   * @param {string} path
   * @param {string} commitOid
   * @param {string} language
   */
  const enqueueBlob = async (oid, path, commitOid, language) => {
    // Exclusion depends on the path, not the content: check it before the
    // content-keyed cache and never cache it, so the same blob at an included
    // path (e.g. src/ next to a built copy in dist/) is still parsed.
    if (isExcluded(path, config.exclude)) return;
    if (
      cachedBlob.get(oid, EXTRACTOR_VERSION) ||
      active.has(oid) ||
      queuedCacheOids.has(oid) ||
      transientFailures.has(oid)
    ) {
      return;
    }

    /** @type {Awaited<ReturnType<typeof fetchBlob>>} */
    let blob;
    try {
      blob = await fetchBlob(oid);
    } catch (error) {
      if (error instanceof CatFileUnavailableError) {
        throw new ResumablePipelineError(
          `Git object reads keep failing; aborting symbol indexing (progress is checkpointed): ${error.message}`,
          { code: "GIT_UNAVAILABLE", stage: "symbol_index", resumable: true },
        );
      }
      // Transient (timeout, dead process): record, do not cache, retry next run.
      const detail = errorMessage(error);
      rememberTransientFailure(oid);
      failed += 1;
      queueIssue(
        commitOid,
        path,
        oid,
        detail.includes("inactivity timeout")
          ? "git_timeout"
          : "blob_read_failed",
        `${detail} (not cached; retried on the next run)`,
      );
      return;
    }

    if (blob.kind === "missing") {
      cacheBatch.push({ oid, language, status: "failed", symbols: null });
      queuedCacheOids.add(oid);
      failed += 1;
      queueIssue(commitOid, path, oid, "missing_blob", blob.detail);
      return;
    }
    if (blob.kind === "too_large") {
      cacheBatch.push({ oid, language, status: "skipped", symbols: null });
      queuedCacheOids.add(oid);
      skipped += 1;
      queueIssue(
        commitOid,
        path,
        oid,
        "blob_too_large",
        `Blob is ${blob.size} bytes; configured maximum is ${config.limits.maxBlobBytes}`,
      );
      return;
    }

    const content = blob.content;
    if (content.subarray(0, 8192).includes(0)) {
      cacheBatch.push({ oid, language, status: "skipped", symbols: null });
      queuedCacheOids.add(oid);
      skipped += 1;
      queueIssue(commitOid, path, oid, "binary", "Blob contains a NUL byte");
      return;
    }

    if (isLfsPointer(content)) {
      cacheBatch.push({ oid, language, status: "skipped", symbols: null });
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

    // The parse/extraction timeout is enforced inside the worker, measured from when
    // the job starts running. This watchdog only catches a worker that never answers;
    // it starts at submission, so it allows for the queue wait of the jobs ahead.
    const watchdog = { fired: false };
    const controller = new AbortController();
    const timer = setTimeout(() => {
      watchdog.fired = true;
      controller.abort();
    }, watchdogMs);
    // The bytes go to the worker in an ArrayBuffer of their own, transferred rather
    // than copied, and the worker decodes them and compresses its result. Posting
    // the decoded source and the symbol arrays as structured clones allocated and
    // freed buffers of up to megabytes per blob in the malloc arenas, which keep
    // freed memory: on zod with 3 workers, arena memory at peak RSS went from
    // 267 MB to 189 MB.
    const bytes = new Uint8Array(content.length);
    bytes.set(content);
    const promise = pool
      .run(
        {
          content: bytes.buffer,
          language,
          timeoutMs: config.limits.parseTimeoutMs,
        },
        {
          name: "parseBlob",
          signal: controller.signal,
          transferList: [bytes.buffer],
        },
      )
      .finally(() => clearTimeout(timer));
    submittedSinceRecycle += 1;
    active.set(oid, promise);
    pending.push({ oid, promise, path, commitOid, language, watchdog });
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
      resizePool = false;
    }
  };

  const memoryGuard = createMemoryGuard({
    stage: "symbol_index",
    heapLimitBytes: options.heapLimitBytes,
    onPressure: () => drainAndFlush(true),
  });

  try {
    // 1. Retry blobs that failed transiently in earlier runs. Their issues are
    //    removed first and re-recorded if the retry fails again.
    /** @type {Map<string, number|null>} oid -> earliest commit seq it was needed at */
    const retriedOids = new Map();
    let issueCursor = 0;
    while (!options.signal?.aborted) {
      const rows =
        /** @type {Array<{ id: number, blob_oid: string, path: string|null, commit_oid: string|null, seq: number|null }>} */ (
          selectTransientIssues.all(issueCursor, rowBatchSize)
        );
      if (rows.length === 0) break;
      for (const row of rows) {
        issueCursor = row.id;
        deleteIssue.run(row.id);
        const previous = retriedOids.get(row.blob_oid);
        if (
          previous === undefined ||
          (row.seq !== null && (previous === null || row.seq < previous))
        ) {
          retriedOids.set(row.blob_oid, row.seq);
        }
        const language = row.path ? languageForPath(row.path) : null;
        if (!row.path || !language) continue;
        await enqueueBlob(
          row.blob_oid,
          row.path,
          row.commit_oid ?? "",
          language,
        );
        if (pending.length >= maxInFlight) {
          const oldest = pending.shift();
          if (oldest) await finishTask(oldest);
        }
        if (resizePool) await drainAndFlush(true);
      }
    }
    await drainAndFlush(false);
    // Lineage that already passed a retried blob used preserved prior state there;
    // ask it to rebuild from the earliest affected commit.
    let dirtyFromSeq = null;
    for (const [oid, seq] of retriedOids) {
      const status = /** @type {{ status: string }|undefined} */ (
        selectCacheStatus.get(oid, EXTRACTOR_VERSION)
      )?.status;
      if ((status === "ok" || status === "partial") && seq !== null) {
        dirtyFromSeq =
          dirtyFromSeq === null ? seq : Math.min(dirtyFromSeq, seq);
      }
    }
    if (dirtyFromSeq !== null) {
      const existing = /** @type {{ value: string }|undefined} */ (
        getMetaValue.get("lineage_dirty_from_seq")
      )?.value;
      const merged =
        existing === undefined
          ? dirtyFromSeq
          : Math.min(Number(existing), dirtyFromSeq);
      setMetaValue.run("lineage_dirty_from_seq", String(merged));
    }

    // 2. Scan commits after the checkpoint.
    let lastSeq = startSeq;
    let completedSeq = startSeq;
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
              if (
                resizePool ||
                submittedSinceRecycle >= config.pipeline.workerRecycleAfter
              ) {
                await drainAndFlush(true);
              }
              if (cacheBatch.length >= 500) flushCache();
              if (issueBatch.length >= 100) flushIssues();
            }
          }
        }
        if (!options.signal?.aborted) completedSeq = commit.seq;
        await memoryGuard.check();
      }
      // Everything enqueued for commits <= completedSeq is now parsed and flushed.
      await drainAndFlush(false);
      setMetaValue.run("symbols_last_seq", String(completedSeq));
    }

    await drainAndFlush(false);
    setMetaValue.run("symbols_last_seq", String(completedSeq));
    setMeta.run(EXTRACTOR_VERSION);
    const interrupted = Boolean(options.signal?.aborted);
    if (!interrupted) {
      db.pragma("optimize");
      db.pragma("analyze");
    }
    return {
      parsed,
      skipped,
      failed,
      partial,
      retried: retriedOids.size,
      interrupted,
      memory: workerBudget.stats(),
    };
  } finally {
    heartbeat.stop();
    await Promise.allSettled([sizeReader.close(), contentReader.close()]);
    await pool.close();
  }
}
