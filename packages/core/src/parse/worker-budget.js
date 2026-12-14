// @ts-check

const MIB = 1_048_576;

/**
 * Resident memory one more busy parse worker is assumed to add until a larger
 * cost is observed. Each worker holds its own V8 heap (16 MB young generation,
 * ~30-60 MB old generation), the 32 MB tree-sitter WASM memory and compiled
 * grammars, plus a share of the allocator arenas of V8's background threads.
 * Measured per added worker: ky 131 MB, express 198 MB, zod 190-221 MB, React
 * 213 MB (bench:real, Node 26, glibc).
 */
export const PARSE_WORKER_ESTIMATE_MB = 200;

/** Growth leaves this fraction of the budget free for parses of large files. */
const GROWTH_HEADROOM = 0.1;

/**
 * After a drop, RSS must rise by this fraction of the budget above its level at
 * the drop before another worker is dropped.
 */
const DROP_RISE_FRACTION = 0.05;

/**
 * Sizes the parse worker pool to a process RSS budget.
 *
 * Memory a worker used is mostly not returned to the OS when the worker exits
 * (V8 keeps freed pages pooled, and glibc keeps the arenas of V8's background
 * threads), so shrinking a pool that went over budget recovers little. The pool
 * therefore starts with the workers the budget fits at `PARSE_WORKER_ESTIMATE_MB`
 * each (at least one; four under the default budget, so short incremental runs
 * start in parallel) and grows from there: after each window of `windowTasks`
 * finished parses, it adds as many workers as the window's peak RSS plus their
 * cost leaves room for under the budget less `GROWTH_HEADROOM`, but at most
 * doubles, so each step is measured before the next. The cost per worker is
 * raised to the RSS growth observed per added worker. If RSS goes over the
 * budget anyway, the pool drops one worker (never below one) and stops growing
 * for the rest of the run. It drops another only if, a full window later, RSS is
 * over the budget and has risen by `DROP_RISE_FRACTION` of the budget since the
 * last drop. RSS that merely stays up is memory the dropped worker left retained,
 * which further drops would not recover: on React, dropping while RSS stayed
 * over the budget shrank the pool to one worker and slowed the pass from 340 s
 * to 517 s. Runaway growth is still met by a drop per window, and by the heap
 * guard of the symbol pass.
 *
 * `afterTask()` is called after each finished parse; when it returns true the
 * caller drains the pool and recreates it with `workers()` threads.
 * @param {{ maxWorkers: number, budgetMb: number, windowTasks?: number, readRssBytes?: () => number }} options
 */
export function createWorkerBudget(options) {
  const readRss = options.readRssBytes ?? (() => process.memoryUsage.rss());
  const windowTasks = options.windowTasks ?? 50;
  const budgetBytes = options.budgetMb * MIB;
  const growthLimitBytes = budgetBytes * (1 - GROWTH_HEADROOM);
  let workerCostBytes = PARSE_WORKER_ESTIMATE_MB * MIB;
  let peakRssBytes = readRss();
  let workers = Math.max(
    1,
    Math.min(
      options.maxWorkers,
      Math.floor((growthLimitBytes - peakRssBytes) / workerCostBytes),
    ),
  );
  const initialWorkers = workers;
  let maxReached = workers;
  let windowPeakBytes = 0;
  let windowCount = 0;
  /** Window peak before the last growth and the workers it added, to measure their cost. */
  let lastGrowth = /** @type {{ peakBefore: number, added: number }|null} */ (
    null
  );
  let frozen = false;
  /** Samples to wait after a drop before RSS can cause another. */
  let settleRemaining = 0;
  /** RSS when the last worker was dropped; null before the first drop. */
  let rssAtLastDrop = /** @type {number|null} */ (null);
  const dropRiseBytes = budgetBytes * DROP_RISE_FRACTION;
  let dropsHeld = 0;
  let resizes = 0;
  let overBudgetSamples = 0;

  /**
   * Sample RSS after a finished parse.
   * @returns {boolean} true when the pool should be recreated with `workers()` threads
   */
  function afterTask() {
    const rss = readRss();
    if (rss > peakRssBytes) peakRssBytes = rss;
    if (rss > windowPeakBytes) windowPeakBytes = rss;
    windowCount += 1;

    if (settleRemaining > 0) settleRemaining -= 1;
    if (rss > budgetBytes) {
      overBudgetSamples += 1;
      frozen = true;
      if (workers > 1 && settleRemaining === 0) {
        if (rssAtLastDrop !== null && rss <= rssAtLastDrop + dropRiseBytes) {
          // Not rising since the last drop: retained memory. Look again a
          // window later.
          dropsHeld += 1;
          settleRemaining = windowTasks;
        } else {
          workers -= 1;
          resizes += 1;
          rssAtLastDrop = rss;
          settleRemaining = windowTasks;
          windowPeakBytes = 0;
          windowCount = 0;
          return true;
        }
      }
    }
    if (windowCount < windowTasks) return false;

    if (lastGrowth !== null) {
      workerCostBytes = Math.max(
        workerCostBytes,
        (windowPeakBytes - lastGrowth.peakBefore) / lastGrowth.added,
      );
      lastGrowth = null;
    }
    const fits = Math.floor(
      (growthLimitBytes - windowPeakBytes) / workerCostBytes,
    );
    const added = frozen
      ? 0
      : Math.max(0, Math.min(fits, workers, options.maxWorkers - workers));
    if (added > 0) {
      lastGrowth = { peakBefore: windowPeakBytes, added };
      workers += added;
      maxReached = Math.max(maxReached, workers);
      resizes += 1;
    }
    windowPeakBytes = 0;
    windowCount = 0;
    return added > 0;
  }

  function stats() {
    return {
      budgetMb: options.budgetMb,
      maxWorkers: options.maxWorkers,
      initialWorkers,
      workersReached: maxReached,
      finalWorkers: workers,
      resizes,
      overBudgetSamples,
      dropsHeld,
      workerCostMb: Number((workerCostBytes / MIB).toFixed(1)),
      peakRssMb: Number((peakRssBytes / MIB).toFixed(1)),
    };
  }

  return { workers: () => workers, afterTask, stats };
}
