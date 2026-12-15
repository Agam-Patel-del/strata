// @ts-check

import React from "react";
import { leafName, splitPath } from "../format.js";
import { CollapseButton } from "./PanelStrip.js";

const h = React.createElement;

/**
 * @typedef {{ symbolId: number, qualifiedName: string, kind: string, startLine: number }} RailSymbol
 */

/** One-letter glyph per symbol kind. */
const KIND_GLYPH = /** @type {Record<string, string>} */ ({
  function: "ƒ",
  method: "m",
  class: "C",
  interface: "I",
  type: "T",
  enum: "E",
  namespace: "N",
  variable: "v",
});

/**
 * Left rail: indexed files, one page at a time from `/api/files` (filtered on
 * the server by path), with the open file expanded to its symbols. A page cut
 * short by the query budget still has a next page, so "Load more" covers it.
 * @param {{
 *   files: Array<{ path: string, symbolCount: number }>,
 *   hasMore: boolean,
 *   loadingMore: boolean,
 *   filter: string,
 *   openPath: string|null,
 *   openSymbols: RailSymbol[],
 *   selectedSymbolId: number|null,
 *   onFilterChange: (value: string) => void,
 *   onOpenFile: (path: string) => void,
 *   onSelectSymbol: (path: string, line: number) => void,
 *   onLoadMore: () => void,
 *   onCollapse?: () => void,
 * }} props
 */
export function FileRail({
  files,
  hasMore,
  loadingMore,
  filter,
  openPath,
  openSymbols,
  selectedSymbolId,
  onFilterChange,
  onOpenFile,
  onSelectSymbol,
  onLoadMore,
  onCollapse,
}) {
  return h(
    "nav",
    { className: "rail", "aria-label": "Indexed files" },
    h(
      "div",
      { className: "rail-head" },
      h(
        "label",
        { className: "visually-hidden", htmlFor: "rail-filter" },
        "Filter files by path",
      ),
      h(
        "div",
        { className: "rail-filter" },
        h(
          "svg",
          {
            width: 13,
            height: 13,
            viewBox: "0 0 16 16",
            "aria-hidden": "true",
          },
          h("circle", {
            cx: 7,
            cy: 7,
            r: 5,
            fill: "none",
            stroke: "currentColor",
            strokeWidth: 1.5,
          }),
          h("path", {
            d: "m11 11 3.5 3.5",
            stroke: "currentColor",
            strokeWidth: 1.5,
          }),
        ),
        h("input", {
          id: "rail-filter",
          type: "text",
          placeholder: "Filter files",
          spellCheck: false,
          autoComplete: "off",
          value: filter,
          onChange: (/** @type {any} */ e) => onFilterChange(e.target.value),
        }),
      ),
      onCollapse
        ? h(CollapseButton, {
            side: "left",
            label: "files",
            shortcut: "[",
            onClick: onCollapse,
          })
        : null,
    ),
    h(
      "div",
      { className: "rail-list" },
      files.length === 0
        ? h(
            "p",
            { className: "rail-empty" },
            filter ? "No indexed files match." : "No indexed files yet.",
          )
        : files.map((file) => {
            const isOpen = file.path === openPath;
            const { dir, base } = splitPath(file.path);
            return h(
              "div",
              {
                key: file.path,
                className: `rail-file${isOpen ? " is-open" : ""}`,
              },
              h(
                "button",
                {
                  type: "button",
                  className: "rail-file-btn",
                  title: file.path,
                  "aria-expanded": isOpen ? "true" : "false",
                  onClick: () => onOpenFile(file.path),
                },
                h(
                  "span",
                  { className: "rail-file-name" },
                  dir ? h("span", { className: "rail-file-dir" }, dir) : null,
                  h("span", { className: "rail-file-base" }, base),
                ),
                h(
                  "span",
                  {
                    className: "rail-file-count mono",
                    title: `${file.symbolCount} symbols`,
                  },
                  String(file.symbolCount),
                ),
              ),
              isOpen && openSymbols.length > 0
                ? h(
                    "ul",
                    { className: "rail-symbols" },
                    openSymbols.map((sym) =>
                      h(
                        "li",
                        { key: sym.symbolId },
                        h(
                          "button",
                          {
                            type: "button",
                            className:
                              `rail-item ${sym.symbolId === selectedSymbolId ? "selected" : ""}`.trim(),
                            title: `${sym.qualifiedName} · line ${sym.startLine}`,
                            onClick: () =>
                              onSelectSymbol(file.path, sym.startLine),
                          },
                          h(
                            "span",
                            {
                              className: `rail-kind kind-${sym.kind}`,
                              "aria-hidden": "true",
                            },
                            KIND_GLYPH[sym.kind] ?? "·",
                          ),
                          h(
                            "span",
                            { className: "rail-item-name" },
                            leafName(sym.qualifiedName),
                          ),
                          h(
                            "span",
                            { className: "rail-item-line mono" },
                            String(sym.startLine),
                          ),
                        ),
                      ),
                    ),
                  )
                : null,
            );
          }),
      hasMore
        ? h(
            "button",
            {
              type: "button",
              className: "rail-more",
              disabled: loadingMore,
              onClick: onLoadMore,
            },
            loadingMore ? "Loading…" : "Load more files",
          )
        : null,
    ),
  );
}
