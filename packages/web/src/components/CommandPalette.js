// @ts-check

import React, { useEffect, useMemo, useRef, useState } from "react";

const h = React.createElement;

/**
 * Keyboard-operable command palette (Ctrl+K) for searching indexed symbols and files.
 * @param {{
 *   open: boolean,
 *   onClose: () => void,
 *   symbols: Array<{ symbolId: number, path: string, qualifiedName: string, kind: string, startLine: number, endLine: number }>,
 *   onSelectSymbol: (sym: { path: string, startLine: number }) => void,
 * }} props
 */
export function CommandPalette({ open, onClose, symbols, onSelectSymbol }) {
  const [query, setQuery] = useState("");
  const inputRef = useRef(/** @type {HTMLInputElement|null} */ (null));

  useEffect(() => {
    if (open) {
      setQuery("");
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return symbols.slice(0, 30);
    return symbols
      .filter(
        (s) =>
          s.qualifiedName.toLowerCase().includes(q) ||
          s.path.toLowerCase().includes(q),
      )
      .slice(0, 30);
  }, [symbols, query]);

  if (!open) return null;

  return h(
    "div",
    {
      className: "palette-backdrop",
      role: "dialog",
      "aria-modal": "true",
      "aria-label": "Search symbols and files",
      onClick: (/** @type {any} */ e) => {
        if (e.target === e.currentTarget) onClose();
      },
      onKeyDown: (/** @type {any} */ e) => {
        if (e.key === "Escape") onClose();
      },
    },
    h(
      "div",
      { className: "palette-dialog" },
      h("input", {
        ref: inputRef,
        className: "palette-input mono",
        type: "text",
        value: query,
        "aria-label": "Search indexed symbols or file paths",
        placeholder: "Type symbol name or file path...",
        onChange: (/** @type {any} */ e) => setQuery(e.target.value),
        onKeyDown: (/** @type {any} */ e) => {
          if (e.key === "Enter" && matches[0]) {
            onSelectSymbol(matches[0]);
            onClose();
          }
        },
      }),
      h(
        "div",
        { className: "palette-results" },
        matches.length === 0
          ? h(
              "p",
              { className: "muted", style: { padding: "12px" } },
              "No matching indexed symbols.",
            )
          : matches.map((s) =>
              h(
                "button",
                {
                  key: s.symbolId,
                  type: "button",
                  className: "rail-item",
                  onClick: () => {
                    onSelectSymbol(s);
                    onClose();
                  },
                },
                h(
                  "span",
                  { className: "rail-item-name" },
                  `${s.qualifiedName} · ${s.path}`,
                ),
                h(
                  "span",
                  { className: "rail-item-meta" },
                  `${s.kind} :${s.startLine}`,
                ),
              ),
            ),
      ),
    ),
  );
}
