// @ts-check

import React, { useMemo } from "react";
import { tokenizeCodeLine } from "../highlight.js";

const h = React.createElement;

/**
 * Interactive repository file viewer with clickable line numbers that resolve
 * to enclosing symbols, plus symbol jump chips.
 * @param {{
 *   fileData: {
 *     path: string,
 *     commitOid: string,
 *     content: string|null,
 *     symbols: Array<{ symbolId: number, qualifiedName: string, kind: string, startLine: number, endLine: number }>,
 *   }|null,
 *   selectedSymbolId: number|null,
 *   selectedLine: number|null,
 *   lineNotice: string|null,
 *   loading: boolean,
 *   onSelectLine: (path: string, line: number) => void,
 * }} props
 */
export function FileViewerPanel({
  fileData,
  selectedSymbolId,
  selectedLine,
  lineNotice,
  loading,
  onSelectLine,
}) {
  const lines = useMemo(() => {
    if (!fileData?.content) return [];
    return fileData.content.split(/\r?\n/);
  }, [fileData?.content]);

  if (loading) {
    return h(
      "section",
      { "data-testid": "file-viewer-panel" },
      h("div", { className: "skeleton-line", style: { width: "40%" } }),
      h("div", {
        className: "skeleton-line",
        style: { width: "100%", height: "220px" },
      }),
    );
  }

  if (!fileData) {
    return h(
      "p",
      { className: "empty-prose", "data-testid": "file-viewer-panel" },
      "Select a file from the left rail to browse its source and click any line to inspect its symbol history.",
    );
  }

  const activeSym =
    fileData.symbols.find((s) => s.symbolId === selectedSymbolId) ?? null;

  return h(
    "section",
    { "data-testid": "file-viewer-panel" },
    h(
      "div",
      { className: "section-head" },
      h("h2", { className: "section-title mono" }, fileData.path),
      h(
        "span",
        { className: "muted mono" },
        `${fileData.commitOid.slice(0, 7)} · ${fileData.symbols.length} symbol(s)`,
      ),
    ),
    fileData.symbols.length > 0
      ? h(
          "div",
          {
            className: "chip-row",
            role: "group",
            "aria-label": "Symbols in file",
          },
          fileData.symbols.map((s) =>
            h(
              "button",
              {
                key: s.symbolId,
                type: "button",
                className: "filter-chip",
                "aria-pressed":
                  selectedSymbolId === s.symbolId ? "true" : "false",
                onClick: () => onSelectLine(fileData.path, s.startLine),
              },
              h("span", { className: "mono" }, s.qualifiedName),
              h("span", { className: "muted tabular" }, `:${s.startLine}`),
            ),
          ),
        )
      : null,
    lineNotice
      ? h("div", { className: "banner" }, h("span", null, lineNotice))
      : null,
    lines.length === 0
      ? h(
          "p",
          { className: "empty-prose" },
          "File source unavailable. Serve with a repository path to stream git file contents.",
        )
      : h(
          "div",
          { className: "diff-view code-browser" },
          lines.map((text, idx) => {
            const lineNum = idx + 1;
            const enclosing = fileData.symbols.some(
              (s) => lineNum >= s.startLine && lineNum <= s.endLine,
            );
            const inSelected =
              activeSym !== null &&
              lineNum >= activeSym.startLine &&
              lineNum <= activeSym.endLine;
            const isClicked = selectedLine === lineNum;
            return h(
              "button",
              {
                key: lineNum,
                type: "button",
                className: `code-line-btn ${enclosing ? "in-symbol" : ""} ${inSelected ? "in-selected-symbol" : ""} ${isClicked ? "is-clicked-line" : ""}`,
                onClick: () => onSelectLine(fileData.path, lineNum),
              },
              h("span", { className: "diff-ln" }, lineNum),
              h(
                "code",
                null,
                tokenizeCodeLine(text).map((tok, tIdx) =>
                  tok.type === "plain"
                    ? tok.text
                    : h(
                        "span",
                        { key: tIdx, className: `tok-${tok.type}` },
                        tok.text,
                      ),
                ),
              ),
            );
          }),
        ),
  );
}
