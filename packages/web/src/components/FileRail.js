// @ts-check

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { ancestorDirs, buildFileTree, flattenFileTree } from "../fileTree.js";
import { leafName } from "../format.js";
import { Icon } from "./Icon.js";
import { CollapseButton } from "./PanelStrip.js";

const h = React.createElement;

/**
 * @typedef {{ symbolId: number, qualifiedName: string, kind: string, startLine: number }} RailSymbol
 */

/** One-letter glyph per symbol kind. */
export const KIND_GLYPH = /** @type {Record<string, string>} */ ({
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
 * A short language tag for a file, from its extension.
 * @param {string} base
 */
function langOf(base) {
  const ext = base.includes(".") ? base.slice(base.lastIndexOf(".") + 1) : "";
  return ext.toLowerCase();
}

/**
 * Moves focus within the tree the way an editor's explorer does: up and down
 * between rows, right to open a folder or file (or step into it), left to
 * close it (or step out to its parent), Home and End to the ends.
 * @param {React.KeyboardEvent<HTMLElement>} e
 * @param {(path: string) => void} toggleDir
 * @param {(path: string) => void} toggleFile
 */
function onTreeKey(e, toggleDir, toggleFile) {
  const target = /** @type {HTMLElement} */ (e.target);
  const row = target.closest("[data-tree-row]");
  if (!(row instanceof HTMLElement)) return;
  const list = /** @type {HTMLElement} */ (e.currentTarget);
  const rows = /** @type {HTMLElement[]} */ (
    Array.from(list.querySelectorAll("[data-tree-row]"))
  );
  const i = rows.indexOf(row);
  const { kind, path = "", parent, open } = row.dataset;
  /** @param {HTMLElement|undefined} el */
  const focus = (el) => {
    if (!el) return;
    el.focus();
    el.scrollIntoView({ block: "nearest" });
  };
  switch (e.key) {
    case "ArrowDown":
      focus(rows[i + 1]);
      break;
    case "ArrowUp":
      focus(rows[i - 1]);
      break;
    case "Home":
      focus(rows[0]);
      break;
    case "End":
      focus(rows[rows.length - 1]);
      break;
    case "ArrowRight":
      if (kind === "symbol") return;
      if (open === "true") focus(rows[i + 1]);
      else if (kind === "dir") toggleDir(path);
      else toggleFile(path);
      break;
    case "ArrowLeft":
      if (kind !== "symbol" && open === "true") {
        if (kind === "dir") toggleDir(path);
        else toggleFile(path);
      } else if (parent) {
        focus(rows.find((r) => r.dataset.path === parent));
      }
      break;
    default:
      return;
  }
  e.preventDefault();
  e.stopPropagation();
}

/**
 * Left rail: indexed files as a folder tree, one page at a time from
 * `/api/files` (filtered on the server by path), with the open file expanded
 * to its symbols. Folders above the open file open by themselves; while a
 * filter is typed every folder is open. A page cut short by the query budget
 * still has a next page, so "Load more" covers it.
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
  const [expanded, setExpanded] = useState(
    () => new Set(openPath ? ancestorDirs(openPath) : []),
  );
  // Reveal the open file whenever it changes (search, Source clicks, links).
  useEffect(() => {
    if (!openPath) return;
    setExpanded((prev) => {
      const missing = ancestorDirs(openPath).filter((d) => !prev.has(d));
      if (missing.length === 0) return prev;
      const next = new Set(prev);
      for (const d of missing) next.add(d);
      return next;
    });
  }, [openPath]);

  const tree = useMemo(() => buildFileTree(files), [files]);
  const filtering = filter.trim() !== "";
  const rows = useMemo(
    () => flattenFileTree(tree, expanded, filtering),
    [tree, expanded, filtering],
  );

  const toggleDir = useCallback((/** @type {string} */ path) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  return h(
    "nav",
    { className: "rail", "aria-label": "Indexed files" },
    h(
      "div",
      { className: "rail-head" },
      h("span", { className: "panel-title" }, "Files"),
      h(
        "span",
        { className: "panel-count mono" },
        `${files.length}${hasMore ? "+" : ""}`,
      ),
      h(
        "button",
        {
          type: "button",
          className: "icon-btn rail-collapse-all",
          title: "Collapse folders",
          "aria-label": "Collapse folders",
          disabled: expanded.size === 0 || filtering,
          onClick: () => setExpanded(new Set()),
        },
        h(Icon, { name: "collapseAll", size: 15 }),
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
      { className: "rail-search" },
      h(
        "label",
        { className: "visually-hidden", htmlFor: "rail-filter" },
        "Filter files by path",
      ),
      h(
        "div",
        { className: "rail-filter" },
        h(Icon, { name: "search", size: 14 }),
        h("input", {
          id: "rail-filter",
          type: "text",
          placeholder: "Filter by path",
          spellCheck: false,
          autoComplete: "off",
          value: filter,
          onChange: (/** @type {any} */ e) => onFilterChange(e.target.value),
        }),
        filter
          ? h(
              "button",
              {
                type: "button",
                className: "rail-filter-clear",
                "aria-label": "Clear filter",
                onClick: () => onFilterChange(""),
              },
              h(Icon, { name: "x", size: 12 }),
            )
          : null,
      ),
    ),
    h(
      "div",
      {
        className: "rail-list",
        onKeyDown: (/** @type {React.KeyboardEvent<HTMLElement>} */ e) =>
          onTreeKey(e, toggleDir, onOpenFile),
      },
      files.length === 0
        ? h(
            "p",
            { className: "rail-empty" },
            filter ? "No indexed files match." : "No indexed files yet.",
          )
        : h(
            "ul",
            { className: "tree", role: "list" },
            rows.map((row) =>
              row.type === "dir"
                ? h(
                    "li",
                    { key: `d:${row.path}`, className: "tree-item" },
                    h(
                      "button",
                      {
                        type: "button",
                        className: `tree-row tree-dir${row.open ? " is-open" : ""}`,
                        style: /** @type {any} */ ({ "--depth": row.depth }),
                        title: row.path,
                        "aria-expanded": row.open ? "true" : "false",
                        "data-tree-row": "",
                        "data-kind": "dir",
                        "data-path": row.path,
                        "data-parent": row.parent ?? undefined,
                        "data-open": row.open ? "true" : "false",
                        onClick: () => toggleDir(row.path),
                      },
                      h(Icon, {
                        name: "chevronRight",
                        size: 12,
                        className: "tree-chevron",
                      }),
                      h(Icon, {
                        name: row.open ? "folderOpen" : "folder",
                        size: 14,
                        className: "tree-folder",
                      }),
                      h("span", { className: "tree-name" }, row.name),
                      row.open
                        ? null
                        : h(
                            "span",
                            {
                              className: "tree-count mono",
                              title: `${row.fileCount} files`,
                            },
                            String(row.fileCount),
                          ),
                    ),
                  )
                : renderFile(row),
            ),
          ),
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

  /** @param {Extract<import("../fileTree.js").TreeRow, { type: "file" }>} row */
  function renderFile(row) {
    const isOpen = row.path === openPath;
    const showSymbols = isOpen && openSymbols.length > 0;
    return h(
      "li",
      {
        key: `f:${row.path}`,
        className: `tree-item rail-file${isOpen ? " is-open" : ""}`,
      },
      h(
        "button",
        {
          type: "button",
          className: "tree-row rail-file-btn",
          style: /** @type {any} */ ({ "--depth": row.depth }),
          title: row.path,
          "aria-expanded": isOpen ? "true" : "false",
          "data-tree-row": "",
          "data-kind": "file",
          "data-path": row.path,
          "data-parent": row.parent ?? undefined,
          "data-open": showSymbols ? "true" : "false",
          onClick: () => onOpenFile(row.path),
        },
        h(Icon, {
          name: "chevronRight",
          size: 12,
          className: "tree-chevron",
        }),
        h(
          "span",
          { className: "tree-lang", "aria-hidden": "true" },
          h("span", {
            className: `rail-file-lang lang-${langOf(row.name)}`,
          }),
        ),
        h("span", { className: "tree-name rail-file-base" }, row.name),
        h(
          "span",
          {
            className: "tree-count mono",
            title: `${row.symbolCount} symbols`,
          },
          String(row.symbolCount),
        ),
      ),
      showSymbols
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
                    style: /** @type {any} */ ({ "--depth": row.depth + 1 }),
                    title: `${sym.qualifiedName} · line ${sym.startLine}`,
                    "data-tree-row": "",
                    "data-kind": "symbol",
                    "data-path": `${row.path}#${sym.symbolId}`,
                    "data-parent": row.path,
                    onClick: () => onSelectSymbol(row.path, sym.startLine),
                  },
                  h(
                    "span",
                    {
                      className: `kind-glyph kind-${sym.kind}`,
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
  }
}
