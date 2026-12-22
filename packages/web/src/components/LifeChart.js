// @ts-check

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { classInfo } from "../classes.js";
import { formatDate, shortOid, subjectOf } from "../format.js";
import { createLens, passesFilters, useLens } from "../lens.js";
import {
  LINEAGE_EVENTS,
  lifePoints,
  lineageEvent,
  linesLabel,
  nearestIndex,
  niceMax,
  spreadBadges,
  stepLayers,
  timeDomain,
  zoomWindow,
} from "../life.js";
import { timeTicks } from "../timeaxis.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/** Plot height and insets, in px. */
const HEIGHT = 128;
const TOP = 22; // room for suspect badges above the tallest layer
const AXIS = 22; // tick labels under the baseline
const PAD_X = 14;
/** Width of the hatched band that stands for versions not loaded yet. */
const OLDER_W = 26;
/** Distance between the centers of neighbouring suspect badges. */
const BADGE_GAP = 19;
/** Pointer travel that turns a press into a drag. */
const DRAG_PX = 5;

/**
 * A symbol's life on one strip: real time across, size in lines up. Each
 * version is a layer in its change class's color that holds until the next
 * version, with a node where it was committed. The top five suspects carry
 * their numbered badges, moves and renames a marker on the baseline, the
 * selected version a cursor, and the compared range (From A to B) a band.
 *
 * Click selects the nearest version, dragging across a period compares its
 * first and last versions, and arrow keys step. A compared period can be
 * zoomed into. The pointer and the timeline's filters are shared with the
 * timeline through `lens`. While replaying, the life grows up to the version
 * shown, over a faint outline of what is to come.
 * @param {{
 *   versions: ReadonlyArray<any>,
 *   selectedVersionId: number|null,
 *   compareFromId: number|null,
 *   compareToId: number|null,
 *   suspectRanks: Map<string, number>,
 *   edgesByTo?: Map<number, { type: string }>,
 *   hasOlder: boolean,
 *   endTs: number|null,
 *   replaying?: boolean,
 *   lens?: import("../lens.js").Lens,
 *   onSelect: (id: number) => void,
 *   onRange: (fromId: number, toId: number) => void,
 * }} props
 */
