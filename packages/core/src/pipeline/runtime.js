// @ts-check

import v8 from "node:v8";
import vm from "node:vm";

/** Heap in use above which `collectGarbage` runs a full GC. */
export const COLLECT_GARBAGE_MIN_HEAP_BYTES = 256 * 1_048_576;

/** @type {(() => void)|null} */
let fullGc = null;

/**
 * Run a full garbage collection when the heap holds more than `minHeapBytes`;
 * returns whether it ran. For the end of a stage that built a large heap.
 *
 * V8 collects when the heap reaches a limit it sets from the live size at the
 * last collection. Lineage ends with a large heap (vscode, last 5,000 commits:
 * 650 MB, all of it garbage once it returns), so the limit it leaves is high and
 * the stages after it piled their garbage on top before V8 collected: heap use
 * reached 1.7 GB and peak RSS 2.5 GB. One full collection when lineage returns
 * resets the limit: the peak was then lineage's own, 1.6 GB.
 *
 * Uses `gc` when Node runs with `--expose-gc`, and otherwise exposes it at run
 * time (the flag applies to contexts created after it is set).
 * @param {number} [minHeapBytes]
 */
export function collectGarbage(minHeapBytes = COLLECT_GARBAGE_MIN_HEAP_BYTES) {
  if (v8.getHeapStatistics().used_heap_size <= minHeapBytes) return false;
  if (fullGc === null) {
    const exposed = /** @type {{ gc?: unknown }} */ (globalThis).gc;
    if (typeof exposed === "function") {
      fullGc = /** @type {() => void} */ (exposed);
    } else {
      v8.setFlagsFromString("--expose-gc");
      fullGc = /** @type {() => void} */ (vm.runInNewContext("gc"));
    }
  }
  fullGc();
  return true;
}

/**
 * Error thrown when heap usage remains above threshold after backpressure, flushing, and recycling,
 * or when a stage stalls past its heartbeat timeout. Progress up to the last committed batch is durable.
 */
export class ResumablePipelineError extends Error {
  /**
   * @param {string} message
   * @param {{ code: string, stage: string, resumable: boolean }} meta
   */
  constructor(message, meta) {
    super(message);
    this.name = "ResumablePipelineError";
    this.code = meta.code;
    this.stage = meta.stage;
    this.resumable = meta.resumable;
  }
}

/**
 * Monitor V8 heap usage against the configured limit and coordinate backpressure/flush/recycle.
 * @param {{
 *   stage: string,
 *   heapLimitBytes?: number,
 *   highWaterRatio?: number,
 *   onPressure?: () => Promise<void>|void,
 * }} options
 */
export function createMemoryGuard(options) {
  const heapLimitBytes =
    options.heapLimitBytes ?? v8.getHeapStatistics().heap_size_limit;
  const highWaterRatio = options.highWaterRatio ?? 0.8;
  let peakRssBytes = process.memoryUsage().rss;
  let pressureEvents = 0;

  /**
   * Sample memory and invoke `onPressure` when heapUsed exceeds `highWaterRatio * heapLimitBytes`.
   * Throws `ResumablePipelineError` if heap remains above threshold after relief.
   */
  async function check() {
    const usage = process.memoryUsage();
    if (usage.rss > peakRssBytes) peakRssBytes = usage.rss;

    if (usage.heapUsed > heapLimitBytes * highWaterRatio) {
      pressureEvents += 1;
      if (options.onPressure) {
        await options.onPressure();
      }
      if (typeof globalThis.gc === "function") {
        globalThis.gc();
      }
      const after = process.memoryUsage();
      if (after.rss > peakRssBytes) peakRssBytes = after.rss;
      if (after.heapUsed > heapLimitBytes * highWaterRatio) {
        throw new ResumablePipelineError(
          `Heap usage (${Math.round(after.heapUsed / 1_048_576)} MiB) remained above ${Math.round(highWaterRatio * 100)}% of limit (${Math.round(heapLimitBytes / 1_048_576)} MiB) during ${options.stage}; progress is checkpointed and resumable`,
          { code: "MEMORY_PRESSURE", stage: options.stage, resumable: true },
        );
      }
    }
  }

  function stats() {
    return {
      peakRssBytes,
      peakRssMb: Number((peakRssBytes / 1_048_576).toFixed(2)),
      pressureEvents,
      heapLimitBytes,
    };
  }

  return { check, stats };
}

