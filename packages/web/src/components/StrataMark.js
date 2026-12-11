// @ts-check

import React from "react";

const h = React.createElement;

/**
 * Strata brand mark: four horizontal bars with 3px gaps (100%, 72%, 88%, 55%),
 * square ends, using --text and --accent on the second bar.
 * @param {{ size?: number }} props
 */
export function StrataMark(props) {
  const size = props?.size ?? 18;
  return h(
    "svg",
    {
      width: size,
      height: size,
      viewBox: "0 0 20 20",
      "aria-hidden": "true",
      focusable: "false",
    },
    h("rect", { x: 0, y: 1, width: 20, height: 2.5, fill: "var(--text)" }),
    h("rect", {
      x: 0,
      y: 6.5,
      width: 14.4,
      height: 2.5,
      fill: "var(--accent)",
    }),
    h("rect", { x: 0, y: 12, width: 17.6, height: 2.5, fill: "var(--text)" }),
    h("rect", { x: 0, y: 17.5, width: 11, height: 2.5, fill: "var(--text)" }),
  );
}
