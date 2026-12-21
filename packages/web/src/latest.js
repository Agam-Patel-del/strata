// @ts-check

/**
 * Keeps track of which request is current, so a slow answer to an earlier
 * selection never replaces the answer to the one now shown.
 *
 * - `next()` starts a request and returns its check: true while no later request
 *   started and nothing invalidated it.
 * - `peek()` returns the check for the current request without starting one, for
 *   work that continues it (a further page of the history now shown).
 * - `invalidate()` makes every outstanding check false.
 */
export function createRequestGate() {
  let generation = 0;
  /** @param {number} mine */
  const checkFor = (mine) => () => mine === generation;
  return {
    next() {
      generation += 1;
      return checkFor(generation);
    },
    peek() {
      return checkFor(generation);
    },
    invalidate() {
      generation += 1;
    },
  };
}