/**
 * Track progress heartbeats (items/sec, RSS) and detect stuck stages.
 * @param {{
 *   stage: string,
 *   intervalMs?: number,
 *   stuckTimeoutMs?: number,
 *   onHeartbeat?: (info: { stage: string, processed: number, ratePerSec: number, rssMb: number }) => void,
 *   onStuck?: (err: ResumablePipelineError) => void,
 * }} options
 */
export function createHeartbeatMonitor(options) {
  const intervalMs = options.intervalMs ?? 5_000;
  const stuckTimeoutMs = options.stuckTimeoutMs ?? 120_000;
  const startedAt = Date.now();
  let lastBeatAt = startedAt;
  let processed = 0;

  const timer = setInterval(() => {
    const now = Date.now();
    if (now - lastBeatAt > stuckTimeoutMs) {
      clearInterval(timer);
      const err = new ResumablePipelineError(
        `Stage ${options.stage} made no progress for ${stuckTimeoutMs} ms; aborting with checkpoint intact`,
        { code: "STAGE_STUCK", stage: options.stage, resumable: true },
      );
      if (options.onStuck) options.onStuck(err);
      return;
    }

    const elapsedSec = Math.max(0.001, (now - startedAt) / 1000);
    const rssMb = Number((process.memoryUsage().rss / 1_048_576).toFixed(2));
    if (options.onHeartbeat) {
      options.onHeartbeat({
        stage: options.stage,
        processed,
        ratePerSec: Number((processed / elapsedSec).toFixed(2)),
        rssMb,
      });
    }
  }, intervalMs);

  timer.unref();

  /** @param {number} [delta] */
  function beat(delta = 1) {
    processed += delta;
    lastBeatAt = Date.now();
  }

  function stop() {
    clearInterval(timer);
  }

  return { beat, stop };
}

/**
 * Attach SIGINT/SIGTERM listeners to an AbortController so indexing can flush and checkpoint
 * cleanly. A second signal exits immediately (status 130/143).
 * @param {() => void} [onSignal]
 * @returns {{ signal: AbortSignal, isInterrupted: () => boolean, dispose: () => void }}
 */
export function createSignalCoordinator(onSignal) {
  const controller = new AbortController();
  let interrupted = false;

  /** @param {NodeJS.Signals} signal */
  const handler = (signal) => {
    if (interrupted) {
      // Second signal: give up on the graceful drain. Committed batches are durable
      // (SQLite WAL), so the next run resumes from the last checkpoint.
      dispose();
      process.exit(signal === "SIGINT" ? 130 : 143);
    }
    interrupted = true;
    controller.abort();
    if (onSignal) onSignal();
  };

  process.on("SIGINT", handler);
  process.on("SIGTERM", handler);

  function dispose() {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  }

  return {
    signal: controller.signal,
    isInterrupted: () => interrupted,
    dispose,
  };
}

/**
 * Run a stage written as a generator to completion synchronously. Stages yield
 * after each durable checkpoint (a committed batch); the generator's return value
 * is the stage result.
 * @template T
 * @param {Generator<unknown, T, void>} steps
 * @returns {T}
 */
export function runStepsSync(steps) {
  while (true) {
    const next = steps.next();
    if (next.done) return next.value;
  }
}

/**
 * Run a generator stage cooperatively: yield to the event loop between steps so
 * signals, timers and heartbeats are serviced, stop at the next step boundary when
 * `signal` aborts, and check memory after each step.
 *
 * On abort the generator is closed with `return()`, so its `finally` blocks run;
 * work after the last committed checkpoint is discarded and redone by the next run.
 * @template T
 * @param {Generator<unknown, T, void>} steps
 * @param {{ stage: string, signal?: AbortSignal, heapLimitBytes?: number, onHeartbeat?: (info: { stage: string, processed: number, ratePerSec: number, rssMb: number }) => void }} options
 * @returns {Promise<{ interrupted: true, result: null } | { interrupted: false, result: T }>}
 */
export async function runStepsCooperative(steps, options) {
  const heartbeat = createHeartbeatMonitor({
    stage: options.stage,
    onHeartbeat: options.onHeartbeat,
  });
  const memoryGuard = createMemoryGuard({
    stage: options.stage,
    heapLimitBytes: options.heapLimitBytes,
  });
  try {
    while (true) {
      if (options.signal?.aborted) {
        steps.return(/** @type {any} */ (undefined));
        return { interrupted: true, result: null };
      }
      const next = steps.next();
      if (next.done) return { interrupted: false, result: next.value };
      heartbeat.beat(1);
      await memoryGuard.check();
      await new Promise((resolve) => setImmediate(resolve));
    }
  } finally {
    heartbeat.stop();
  }
}
