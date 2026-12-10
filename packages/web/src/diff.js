// @ts-check

/**
 * @typedef {object} DiffLine
 * @property {'context'|'add'|'remove'} kind
 * @property {string} text
 * @property {number|null} oldLine
 * @property {number|null} newLine
 */

/**
 * Compute a deterministic line-by-line diff between two symbol source slices.
 * Bounds DP table size to prevent blowups on huge symbols.
 * @param {string|null} beforeText
 * @param {string|null} afterText
 * @returns {DiffLine[]}
 */
export function computeLineDiff(beforeText, afterText) {
  const a = beforeText ? beforeText.split(/\r?\n/) : [];
  const b = afterText ? afterText.split(/\r?\n/) : [];

  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) {
    return b.map((text, idx) => ({
      kind: "add",
      text,
      oldLine: null,
      newLine: idx + 1,
    }));
  }
  if (b.length === 0) {
    return a.map((text, idx) => ({
      kind: "remove",
      text,
      oldLine: idx + 1,
      newLine: null,
    }));
  }

  // Guard DP size for very large functions
  if (a.length * b.length > 250_000) {
    return [
      ...a.map((text, idx) => ({
        kind: /** @type {const} */ ("remove"),
        text,
        oldLine: idx + 1,
        newLine: null,
      })),
      ...b.map((text, idx) => ({
        kind: /** @type {const} */ ("add"),
        text,
        oldLine: null,
        newLine: idx + 1,
      })),
    ];
  }

  const m = a.length;
  const n = b.length;
  /** @type {Int32Array[]} */
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = 1 + dp[i + 1][j + 1];
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  /** @type {DiffLine[]} */
  const result = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      result.push({
        kind: "context",
        text: a[i],
        oldLine: i + 1,
        newLine: j + 1,
      });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({
        kind: "remove",
        text: a[i],
        oldLine: i + 1,
        newLine: null,
      });
      i += 1;
    } else {
      result.push({
        kind: "add",
        text: b[j],
        oldLine: null,
        newLine: j + 1,
      });
      j += 1;
    }
  }
  while (i < m) {
    result.push({
      kind: "remove",
      text: a[i],
      oldLine: i + 1,
      newLine: null,
    });
    i += 1;
  }
  while (j < n) {
    result.push({
      kind: "add",
      text: b[j],
      oldLine: null,
      newLine: j + 1,
    });
    j += 1;
  }

  return result;
}
