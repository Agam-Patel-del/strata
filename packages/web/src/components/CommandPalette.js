// @ts-check

import React, { useEffect, useMemo, useRef, useState } from "react";
import { fetchSymbols } from "../api.js";
import { splitPath } from "../format.js";
import { createLatestSearch } from "../search.js";
import { KIND_GLYPH } from "./FileRail.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/** Results shown per query. */
export const PALETTE_RESULT_LIMIT = 30;

/**
 * @typedef {{ symbolId: number, path: string, qualifiedName: string, kind: string, startLine: number, endLine: number }} PaletteSymbol
 * @typedef {{ items?: PaletteSymbol[], partial?: boolean }} PaletteSearchPage
 */

/**
 * `text` with the first case-insensitive occurrence of `query` marked.
 * @param {{ text: string, query: string }} props
 */
function Highlight({ text, query }) {
  if (!query) return h(React.Fragment, null, text);
  const i = text.toLowerCase().indexOf(query.toLowerCase());
  if (i === -1) return h(React.Fragment, null, text);
  return h(
    React.Fragment,
    null,
    text.slice(0, i),
    h("mark", null, text.slice(i, i + query.length)),
    text.slice(i + query.length),
  );
}

/**
 * Keyboard-operable command palette (Ctrl+K) for searching indexed symbols and files.
 * An empty query lists `symbols`; a typed query searches the whole index on the
 * server (`/api/symbols?q=`) once typing pauses, ignoring stale responses.
 * @param {{
 *   open: boolean,
 *   onClose: () => void,
 *   symbols: PaletteSymbol[],
 *   onSelectSymbol: (sym: { path: string, startLine: number }) => void,
 *   search?: (query: string) => Promise<PaletteSearchPage>,
 * }} props
 */
export function CommandPalette({
  open,
  onClose,
  symbols,
  onSelectSymbol,
  search = (q) => fetchSymbols(q, 0, PALETTE_RESULT_LIMIT),
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [found, setFound] = useState(
    /** @type {{ query: string, items: PaletteSymbol[], partial: boolean }|null} */ (
      null
    ),
  );
  const [searchError, setSearchError] = useState(
    /** @type {string|null} */ (null),
  );
  const inputRef = useRef(/** @type {HTMLInputElement|null} */ (null));
  const searchRef = useRef(search);
  searchRef.current = search;

  const searcher = useMemo(
    () =>
      createLatestSearch({
        search: (q) => searchRef.current(q),
        onResult: (q, page) => {
          setSearchError(null);
          setActive(0);
          setFound({
            query: q,
            items: (page.items ?? []).slice(0, PALETTE_RESULT_LIMIT),
            partial: Boolean(page.partial),
          });
        },
        onError: (err) =>
          setSearchError(err instanceof Error ? err.message : String(err)),
      }),
    [],
  );
  useEffect(() => () => searcher.cancel(), [searcher]);

  useEffect(() => {
    if (open) {
      setQuery("");
      setFound(null);
      setActive(0);
      setSearchError(null);
      setTimeout(() => inputRef.current?.focus(), 0);
    } else {
      searcher.cancel();
    }
  }, [open, searcher]);

  const trimmed = query.trim();
  useEffect(() => {
    if (!open) return;
    if (trimmed) searcher.update(trimmed);
    else searcher.cancel();
  }, [open, trimmed, searcher]);

  // Until the first answer arrives, the previous answer stays on screen.
  const matches = trimmed
    ? (found?.items ?? [])
    : symbols.slice(0, PALETTE_RESULT_LIMIT);
  const pending = Boolean(trimmed) && found?.query !== trimmed;

  if (!open) return null;

  const choose = (/** @type {PaletteSymbol} */ s) => {
    onSelectSymbol(s);
    onClose();
  };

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
      { className: "palette" },
      h(
        "div",
        { className: "palette-field" },
        h(Icon, { name: "search", size: 18, className: "palette-prompt" }),
        h("input", {
          ref: inputRef,
          className: "palette-input",
          type: "text",
          value: query,
          spellCheck: false,
          autoComplete: "off",
          "aria-label": "Search indexed symbols or file paths",
          placeholder: "Find a function, class or file",
          onChange: (/** @type {any} */ e) => setQuery(e.target.value),
          onKeyDown: (/** @type {any} */ e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((i) => Math.min(matches.length - 1, i + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(0, i - 1));
            } else if (e.key === "Enter" && !pending && matches[active]) {
              choose(matches[active]);
            }
          },
        }),
        h(
          "span",
          { className: "palette-state mono" },
          pending
            ? "searching…"
            : trimmed
              ? `${matches.length} ${matches.length === 1 ? "result" : "results"}`
              : "most reworked",
        ),
      ),
      h(
        "div",
        {
          className: "palette-results",
          role: "listbox",
          "aria-busy": pending ? "true" : "false",
        },
        searchError
          ? h(
              "p",
              { className: "palette-note is-error", role: "alert" },
              `Search failed: ${searchError}`,
            )
          : null,
        found?.partial && !pending
          ? h(
              "p",
              { className: "palette-note" },
              "The search hit its time budget; refine the query for more results.",
            )
          : null,
        matches.length === 0
          ? h(
              "p",
              { className: "palette-note" },
              pending ? "Searching…" : "No matching indexed symbols.",
            )
          : matches.map((s, i) => {
              const { dir, base } = splitPath(s.path);
              return h(
                "button",
                {
                  key: s.symbolId,
                  type: "button",
                  role: "option",
                  "aria-selected": i === active ? "true" : "false",
                  className: `palette-item${i === active ? " is-active" : ""}`,
                  style: { "--i": String(Math.min(i, 12)) },
                  onMouseEnter: () => setActive(i),
                  onClick: () => choose(s),
                },
                h(
                  "span",
                  {
                    className: `kind-glyph kind-${s.kind}`,
                    "aria-hidden": "true",
                  },
                  KIND_GLYPH[s.kind] ?? "·",
                ),
                h("span", { className: `palette-kind kind-${s.kind}` }, s.kind),
                h(
                  "span",
                  { className: "palette-name" },
                  h(Highlight, { text: s.qualifiedName, query: trimmed }),
                ),
                h(
                  "span",
                  { className: "palette-path mono" },
                  h("span", { className: "dim" }, dir),
                  h(Highlight, { text: base, query: trimmed }),
                  `:${s.startLine}`,
                ),
              );
            }),
      ),
      h(
        "footer",
        { className: "palette-foot mono" },
        h("span", null, h("kbd", null, "↑"), h("kbd", null, "↓"), " move"),
        h("span", null, h("kbd", null, "↵"), " open"),
        h("span", null, h("kbd", null, "esc"), " close"),
      ),
    ),
  );
}
