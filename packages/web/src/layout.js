// @ts-check

/**
 * Resizable panes: the files rail, the suspects column and the timeline beside
 * the change. A size is null until the person drags it, so the defaults in the
 * stylesheet (which follow the window width) apply until then.
 */

/** @typedef {"rail" | "side" | "timeline"} PaneId */
/** @typedef {Record<PaneId, number|null>} PaneSizes */

const SIZES_KEY = "strata.sizes";

/** Smallest and largest width of each pane, in CSS pixels. */
export const PANE_BOUNDS = /** @type {const} */ ({
  rail: { min: 200, max: 640 },
  side: { min: 280, max: 640 },
  timeline: { min: 300, max: 1100 },
});

/**
 * Clamps a width to a pane's bounds and, when given, to the room available
 * (`room` is the most the pane may take; the bounds' minimum still wins).
 * @param {PaneId} pane
 * @param {number} width
 * @param {number} [room]
 * @returns {number}
 */
export function clampPane(pane, width, room = Infinity) {
  const { min, max } = PANE_BOUNDS[pane];
  const upper = Math.max(min, Math.min(max, room));
  if (!Number.isFinite(width)) return min;
  return Math.round(Math.min(upper, Math.max(min, width)));
}

/** @returns {PaneSizes} */
export function readPaneSizes() {
  /** @type {PaneSizes} */
  const sizes = { rail: null, side: null, timeline: null };
  try {
    const stored = JSON.parse(
      globalThis.localStorage?.getItem(SIZES_KEY) ?? "null",
    );
    if (stored && typeof stored === "object") {
      for (const pane of /** @type {PaneId[]} */ (Object.keys(sizes))) {
        const v = stored[pane];
        if (typeof v === "number" && Number.isFinite(v))
          sizes[pane] = clampPane(pane, v);
      }
    }
  } catch {
    // storage unavailable or malformed: defaults
  }
  return sizes;
}

/** @param {PaneSizes} sizes */
export function writePaneSizes(sizes) {
  try {
    globalThis.localStorage?.setItem(SIZES_KEY, JSON.stringify(sizes));
  } catch {
    // storage unavailable
  }
}
