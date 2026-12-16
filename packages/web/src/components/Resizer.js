// @ts-check

import React, { useRef, useState } from "react";
import { PANE_BOUNDS, clampPane } from "../layout.js";

const h = React.createElement;

/**
 * A vertical drag handle between two panes. While dragging it writes the width
 * straight to a CSS variable on `getTarget()` (no React render per frame), and
 * hands the final width to `onCommit` when the pointer is released. Arrow keys
 * move it by 16px (64px with Shift); a double click or Enter on a resized pane
 * returns it to its default width (`onCommit(null)`).
 *
 * @param {{
 *   pane: import("../layout.js").PaneId,
 *   label: string,
 *   cssVar: string,
 *   direction: 1 | -1,
 *   value: number|null,
 *   getTarget: () => HTMLElement|null,
 *   measure: () => number,
 *   room?: () => number,
 *   onCommit: (width: number|null) => void,
 *   className?: string,
 * }} props
 */
export function Resizer({
  pane,
  label,
  cssVar,
  direction,
  value,
  getTarget,
  measure,
  room,
  onCommit,
  className = "",
}) {
  const drag = useRef(
    /** @type {{ x: number, w: number, last: number }|null} */ (null),
  );
  const lastTap = useRef(0);
  const [active, setActive] = useState(false);
  const { min, max } = PANE_BOUNDS[pane];

  /** @param {number} width */
  const apply = (width) => {
    const w = clampPane(pane, width, room?.() ?? Infinity);
    getTarget()?.style.setProperty(cssVar, `${w}px`);
    return w;
  };

  const reset = () => {
    getTarget()?.style.removeProperty(cssVar);
    onCommit(null);
  };

  /** @param {boolean} on */
  const setResizing = (on) => {
    document.documentElement.classList.toggle("is-resizing", on);
    setActive(on);
  };

  return h("div", {
    role: "separator",
    tabIndex: 0,
    "aria-orientation": "vertical",
    "aria-label": label,
    "aria-valuemin": min,
    "aria-valuemax": max,
    "aria-valuenow": value ?? undefined,
    title: `${label}. Drag to resize, double-click to reset.`,
    className: `resizer${active ? " is-active" : ""} ${className}`.trim(),
    onPointerDown: (/** @type {React.PointerEvent<HTMLDivElement>} */ e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const w = measure();
      drag.current = { x: e.clientX, w, last: w };
      setResizing(true);
    },
    onPointerMove: (/** @type {React.PointerEvent<HTMLDivElement>} */ e) => {
      const d = drag.current;
      if (!d) return;
      d.last = apply(d.w + direction * (e.clientX - d.x));
    },
    onPointerUp: (/** @type {React.PointerEvent<HTMLDivElement>} */ e) => {
      const d = drag.current;
      if (!d) return;
      drag.current = null;
      e.currentTarget.releasePointerCapture?.(e.pointerId);
      setResizing(false);
      if (d.last === d.w) {
        // Two clicks without movement reset the pane. Detected here because
        // the browser may not send dblclick after a prevented pointerdown.
        const now = e.timeStamp;
        if (now - lastTap.current < 400) {
          lastTap.current = 0;
          reset();
        } else {
          lastTap.current = now;
        }
        return;
      }
      lastTap.current = 0;
      onCommit(d.last);
    },
    onPointerCancel: () => {
      drag.current = null;
      setResizing(false);
    },
    onLostPointerCapture: () => {
      if (!drag.current) return;
      const d = drag.current;
      drag.current = null;
      setResizing(false);
      if (d.last !== d.w) onCommit(d.last);
    },
    onKeyDown: (/** @type {React.KeyboardEvent<HTMLDivElement>} */ e) => {
      const step = e.shiftKey ? 64 : 16;
      let delta = 0;
      if (e.key === "ArrowRight") delta = step;
      else if (e.key === "ArrowLeft") delta = -step;
      else if (e.key === "Enter" && value !== null) {
        e.preventDefault();
        reset();
        return;
      } else return;
      e.preventDefault();
      e.stopPropagation();
      onCommit(apply(measure() + direction * delta));
    },
  });
}
