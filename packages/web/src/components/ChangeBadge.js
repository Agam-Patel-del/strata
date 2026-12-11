// @ts-check

import React from "react";

const h = React.createElement;

const CLASS_COLORS = /** @type {Record<string, string>} */ ({
  add: "var(--c-add)",
  behavior: "var(--c-behavior)",
  signature: "var(--c-signature)",
  format: "var(--c-format)",
  rename: "var(--c-rename)",
  move: "var(--c-move)",
  refactor: "var(--c-refactor)",
  delete: "var(--c-delete)",
});

/**
 * Render the custom SVG shape for a change class (DESIGN.md section 4.3).
 * @param {{ changeClass: string, size?: number }} props
 */
export function ChangeShape({ changeClass, size = 12 }) {
  const color = CLASS_COLORS[changeClass] ?? "var(--text-muted)";
  let shape;

  switch (changeClass) {
    case "add":
      shape = h("circle", { cx: 6, cy: 6, r: 4.5, fill: color });
      break;
    case "behavior":
      shape = h("rect", { x: 1.5, y: 1.5, width: 9, height: 9, fill: color });
      break;
    case "signature":
      shape = h("polygon", { points: "6,1 11,6 6,11 1,6", fill: color });
      break;
    case "format":
      shape = h("circle", {
        cx: 6,
        cy: 6,
        r: 3.5,
        fill: "none",
        stroke: color,
        strokeWidth: 1.75,
      });
      break;
    case "rename":
      shape = h("polygon", {
        points: "6,1.5 10.5,10 1.5,10",
        fill: "none",
        stroke: color,
        strokeWidth: 1.5,
      });
      break;
    case "move":
      shape = h("polygon", { points: "6,1.5 10.5,10 1.5,10", fill: color });
      break;
    case "refactor":
      shape = h("polygon", {
        points: "6,1 10.5,3.5 10.5,8.5 6,11 1.5,8.5 1.5,3.5",
        fill: color,
      });
      break;
    case "delete":
      shape = h(
        "g",
        { stroke: color, strokeWidth: 1.75, strokeLinecap: "square" },
        h("line", { x1: 2.5, y1: 2.5, x2: 9.5, y2: 9.5 }),
        h("line", { x1: 9.5, y1: 2.5, x2: 2.5, y2: 9.5 }),
      );
      break;
    default:
      shape = h("circle", { cx: 6, cy: 6, r: 3, fill: color });
  }

  return h(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 12 12",
      "aria-hidden": "true",
      focusable: "false",
    },
    shape,
  );
}

/**
 * 20px-high badge with 1px class border, SVG shape, and text-colored label.
 * @param {{ changeClass: string }} props
 */
export function ChangeBadge({ changeClass }) {
  const cls = changeClass || "unknown";
  return h(
    "span",
    { className: `change-badge is-${cls}` },
    h(ChangeShape, { changeClass: cls, size: 11 }),
    h("span", null, cls),
  );
}
