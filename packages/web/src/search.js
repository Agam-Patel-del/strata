// @ts-check

/**
 * Debounced search that keeps only the latest answer. Each `update` restarts the
 * wait; when typing pauses for `delayMs`, `search` runs once with the last query.
 * A response that arrives after a newer `update` (or `cancel`) is dropped, so a slow
 * answer to an old query never replaces the answer to the current one.
 * @template T
 * @param {{
 *   search: (query: string) => Promise<T>,
 *   onResult: (query: string, result: T) => void,
 *   onError: (error: unknown) => void,
 *   delayMs?: number,
 * }} options
 */
export function createLatestSearch({
  search,
  onResult,
  onError,
  delayMs = 150,
}) {
  /** @type {ReturnType<typeof setTimeout>|null} */
  let timer = null;
  let generation = 0;

  const cancel = () => {
    generation += 1;
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  return {
    /** @param {string} query */
    update(query) {
      cancel();
      const mine = generation;
      timer = setTimeout(() => {
        timer = null;
        search(query).then(
          (result) => {
            if (mine === generation) onResult(query, result);
          },
          (err) => {
            if (mine === generation) onError(err);
          },
        );
      }, delayMs);
    },
    cancel,
  };
}
