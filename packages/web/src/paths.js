// @ts-check

/**
 * Test code: a `*.test.*` / `*.spec.*` file, or anything under a tests,
 * __tests__, __mocks__, spec, e2e or fixtures folder.
 */
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/i;
const TEST_DIR =
  /(^|\/)(__tests__|__mocks__|tests?|spec|e2e|fixtures?|__fixtures__)\//i;

/**
 * Whether a path holds test code.
 * @param {string} path
 */
export function isTestPath(path) {
  return TEST_FILE.test(path) || TEST_DIR.test(path);
}

/**
 * The first `n` rows to list, without test code unless `includeTests`. When
 * every row is test code, the rows are kept: an empty list would hide that
 * the repository only changed its tests. `hidden` counts the rows left out.
 * @template {{ path: string }} T
 * @param {ReadonlyArray<T>} rows
 * @param {boolean} includeTests
 * @param {number} n
 * @returns {{ rows: T[], hidden: number }}
 */
export function withoutTests(rows, includeTests, n) {
  if (includeTests) return { rows: rows.slice(0, n), hidden: 0 };
  const kept = rows.filter((r) => !isTestPath(r.path));
  if (kept.length === 0) return { rows: rows.slice(0, n), hidden: 0 };
  return { rows: kept.slice(0, n), hidden: rows.length - kept.length };
}
