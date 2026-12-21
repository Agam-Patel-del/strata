// @ts-check

import React, { useEffect, useMemo, useRef } from "react";
import { leafName, shortOid } from "../format.js";
import { CodeText } from "./DiffPanel.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/**
 * The file at the indexed HEAD. The gutter marks where each symbol starts and
 * how far it reaches; the open symbol is lit. Clicking a line opens the
 * innermost symbol around it.
 * @param {{
 *   fileData: {
 *     path: string,
 *     commitOid: string,
 *     content: string|null,
 *     contentIncomplete?: boolean,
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
  const scrollRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const lines = useMemo(
    () => (fileData?.content ?? "").split(/\r?\n/),
    [fileData],
  );
  const selected =
    fileData?.symbols.find((s) => s.symbolId === selectedSymbolId) ?? null;

  // Symbol starting on each line (the outermost, for its label).
  const startsAt = useMemo(() => {
    /** @type {Map<number, { qualifiedName: string, kind: string }>} */
    const m = new Map();
    for (const s of [...(fileData?.symbols ?? [])].sort(
      (a, b) => b.endLine - b.startLine - (a.endLine - a.startLine),
    )) {
      if (!m.has(s.startLine)) m.set(s.startLine, s);
    }
    return m;
  }, [fileData]);
  // Nesting depth of each line, for the gutter's shading.
  const depth = useMemo(() => {
    const d = new Uint8Array(lines.length + 2);
    for (const s of fileData?.symbols ?? []) {
      for (let l = s.startLine; l <= Math.min(s.endLine, lines.length); l += 1)
        d[l] = Math.min(255, d[l] + 1);
    }
    return d;
  }, [fileData, lines.length]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !selected) return;
    const row = el.querySelector(`[data-line="${selected.startLine}"]`);
    if (row && "scrollIntoView" in row) row.scrollIntoView({ block: "center" });
  }, [selected?.symbolId, fileData?.path]);

  if (!fileData) {
    return h(
      "section",
      { className: "source is-empty" },
      h(
        "p",
        null,
        loading
          ? "Opening file…"
          : "Open a file from the left to read it here.",
      ),
    );
  }

  return h(
    "section",
    { className: "source", "aria-label": `Source of ${fileData.path}` },
    h(
      "header",
      { className: "source-head" },
      h(
        "span",
        { className: "source-path mono" },
        h(Icon, { name: "file", size: 14 }),
        fileData.path,
      ),
      h(
        "span",
        { className: "source-meta" },
        h("span", null, `${lines.length} lines`),
        h("span", null, `${fileData.symbols.length} symbols`),
        h(
          "span",
          { className: "mono", title: "Indexed HEAD" },
          h(Icon, { name: "commit", size: 13 }),
          shortOid(fileData.commitOid).slice(0, 7),
        ),
      ),
    ),
    fileData.contentIncomplete
      ? h(
          "p",
          { className: "source-notice", role: "status" },
          h(Icon, { name: "info", size: 14 }),
          fileData.content === null
            ? "The file's text could not be read in time (partial data)."
            : `Showing the first ${lines.length} lines; the rest of the file is over the read limit (partial data).`,
        )
      : null,
    lineNotice
      ? h(
          "p",
          { className: "source-notice", role: "status" },
          h(Icon, { name: "info", size: 14 }),
          lineNotice,
        )
      : null,
    h(
      "div",
      {
        className: `source-body${loading ? " is-loading" : ""}`,
        ref: scrollRef,
      },
      lines.map((text, i) => {
        const n = i + 1;
        const inSel =
          selected && n >= selected.startLine && n <= selected.endLine;
        const label = startsAt.get(n);
        return h(
          "button",
          {
            key: n,
            type: "button",
            "data-line": n,
            className: `code-line-btn${inSel ? " in-selected-symbol" : ""}${n === selectedLine ? " is-clicked" : ""}`,
            style: { "--depth": String(depth[n]) },
            onClick: () => onSelectLine(fileData.path, n),
          },
          h("span", { className: "code-ln mono" }, String(n)),
          h("span", { className: "code-gutter", "aria-hidden": "true" }),
          h("code", { className: "code-text" }, h(CodeText, { text })),
          label
            ? h(
                "span",
                { className: `code-label kind-${label.kind}` },
                leafName(label.qualifiedName),
              )
            : null,
        );
      }),
    ),
  );
}
