// @ts-check

import React from "react";

const h = React.createElement;

/**
 * The Strata mark: four sediment layers of uneven width, the newest on top in
 * the accent color.
 * @param {{ size?: number }} props
 */
export function StrataMark({ size = 20 }) {
  return h(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 20 20",
      "aria-hidden": "true",
      className: "strata-mark",
    },
    h("rect", {
      x: 5,
      y: 2,
      width: 11,
      height: 3,
      rx: 0.6,
      fill: "var(--accent)",
    }),
    h("rect", {
      x: 2,
      y: 6.5,
      width: 15,
      height: 3,
      rx: 0.6,
      fill: "var(--ink)",
    }),
    h("rect", {
      x: 4,
      y: 11,
      width: 13,
      height: 3,
      rx: 0.6,
      fill: "var(--ink-2)",
    }),
    h("rect", {
      x: 1,
      y: 15.5,
      width: 18,
      height: 3,
      rx: 0.6,
      fill: "var(--ink-3)",
    }),
  );
}