export function LifeChart({
  versions,
  selectedVersionId,
  compareFromId,
  compareToId,
  suspectRanks,
  edgesByTo = new Map(),
  hasOlder,
  endTs,
  replaying = false,
  lens: sharedLens,
  onSelect,
  onRange,
}) {
  const ownLens = useMemo(createLens, []);
  const lens = sharedLens ?? ownLens;
  const hoverId = useLens(lens, (s) => s.hoverId);
  const hoverFrom = useLens(lens, (s) => s.hoverFrom);
  const hidden = useLens(lens, (s) => s.hidden);
  const author = useLens(lens, (s) => s.author);
  const clipId = useId().replace(/:/g, "");

  const plotRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const [width, setWidth] = useState(760);
  useEffect(() => {
    const el = plotRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [versions.length === 0]);

  const [zoom, setZoom] = useState(
    /** @type {{ t0: number, t1: number }|null} */ (null),
  );
  const [brush, setBrush] = useState(
    /** @type {{ x0: number, x1: number }|null} */ (null),
  );
  const press = useRef(/** @type {{ x: number }|null} */ (null));

  const points = useMemo(() => lifePoints(versions), [versions]);
  const full = timeDomain(points, endTs);
  const dom = zoom ?? full;
  // The unloaded-history band belongs at the start of the whole life.
  const showOlder = hasOlder && dom.t0 <= full.t0;
  const left = PAD_X + (showOlder ? OLDER_W : 0);
  const right = width - PAD_X;
  const base = HEIGHT - AXIS;
  const maxLines = niceMax(Math.max(1, ...points.map((p) => p.lines)));
  const xOf = (/** @type {number} */ t) =>
    left + ((t - dom.t0) / (dom.t1 - dom.t0)) * (right - left);
  const yOf = (/** @type {number} */ lines) =>
    base - (lines / maxLines) * (base - TOP);
  const xs = points.map((p) => xOf(p.t));
  const inView = (/** @type {number} */ x) =>
    x >= left - 0.5 && x <= right + 0.5;
  const { layers, outline } = stepLayers(points, xOf, yOf, xOf(full.t1));
  const ticks = timeTicks(dom.t0, dom.t1, Math.max(2, Math.floor(width / 92)));

  const selectedIdx = points.findIndex((p) => p.id === selectedVersionId);
  const fromIdx = points.findIndex((p) => p.id === compareFromId);
  const toIdx = points.findIndex((p) => p.id === compareToId);
  // The band shows a compared range only when it spans more than one step;
  // selecting a version compares it with the one before, which the cursor
  // already shows.
  const range =
    fromIdx >= 0 && toIdx > fromIdx && toIdx - fromIdx > 1
      ? { from: fromIdx, to: toIdx }
      : null;
  const hoverIdx =
    hoverId === null ? -1 : points.findIndex((p) => p.id === hoverId);
  // While replaying, the life is drawn up to the end of the version shown.
  const growTo =
    replaying && selectedIdx >= 0
      ? selectedIdx + 1 < points.length
        ? xs[selectedIdx + 1]
        : right
      : null;

  // The top five suspects in view, spread so nearby badges do not overlap.
  const badges = spreadBadges(
    points.flatMap((p, i) => {
      const rank = suspectRanks.get(p.oid);
      return rank && rank <= 5 && inView(xs[i])
        ? [{ id: p.id, rank, x: xs[i], y: yOf(p.lines) }]
        : [];
    }),
    BADGE_GAP,
    left + 8,
    right - 8,
  );
  // The scale label takes whichever end the badges leave free.
  const scaleRight =
    badges.some((b) => b.bx < left + 80) &&
    !badges.some((b) => b.bx > right - 80);

  /** @param {React.PointerEvent} e */
  const localX = (e) => {
    const rect = /** @type {HTMLElement} */ (
      e.currentTarget
    ).getBoundingClientRect();
    return Math.min(right, Math.max(left, e.clientX - rect.left));
  };
  const setHover = (/** @type {number} */ i) =>
    lens.set(
      i < 0
        ? { hoverId: null, hoverFrom: null }
        : { hoverId: points[i].id, hoverFrom: "chart" },
    );
  const clearHover = () => {
    if (lens.get().hoverFrom === "chart")
      lens.set({ hoverId: null, hoverFrom: null });
  };

  /** @param {React.PointerEvent} e */
  const onPointerDown = (e) => {
    if (e.button !== 0 || points.length === 0) return;
    try {
      /** @type {HTMLElement} */ (e.currentTarget).setPointerCapture(
        e.pointerId,
      );
    } catch {
      // A pointer the browser no longer tracks: the drag still works inside.
    }
    press.current = { x: localX(e) };
  };
  /** @param {React.PointerEvent} e */
  const onPointerMove = (e) => {
    const x = localX(e);
    const start = press.current;
    if (start && Math.abs(x - start.x) >= DRAG_PX) {
      setBrush({ x0: Math.min(start.x, x), x1: Math.max(start.x, x) });
      clearHover();
      return;
    }
    if (!start) setHover(nearestIndex(xs, x));
  };
  /** @param {React.PointerEvent} e */
  const onPointerUp = (e) => {
    const start = press.current;
    press.current = null;
    if (!start) return;
    const x = localX(e);
    setBrush(null);
    if (Math.abs(x - start.x) >= DRAG_PX) {
      const a = nearestIndex(xs, Math.min(start.x, x));
      const b = nearestIndex(xs, Math.max(start.x, x));
      if (a >= 0 && b > a) {
        onRange(points[a].id, points[b].id);
        return;
      }
    }
    const i = nearestIndex(xs, x);
    if (i >= 0) onSelect(points[i].id);
  };

  const zoomToRange = () => {
    if (range)
      setZoom(zoomWindow(points[range.from].t, points[range.to].t, full));
  };

  /** @param {React.KeyboardEvent} e */
  const onKeyDown = (e) => {
    if (points.length === 0) return;
    if (e.key === "Escape" && zoom) {
      e.preventDefault();
      e.stopPropagation();
      setZoom(null);
      return;
    }
    const at = selectedIdx >= 0 ? selectedIdx : points.length - 1;
    /** @type {number|null} */
    let next = null;
    if (e.key === "ArrowLeft") next = Math.max(0, at - 1);
    else if (e.key === "ArrowRight") next = Math.min(points.length - 1, at + 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = points.length - 1;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    if (next !== at || selectedIdx < 0) onSelect(points[next].id);
  };

  if (points.length === 0) return null;

  // What the readout names: the version under the pointer (here or on the
  // timeline), else the selected one.
  const shownIdx =
    hoverIdx >= 0
      ? hoverIdx
      : selectedIdx >= 0
        ? selectedIdx
        : points.length - 1;
  const shown = points[shownIdx];
  const prev = shownIdx > 0 ? points[shownIdx - 1] : null;
  const first = points[0];
  const last = points[points.length - 1];
  const summary = `${first.lines === last.lines ? `${linesLabel(last.lines)} throughout` : `${first.lines} to ${linesLabel(last.lines)}`}, ${points.length} version${points.length === 1 ? "" : "s"} from ${formatDate(first.authoredAt)} to ${formatDate(last.authoredAt)}`;
  const delta = prev ? shown.lines - prev.lines : null;
  const shownRank = suspectRanks.get(shown.oid) ?? null;
  const shownEvent = lineageEvent(points, shownIdx, edgesByTo.get(shown.id));
  const filtering = hidden.size > 0 || author !== "";

  /** @type {import("react").ReactNode} */
  let action = h(
    "span",
    { className: "life-hint" },
    "Click a version · drag to compare",
  );
  if (zoom) {
    action = h(
      "button",
      {
        type: "button",
        className: "life-action",
        onClick: () => setZoom(null),
        title: "Show the whole life (Esc)",
      },
      h(Icon, { name: "arrowLeft", size: 13 }),
      `${formatDate(dom.t0)} – ${formatDate(dom.t1)}`,
      h("span", { className: "life-action-sub" }, "Whole life"),
    );
  } else if (range) {
    action = h(
      "button",
      {
        type: "button",
        className: "life-action",
        onClick: zoomToRange,
        title: "Zoom into the compared period",
      },
      h(Icon, { name: "search", size: 13 }),
      "Zoom to A–B",
    );
  }

  return h(
    "section",
    {
      className: `life${replaying ? " is-replaying" : ""}${filtering ? " is-filtering" : ""}`,
      "aria-label": "Life of the symbol",
    },
    h(
      "div",
      { className: "life-head" },
      h("span", { className: "life-title" }, "Life"),
      h(
        "span",
        { className: "life-sub" },
        hasOlder
          ? "Size in lines, loaded versions"
          : "Size in lines since birth",
      ),
      h(
        "span",
        {
          className: `life-readout cls-${shown.cls}${hoverIdx >= 0 ? " is-hover" : ""}`,
          "aria-hidden": "true",
        },
        h("span", { className: "life-readout-dot" }),
        h(
          "span",
          { className: "life-readout-date" },
          formatDate(shown.authoredAt),
        ),
        h(
          "span",
          { className: "life-readout-cls" },
          classInfo(shown.cls).label,
        ),
        h(
          "span",
          { className: "life-readout-size mono" },
          linesLabel(shown.lines),
          delta
            ? h(
                "span",
                { className: delta > 0 ? "is-up" : "is-down" },
                ` ${delta > 0 ? "+" : "−"}${Math.abs(delta)}`,
              )
            : null,
        ),
        shownRank && shownRank <= 5
          ? h(
              "span",
              { className: "life-readout-rank" },
              `Suspect #${shownRank}`,
            )
          : null,
        shownEvent
          ? h(
              "span",
              {
                className: `life-readout-event tag-${edgesByTo.get(shown.id)?.type}`,
                title: shownEvent,
              },
              shownEvent,
            )
          : null,
        h(
          "span",
          { className: "life-readout-subject" },
          subjectOf(shown.message) || shortOid(shown.oid),
        ),
      ),
      action,
    ),
    h(
      "div",
      {
        ref: plotRef,
        className: `life-plot${brush ? " is-brushing" : ""}${zoom ? " is-zoomed" : ""}`,
        role: "slider",
        tabIndex: 0,
        "aria-label": `Life of the symbol: ${summary}. Arrow keys select a version${zoom ? "; Escape shows the whole life" : ""}.`,
        "aria-valuemin": 1,
        "aria-valuemax": points.length,
        "aria-valuenow": shownIdx + 1,
        "aria-valuetext": `${formatDate(shown.authoredAt)}, ${classInfo(shown.cls).label}, ${linesLabel(shown.lines)}${shownEvent ? `, ${shownEvent}` : ""}`,
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel: () => {
          press.current = null;
          setBrush(null);
        },
        onPointerLeave: () => {
          if (!press.current) clearHover();
        },
        onDoubleClick: () => {
          if (zoom) setZoom(null);
          else zoomToRange();
        },
        onKeyDown,
      },
      h(
        "svg",
        {
          className: "life-svg",
          width,
          height: HEIGHT,
          viewBox: `0 0 ${width} ${HEIGHT}`,
          "aria-hidden": "true",
        },
        h(
          "defs",
          null,
          h(
            "pattern",
            {
              id: `${clipId}-hatch`,
              width: 6,
              height: 6,
              patternUnits: "userSpaceOnUse",
              patternTransform: "rotate(45)",
            },
            h("line", {
              className: "life-hatch-line",
              x1: 0,
              y1: 0,
              x2: 0,
              y2: 6,
            }),
          ),
          // The plot window: layers outside a zoom are cut at its edges.
          h(
            "clipPath",
            { id: `${clipId}-view` },
            h("rect", { x: left, y: 0, width: right - left, height: HEIGHT }),
          ),
          // Replay: the life so far.
          h(
            "clipPath",
            { id: `${clipId}-grow` },
            h("rect", {
              className: "life-grow-rect",
              x: 0,
              y: 0,
              height: HEIGHT,
              style: { width: `${Math.max(0, growTo ?? width)}px` },
            }),
          ),
        ),
        // Scale: the top line with its value and the baseline.
        h("line", {
          className: "life-grid",
          x1: left,
          x2: right,
          y1: TOP,
          y2: TOP,
        }),
        h(
          "text",
          // Usually at the left: suspects, weighted to recent changes, gather
          // at the right.
          scaleRight
            ? {
                className: "life-scale",
                x: right - 2,
                y: TOP - 6,
                textAnchor: "end",
              }
            : { className: "life-scale", x: left + 2, y: TOP - 6 },
          linesLabel(maxLines),
        ),
        showOlder
          ? h(
              "g",
              { className: "life-older" },
              h("rect", {
                x: PAD_X,
                y: TOP,
                width: OLDER_W - 4,
                height: base - TOP,
                fill: `url(#${clipId}-hatch)`,
              }),
              h("title", null, "Older versions are not loaded yet"),
            )
          : null,
        range
          ? h(
              "g",
              { className: "life-band", clipPath: `url(#${clipId}-view)` },
              h("rect", {
                x: xs[range.from],
                y: TOP - 14,
                width: Math.max(2, xs[range.to] - xs[range.from]),
                height: base - TOP + 14,
              }),
              inView(xs[range.from])
                ? h("text", { x: xs[range.from] + 4, y: base - 5 }, "A")
                : null,
              inView(xs[range.to])
                ? h(
                    "text",
                    { x: xs[range.to] - 4, y: base - 5, textAnchor: "end" },
                    "B",
                  )
                : null,
            )
          : null,
        h(
          "g",
          { clipPath: `url(#${clipId}-view)` },
          // What is to come, while replaying.
          growTo !== null
            ? h("path", { className: "life-ghost", d: outline })
            : null,
          h(
            "g",
            {
              className: "life-layers",
              clipPath: growTo !== null ? `url(#${clipId}-grow)` : undefined,
            },
            layers.map((l) =>
              h("rect", {
                key: l.id,
                className: `life-layer cls-${l.cls}`,
                x: l.x,
                y: l.y,
                width: l.w,
                height: Math.max(0, base - l.y),
              }),
            ),
            h("path", { className: "life-outline", d: outline }),
          ),
        ),
        h("line", {
          className: "life-base",
          x1: left,
          x2: right,
          y1: base,
          y2: base,
        }),
        ticks.map((tick) =>
          h(
            "g",
            {
              key: tick.t,
              className: tick.major ? "life-tick is-major" : "life-tick",
            },
            h("line", {
              x1: xOf(tick.t),
              x2: xOf(tick.t),
              y1: base,
              y2: base + 4,
            }),
            h(
              "text",
              { x: xOf(tick.t), y: base + 16, textAnchor: "middle" },
              tick.label,
            ),
          ),
        ),
        hoverIdx >= 0 && hoverIdx !== selectedIdx && inView(xs[hoverIdx])
          ? h("line", {
              className: `life-hover${hoverFrom === "timeline" ? " is-linked" : ""}`,
              x1: xs[hoverIdx],
              x2: xs[hoverIdx],
              y1: TOP - 14,
              y2: base,
            })
          : null,
        selectedIdx >= 0 && inView(xs[selectedIdx])
          ? h(
              "g",
              {
                className: "life-cursor",
                style: { transform: `translateX(${xs[selectedIdx]}px)` },
              },
              h("line", { x1: 0, x2: 0, y1: TOP - 14, y2: base }),
            )
          : null,
        h(
          "g",
          {
            clipPath: growTo !== null ? `url(#${clipId}-grow)` : undefined,
          },
          // Moves, renames, splits and merges: a diamond on the baseline.
          points.map((p, i) => {
            const edge = edgesByTo.get(p.id);
            if (!edge || !LINEAGE_EVENTS.has(edge.type) || !inView(xs[i]))
              return null;
            return h(
              "path",
              {
                key: `e${p.id}`,
                className: `life-event tag-${edge.type}`,
                d: `M${xs[i]} ${base - 4}l4 4l-4 4l-4 -4z`,
              },
              h("title", null, lineageEvent(points, i, edge)),
            );
          }),
          points.map((p, i) =>
            inView(xs[i])
              ? h("circle", {
                  key: p.id,
                  className: `life-node cls-${p.cls}${i === selectedIdx ? " is-selected" : ""}${i === hoverIdx ? " is-hover" : ""}${filtering && !passesFilters({ hidden, author }, { change_class: p.cls, author_name: p.author }) ? " is-filtered" : ""}`,
                  cx: xs[i],
                  cy: yOf(p.lines),
                  r: i === selectedIdx ? 5 : 3,
                })
              : null,
          ),
          // The top five suspects, as on the timeline: rank 1 solid, 2-5
          // outlined. Badges on nearby versions spread out, with leader lines.
          badges.map((b) => {
            const by = Math.max(TOP - 9, b.y - 17);
            return h(
              "g",
              {
                key: `s${b.id}`,
                className: `life-suspect${b.rank === 1 ? " is-top" : ""}`,
              },
              b.bx !== b.x || b.y - by > 12
                ? h("line", {
                    className: "life-suspect-leader",
                    x1: b.bx,
                    y1: by + 8,
                    x2: b.x,
                    y2: b.y - 4,
                  })
                : null,
              h("circle", { cx: b.bx, cy: by, r: 8 }),
              h(
                "text",
                { x: b.bx, y: by + 3.7, textAnchor: "middle" },
                String(b.rank),
              ),
            );
          }),
        ),
        brush
          ? h("rect", {
              className: "life-brush",
              x: brush.x0,
              y: TOP - 14,
              width: brush.x1 - brush.x0,
              height: base - TOP + 14,
            })
          : null,
      ),
    ),
  );
}
