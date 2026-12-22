// @ts-check

import React from "react";
import { modKeyLabel } from "../format.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/** @type {Array<[string[], string]>} */
const SHORTCUTS = [
  [["Ctrl", "K"], "Find a function, class or file"],
  [["↑", "↓"], "Previous / next version (also j and k)"],
  [["←", "→"], "Step through versions on the Life chart"],
  [["p"], "Replay the symbol's history, or pause"],
  [["["], "Show or hide the files"],
  [["]"], "Show or hide the suspects"],
  [["?"], "This sheet"],
  [["Esc"], "Close any overlay"],
];

/**
 * Every keyboard shortcut, opened with `?`.
 * @param {{ onClose: () => void }} props
 */
export function ShortcutSheet({ onClose }) {
  return h(
    "div",
    {
      className: "palette-backdrop",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Keyboard shortcuts",
      onClick: (/** @type {any} */ e) => {
        if (e.target === e.currentTarget) onClose();
      },
    },
    h(
      "div",
      { className: "sheet" },
      h(
        "header",
        { className: "sheet-head" },
        h(Icon, { name: "keyboard", size: 18 }),
        h("h2", null, "Keyboard shortcuts"),
        h(
          "button",
          {
            type: "button",
            className: "icon-btn",
            onClick: onClose,
            "aria-label": "Close",
          },
          h(Icon, { name: "x" }),
        ),
      ),
      h(
        "dl",
        null,
        SHORTCUTS.map(([keys, what]) =>
          h(
            "div",
            { key: what },
            h(
              "dt",
              null,
              keys.map((k) =>
                h("kbd", { key: k }, k === "Ctrl" ? modKeyLabel() : k),
              ),
            ),
            h("dd", null, what),
          ),
        ),
      ),
    ),
  );
}
