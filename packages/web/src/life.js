// @ts-check

import { leafName } from "./format.js";

/**
 * Geometry for the Life chart: a symbol's size over real time, one stepped
 * layer per version in its change class's color. Pure functions; the
 * component (`components/LifeChart.js`) only draws what these return.
 */

const DAY = 86_400;

/**
 * @typedef {{ id: number, t: number, authoredAt: number, lines: number, cls: string, oid: string, message: string, path: string, name: string, author: string }} LifePoint
 * `t` is the plotted time: the author date, but never earlier than the
 * previous version's (author dates can run backwards after a rebase, while
 * versions are in commit order). `authoredAt` keeps the real date for labels.
 */

/**
 * One point per version, oldest first.
 * @param {ReadonlyArray<{ id: number, authored_at?: number|null, start_line?: number|null, end_line?: number|null, change_class?: string|null, commit_oid?: string, message?: string|null, path?: string, qualified_name?: string, author_name?: string|null }>} versions oldest first
 * @returns {LifePoint[]}
 */
export function lifePoints(versions) {
  /** @type {LifePoint[]} */
  const points = [];
  let last = -Infinity;
  for (const v of versions) {
    const authoredAt = v.authored_at ?? 0;
    const t = Math.max(authoredAt, last);
    last = t;
    const lines =
      v.start_line != null && v.end_line != null
        ? Math.max(1, v.end_line - v.start_line + 1)
        : 1;
    points.push({
      id: v.id,
      t,
      authoredAt,
      lines,
      cls: v.change_class ?? "unknown",
      oid: v.commit_oid ?? "",
      message: v.message ?? "",
      path: v.path ?? "",
      name: v.qualified_name ?? "",
      author: v.author_name ?? "unknown",
    });
  }
  return points;
}

/**
 * The time domain: from the first version to `endTs` (the repository's last
 * commit), widened to at least a day so a single version still has room.
 * @param {ReadonlyArray<LifePoint>} points
 * @param {number|null|undefined} endTs
 * @returns {{ t0: number, t1: number }}
 */
export function timeDomain(points, endTs) {
  if (points.length === 0) return { t0: 0, t1: DAY };
  const t0 = points[0].t;
  const t1 = Math.max(points[points.length - 1].t, endTs ?? 0);
  return t1 - t0 < DAY ? { t0: t0 - DAY / 2, t1: t0 + DAY / 2 } : { t0, t1 };
}

/**
 * `1 line`, `309 lines`.
 * @param {number} n
 */
export function linesLabel(n) {
  return `${n.toLocaleString("en-US")} line${n === 1 ? "" : "s"}`;
}

/**
 * A round upper bound for the size axis, so the top label reads as a number
 * someone would pick (120, 350, 2,000) and the tallest layer never touches it.
 * @param {number} n
 */
