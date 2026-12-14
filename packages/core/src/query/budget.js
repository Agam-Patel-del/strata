// @ts-check

/**
 * A wall-clock budget shared by the steps of one query.
 * @param {number} budgetMs
 */
export function createQueryBudget(budgetMs) {
  // Infinity: no deadline (callers outside the server).
  const deadline = Date.now() + Math.max(0, budgetMs);
  // A non-positive budget allows no work at all.
  let exceeded = budgetMs <= 0;
  return {
    /** True once the deadline has passed; sticky. */
    expired() {
      if (!exceeded && Date.now() > deadline) exceeded = true;
      return exceeded;
    },
    get exceeded() {
      return exceeded;
    },
  };
}

/**
 * Step a prepared statement row by row (`stmt.iterate`) until `maxRows` rows are
 * collected or the budget expires. The deadline is checked between rows, so a query
 * stops within one row step of it; queries should be index-driven so each step is
 * short. `partial` is true when the budget, not the data, ended the scan.
 * @template T
 * @param {import("better-sqlite3").Statement} stmt
 * @param {unknown[]} params
 * @param {{ maxRows: number, budget: ReturnType<typeof createQueryBudget> }} options
 * @returns {{ rows: T[], partial: boolean }}
 */
export function collectWithBudget(stmt, params, options) {
  /** @type {T[]} */
  const rows = [];
  if (options.budget.expired()) return { rows, partial: true };
  const iterator = /** @type {IterableIterator<T>} */ (stmt.iterate(...params));
  let partial = false;
  try {
    for (const row of iterator) {
      rows.push(row);
      if (rows.length >= options.maxRows) break;
      if ((rows.length & 63) === 0 && options.budget.expired()) {
        partial = true;
        break;
      }
    }
  } finally {
    iterator.return?.();
  }
  return { rows, partial };
}
