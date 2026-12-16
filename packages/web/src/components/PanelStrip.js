// @ts-check

import React from "react";
import { Icon } from "./Icon.js";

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
      "span",
      { className: "strip-icon" },
      h(Icon, { name: side === "left" ? "sidebarLeft" : "sidebarRight" }),
      alert
        ? h("span", { className: "strip-alert", "aria-hidden": "true" })
        : null,
    ),
    h(
      "span",
      { className: "strip-text" },
      h("span", { className: "strip-label" }, label),
      detail ? h("span", { className: "strip-detail" }, detail) : null,
    ),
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
      className: `icon-btn collapse collapse-${side}`,
      onClick,
      title: `Hide ${label} (${shortcut})`,
      "aria-label": `Hide ${label}`,
    },
    h(Icon, { name: side === "left" ? "sidebarLeft" : "sidebarRight" }),
  );
}