export function niceMax(n) {
  if (!(n > 0)) return 10;
  const target = n * 1.08;
  const mag = 10 ** Math.floor(Math.log10(target));
  for (const step of [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) {
    const value = Math.round(step * mag);
    if (value >= target) return value;
  }
  return Math.ceil(10 * mag);
}

/**
 * Index of the point whose x is closest to `x` (`xs` ascending). Among equal
 * distances, the later version wins, since it is drawn on top.
 * @param {ReadonlyArray<number>} xs
 * @param {number} x
 */
export function nearestIndex(xs, x) {
  if (xs.length === 0) return -1;
  let lo = 0;
  let hi = xs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  // lo: first x >= target. Compare with its left neighbour; ties go right,
  // to the last of a run of equal xs.
  let best = lo;
  if (lo > 0 && x - xs[lo - 1] < xs[lo] - x) best = lo - 1;
  while (best + 1 < xs.length && xs[best + 1] === xs[best]) best += 1;
  return best;
}

/**
 * The stepped layers: each version holds its size from its own time to the
 * next version's (the last one to `xEnd`). One rectangle per version, in its
 * class's color, plus one outline through all of them.
 * @param {ReadonlyArray<LifePoint>} points
 * @param {(t: number) => number} xOf
 * @param {(lines: number) => number} yOf
 * @param {number} xEnd
 * @returns {{ layers: Array<{ id: number, cls: string, x: number, w: number, y: number }>, outline: string }}
 */
export function stepLayers(points, xOf, yOf, xEnd) {
  /** @type {Array<{ id: number, cls: string, x: number, w: number, y: number }>} */
  const layers = [];
  let outline = "";
  points.forEach((p, i) => {
    const x = xOf(p.t);
    const next = i + 1 < points.length ? xOf(points[i + 1].t) : xEnd;
    const y = yOf(p.lines);
    layers.push({ id: p.id, cls: p.cls, x, w: Math.max(0, next - x), y });
    outline += `${i === 0 ? "M" : "L"}${r(x)} ${r(y)}L${r(next)} ${r(y)}`;
  });
  return { layers, outline };
}

/** @param {number} n */
function r(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Places suspect badges above their versions without overlap. Badges closer
 * than `gap` form a cluster, laid side by side (in time order, so leader lines
 * never cross) and centered over the cluster, kept inside [minX, maxX]. Each
 * keeps its version's position, for the leader line.
 * @template {{ x: number, y: number }} T
 * @param {ReadonlyArray<T>} items
 * @param {number} gap badge pitch
 * @param {number} minX
 * @param {number} maxX
 * @returns {Array<T & { bx: number }>}
 */
export function spreadBadges(items, gap, minX, maxX) {
  const sorted = [...items].sort((a, b) => a.x - b.x);
  /** @type {Array<Array<T>>} */
  const clusters = [];
  for (const item of sorted) {
    const cluster = clusters[clusters.length - 1];
    if (cluster && item.x - cluster[cluster.length - 1].x < gap) {
      cluster.push(item);
    } else {
      clusters.push([item]);
    }
  }
  /** @type {Array<T & { bx: number }>} */
  const placed = [];
  let floor = -Infinity;
  for (const cluster of clusters) {
    const mid = (cluster[0].x + cluster[cluster.length - 1].x) / 2;
    const span = (cluster.length - 1) * gap;
    let start = mid - span / 2;
    start = Math.min(start, maxX - span);
    start = Math.max(start, minX, floor);
    cluster.forEach((item, i) => placed.push({ ...item, bx: start + i * gap }));
    floor = start + span + gap;
  }
  return placed;
}

/** Lineage edge types that change where or what a symbol is. */
export const LINEAGE_EVENTS = new Set(["moved", "renamed", "split", "merged"]);

/**
 * What a version's lineage edge did, in a few words: "Moved from a/b.ts",
 * "Renamed from parse". Null for an ordinary edit.
 * @param {ReadonlyArray<LifePoint>} points
 * @param {number} i
 * @param {{ type: string }|null|undefined} edge the edge into points[i]
 */
export function lineageEvent(points, i, edge) {
  if (!edge || !LINEAGE_EVENTS.has(edge.type)) return null;
  const prev = i > 0 ? points[i - 1] : null;
  if (edge.type === "moved") {
    return prev && prev.path && prev.path !== points[i].path
      ? `Moved from ${prev.path}`
      : "Moved";
  }
  if (edge.type === "renamed") {
    const before = prev ? leafName(prev.name) : "";
    return before && before !== leafName(points[i].name)
      ? `Renamed from ${before}`
      : "Renamed";
  }
  return edge.type === "split"
    ? "Split from a larger symbol"
    : "Merged with another symbol";
}

/**
 * The time window for a zoom onto [a, b]: the period with a margin of 6% on
 * each side, at least two weeks wide, and never past the whole life.
 * @param {number} a
 * @param {number} b
 * @param {{ t0: number, t1: number }} full
 * @returns {{ t0: number, t1: number }}
 */
export function zoomWindow(a, b, full) {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const span = Math.max(hi - lo, 14 * DAY);
  const mid = (lo + hi) / 2;
  const half = (span * 1.12) / 2;
  let t0 = mid - half;
  let t1 = mid + half;
  if (t0 < full.t0) {
    t1 = Math.min(full.t1, t1 + (full.t0 - t0));
    t0 = full.t0;
  }
  if (t1 > full.t1) {
    t0 = Math.max(full.t0, t0 - (t1 - full.t1));
    t1 = full.t1;
  }
  return { t0, t1 };
}
