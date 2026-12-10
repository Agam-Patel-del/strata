// @ts-check

/**
 * Compute the visible slice window for a virtualized timeline list.
 * Runs in O(1) time regardless of whether totalCount is 10 or 100,000.
 * @param {number} totalCount
 * @param {number} scrollTop
 * @param {number} viewportHeight
 * @param {number} rowHeight
 * @param {number} [overscan]
 * @returns {{ startIndex: number, endIndex: number, offsetTop: number, totalHeight: number }}
 */
export function computeVisibleWindow(
  totalCount,
  scrollTop,
  viewportHeight,
  rowHeight,
  overscan = 6,
) {
  const safeRowHeight = Math.max(1, rowHeight);
  const safeTotal = Math.max(0, totalCount);
  const totalHeight = safeTotal * safeRowHeight;

  if (safeTotal === 0) {
    return { startIndex: 0, endIndex: 0, offsetTop: 0, totalHeight: 0 };
  }

  const rawStart = Math.floor(Math.max(0, scrollTop) / safeRowHeight);
  const visibleCount = Math.ceil(Math.max(1, viewportHeight) / safeRowHeight);
  const startIndex = Math.max(0, rawStart - overscan);
  const endIndex = Math.min(safeTotal, rawStart + visibleCount + overscan);

  return {
    startIndex,
    endIndex,
    offsetTop: startIndex * safeRowHeight,
    totalHeight,
  };
}
