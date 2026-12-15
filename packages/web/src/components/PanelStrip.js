// @ts-check

import React from "react";

const h = React.createElement;

/**
 * A collapsed side panel: a slim strip with the panel's name (and a hint of
 * what is inside) that opens it again.
 * @param {{
 *   side: 'left'|'right',
 *   label: string,
 *   detail?: string|null,
 *   alert?: boolean,
 *   shortcut: string,
 *   onOpen: () => void,
 * }} props
 */
export function PanelStrip({
  side,
  label,
  detail = null,
  alert = false,
  shortcut,
  onOpen,
}) {
  return h(
    "button",
    {
      type: "button",
      className: `strip strip-${side}`,
      onClick: onOpen,
      title: `Show ${label.toLowerCase()} (${shortcut})`,
      "aria-label": `Show ${label.toLowerCase()}`,
    },
    h(
      "svg",
      {
        className: "strip-chevron",
        width: 12,
        height: 12,
        viewBox: "0 0 12 12",
        "aria-hidden": "true",
      },
      h("path", {
        d: side === "left" ? "M4.5 2.5 8 6l-3.5 3.5" : "M7.5 2.5 4 6l3.5 3.5",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.5,
      }),
    ),
    h(
      "span",
      { className: "strip-text" },
      h("span", { className: "strip-label" }, label),
      detail ? h("span", { className: "strip-detail" }, detail) : null,
    ),
    alert
      ? h("span", { className: "strip-alert", "aria-hidden": "true" })
      : null,
    h("kbd", { className: "strip-key" }, shortcut),
  );
}

/**
 * The collapse button in a panel's header.
 * @param {{ side: 'left'|'right', label: string, shortcut: string, onClick: () => void }} props
 */
export function CollapseButton({ side, label, shortcut, onClick }) {
  return h(
    "button",
    {
      type: "button",
      className: `collapse collapse-${side}`,
      onClick,
      title: `Hide ${label} (${shortcut})`,
      "aria-label": `Hide ${label}`,
    },
    h(
      "svg",
      { width: 12, height: 12, viewBox: "0 0 12 12", "aria-hidden": "true" },
      h("path", {
        d: side === "left" ? "M7.5 2.5 4 6l3.5 3.5" : "M4.5 2.5 8 6l-3.5 3.5",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.5,
      }),
    ),
  );
}
