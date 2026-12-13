// @ts-check

import React from "react";

const h = React.createElement;

/**
 * @typedef {{ symbolId: number, qualifiedName: string, kind: string, startLine: number }} RailSymbol
 */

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
}) {
  return h(
    "aside",
    { className: "rail", "aria-label": "Indexed files" },
    h(
      "div",
      { className: "rail-header" },
      h("h2", { className: "panel-heading", style: { margin: 0 } }, "Files"),
      h(
        "div",
        { className: "field-group" },
        h(
          "label",
          { className: "field-label", htmlFor: "rail-filter" },
          "Filter files by path",
        ),
        h("input", {
          id: "rail-filter",
          className: "input mono",
          type: "text",
          value: filter,
          onChange: (/** @type {any} */ e) => onFilterChange(e.target.value),
        }),
      ),
    ),
    h(
      "div",
      { className: "rail-list", "data-testid": "file-rail" },
      files.length === 0
        ? h(
            "p",
            { className: "muted", style: { padding: "12px" } },
            filter.trim() ? "No indexed files match." : "No indexed files.",
          )
        : files.map((file) => {
            const open = file.path === openPath;
            return h(
              "div",
              { key: file.path },
              h(
                "button",
                {
                  type: "button",
                  className: `rail-file ${open ? "open" : ""}`,
                  "aria-expanded": open,
                  title: file.path,
                  onClick: () => onOpenFile(file.path),
                },
                h("span", { className: "rail-item-name" }, file.path),
                h(
                  "span",
                  { className: "rail-item-meta" },
                  String(file.symbolCount),
                ),
              ),
              open
                ? openSymbols.map((s) =>
                    h(
                      "button",
                      {
                        key: s.symbolId,
                        type: "button",
                        className: `rail-item ${selectedSymbolId === s.symbolId ? "selected" : ""}`,
                        onClick: () => onSelectSymbol(file.path, s.startLine),
                      },
                      h(
                        "span",
                        { className: "rail-item-name" },
                        s.qualifiedName,
                      ),
                      h(
                        "span",
                        { className: "rail-item-meta" },
                        `${s.kind} :${s.startLine}`,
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
            loadingMore ? "Loading files..." : "Load more files",
          )
        : null,
    ),
  );
}
