// @ts-check

import React, { useEffect, useMemo, useRef, useState } from "react";
import { classInfo } from "../classes.js";
import { formatDate, shortOid, subjectOf } from "../format.js";
import {
  lifePoints,
  linesLabel,
  nearestIndex,
  niceMax,
  spreadBadges,
  stepLayers,
  timeDomain,
  timeTicks,
} from "../life.js";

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
 * version, with a node where it was committed; the top five suspects carry
 * their numbered badges, the selected version a cursor, and the compared
 * range (From A to B) a band. Click to select the nearest version, drag across
 * a period to compare its first and last versions, arrow keys to step.
 * @param {{
 *   versions: ReadonlyArray<any>,
 *   selectedVersionId: number|null,
 *   compareFromId: number|null,
 *   compareToId: number|null,
 *   suspectRanks: Map<string, number>,
 *   hasOlder: boolean,
 *   endTs: number|null,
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
  hasOlder,
  endTs,
  onSelect,
  onRange,
}) {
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

  const points = useMemo(() => lifePoints(versions), [versions]);
  const { t0, t1 } = timeDomain(points, endTs);
  const left = PAD_X + (hasOlder ? OLDER_W : 0);
  const right = width - PAD_X;
  const base = HEIGHT - AXIS;
  const maxLines = niceMax(Math.max(1, ...points.map((p) => p.lines)));
  const xOf = (/** @type {number} */ t) =>
    left + ((t - t0) / (t1 - t0)) * (right - left);
  const yOf = (/** @type {number} */ lines) =>
    base - (lines / maxLines) * (base - TOP);
  const xs = points.map((p) => xOf(p.t));
  const { layers, outline } = stepLayers(points, xOf, yOf, right);
  const ticks = timeTicks(t0, t1, Math.max(2, Math.floor(width / 92)));

  const selectedIdx = points.findIndex((p) => p.id === selectedVersionId);
  const fromIdx = points.findIndex((p) => p.id === compareFromId);
  const toIdx = points.findIndex((p) => p.id === compareToId);
  // The band shows a compared range only when it spans more than one step;
  // selecting a version compares it with the one before, which the cursor
  // already shows.
  const band =
    fromIdx >= 0 && toIdx > fromIdx && toIdx - fromIdx > 1
      ? { x0: xs[fromIdx], x1: xs[toIdx] }
      : null;

  const [hover, setHover] = useState(/** @type {number|null} */ (null));
  const [brush, setBrush] = useState(
    /** @type {{ x0: number, x1: number }|null} */ (null),
  );
  const press = useRef(/** @type {{ x: number, id: number }|null} */ (null));

  /** @param {React.PointerEvent} e */
  const localX = (e) => {
    const rect = /** @type {HTMLElement} */ (
      e.currentTarget
    ).getBoundingClientRect();
    return Math.min(right, Math.max(left, e.clientX - rect.left));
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
    press.current = { x: localX(e), id: e.pointerId };
  };
  /** @param {React.PointerEvent} e */
  const onPointerMove = (e) => {
    const x = localX(e);
    const start = press.current;
    if (start && Math.abs(x - start.x) >= DRAG_PX) {
      setBrush({ x0: Math.min(start.x, x), x1: Math.max(start.x, x) });
      setHover(null);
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

  /** @param {React.KeyboardEvent} e */
  const onKeyDown = (e) => {
    if (points.length === 0) return;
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

  // What the readout names: the version under the pointer, else the selected one.
  const shownIdx =
    hover ?? (selectedIdx >= 0 ? selectedIdx : points.length - 1);
  const shown = points[shownIdx];
  const prev = shownIdx > 0 ? points[shownIdx - 1] : null;
  const first = points[0];
  const last = points[points.length - 1];

  if (points.length === 0) return null;

  const summary = `${first.lines === last.lines ? `${linesLabel(last.lines)} throughout` : `${first.lines} to ${linesLabel(last.lines)}`}, ${points.length} version${points.length === 1 ? "" : "s"} from ${formatDate(first.authoredAt)} to ${formatDate(last.authoredAt)}`;
  const delta = prev ? shown.lines - prev.lines : null;
  const shownRank = suspectRanks.get(shown.oid) ?? null;

  return h(
    "section",
    { className: "life", "aria-label": "Life of the symbol" },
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
          className: `life-readout cls-${shown.cls}${hover !== null ? " is-hover" : ""}`,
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
        h(
          "span",
          { className: "life-readout-subject" },
          subjectOf(shown.message) || shortOid(shown.oid),
        ),
      ),
      h(
        "span",
        { className: "life-hint" },
        "Click a version · drag to compare",
      ),
    ),
    h(
      "div",
      {
        ref: plotRef,
        className: `life-plot${brush ? " is-brushing" : ""}`,
        role: "slider",
        tabIndex: 0,
        "aria-label": `Life of the symbol: ${summary}. Arrow keys select a version.`,
        "aria-valuemin": 1,
        "aria-valuemax": points.length,
        "aria-valuenow": shownIdx + 1,
        "aria-valuetext": `${formatDate(shown.authoredAt)}, ${classInfo(shown.cls).label}, ${linesLabel(shown.lines)}`,
        onPointerDown,
        onPointerMove,
        onPointerUp,
        onPointerCancel: () => {
          press.current = null;
          setBrush(null);
        },
        onPointerLeave: () => {
          if (!press.current) setHover(null);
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
              id: "life-hatch",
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
          // At the left: suspects, weighted to recent changes, gather at the right.
          { className: "life-scale", x: left + 2, y: TOP - 6 },
          linesLabel(maxLines),
        ),
        hasOlder
          ? h(
              "g",
              { className: "life-older" },
              h("rect", {
                x: PAD_X,
                y: TOP,
                width: OLDER_W - 4,
                height: base - TOP,
                fill: "url(#life-hatch)",
              }),
              h("title", null, "Older versions are not loaded yet"),
            )
          : null,
        band
          ? h(
              "g",
              { className: "life-band" },
              h("rect", {
                x: band.x0,
                y: TOP - 14,
                width: Math.max(2, band.x1 - band.x0),
                height: base - TOP + 14,
              }),
              h("text", { x: band.x0 + 4, y: base - 5 }, "A"),
              h(
                "text",
                { x: band.x1 - 4, y: base - 5, textAnchor: "end" },
                "B",
              ),
            )
          : null,
        h(
          "g",
          { className: "life-layers" },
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
        hover !== null && hover !== selectedIdx
          ? h("line", {
              className: "life-hover",
              x1: xs[hover],
              x2: xs[hover],
              y1: TOP - 14,
              y2: base,
            })
          : null,
        selectedIdx >= 0
          ? h(
              "g",
              {
                className: "life-cursor",
                style: { transform: `translateX(${xs[selectedIdx]}px)` },
              },
              h("line", { x1: 0, x2: 0, y1: TOP - 14, y2: base }),
            )
          : null,
        points.map((p, i) =>
          h("circle", {
            key: p.id,
            className: `life-node cls-${p.cls}${i === selectedIdx ? " is-selected" : ""}${i === hover ? " is-hover" : ""}`,
            cx: xs[i],
            cy: yOf(p.lines),
            r: i === selectedIdx ? 5 : 3,
          }),
        ),
        // The top five suspects, as on the timeline: rank 1 solid, 2-5 outlined.
        // Badges on nearby versions spread out, each with a leader line.
        spreadBadges(
          points.flatMap((p, i) => {
            const rank = suspectRanks.get(p.oid);
            return rank && rank <= 5
              ? [{ id: p.id, rank, x: xs[i], y: yOf(p.lines) }]
              : [];
          }),
          BADGE_GAP,
          left + 8,
          right - 8,
        ).map((b) => {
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
