// @ts-check

import React from "react";

const h = React.createElement;

/** @type {Array<[string[], string]>} */
const SHORTCUTS = [
  [["Ctrl", "K"], "Find a function, class or file"],
  [["↑", "↓"], "Previous / next layer (also j and k)"],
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
      h("h2", null, "Keys"),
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
              keys.map((k) => h("kbd", { key: k }, k)),
            ),
            h("dd", null, what),
          ),
        ),
      ),
      h("p", { className: "sheet-foot" }, "Cmd replaces Ctrl on macOS."),
    ),
  );
}
