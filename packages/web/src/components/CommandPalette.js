// @ts-check

import React, { useEffect, useMemo, useRef, useState } from "react";
import { fetchSymbols } from "../api.js";
import { createLatestSearch } from "../search.js";

const h = React.createElement;

/** Results shown per query. */
export const PALETTE_RESULT_LIMIT = 30;

/**
 * @typedef {{ symbolId: number, path: string, qualifiedName: string, kind: string, startLine: number, endLine: number }} PaletteSymbol
 * @typedef {{ items?: PaletteSymbol[], partial?: boolean }} PaletteSearchPage
 */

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
          if (e.key === "Enter" && !pending && matches[0]) {
            onSelectSymbol(matches[0]);
            onClose();
          }
        },
      }),
      h(
        "div",
        { className: "palette-results", "aria-busy": pending },
        searchError
          ? h(
              "p",
              { className: "muted", role: "alert", style: { padding: "12px" } },
              `Search failed: ${searchError}`,
            )
          : null,
        found?.partial && !pending
          ? h(
              "p",
              { className: "muted", style: { padding: "12px" } },
              "The search hit its time budget; refine the query for more results.",
            )
          : null,
        matches.length === 0
          ? h(
              "p",
              { className: "muted", style: { padding: "12px" } },
              pending ? "Searching..." : "No matching indexed symbols.",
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
