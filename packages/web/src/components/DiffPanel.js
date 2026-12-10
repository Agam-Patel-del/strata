// @ts-check

import React, { useMemo } from "react";
import { computeLineDiff } from "../diff.js";

const h = React.createElement;

/**
 * Render a symbol-only diff between two versions.
 * @param {{
 *   diffData: {
 *     fromVersion: { commit_oid: string, path: string, start_line: number, end_line: number }|null,
 *     toVersion: { commit_oid: string, path: string, start_line: number, end_line: number, change_class: string|null },
 *     beforeSource: string|null,
 *     afterSource: string|null,
 *   }|null,
 *   loading: boolean,
 * }} props
 */
export function DiffPanel({ diffData, loading }) {
  const diffLines = useMemo(() => {
    if (!diffData) return [];
    return computeLineDiff(diffData.beforeSource, diffData.afterSource);
  }, [diffData]);

  return h(
    "section",
    { className: "panel", "data-testid": "diff-panel" },
    h(
      "div",
      { className: "panel-header" },
      h("h2", null, "Symbol-Only Diff"),
      diffData
        ? h(
            "span",
            { className: "muted" },
            `${diffData.fromVersion ? diffData.fromVersion.commit_oid.slice(0, 8) : "root"} -> ${diffData.toVersion.commit_oid.slice(0, 8)} (${diffData.toVersion.path}:${diffData.toVersion.start_line}-${diffData.toVersion.end_line})`,
          )
        : null,
    ),
    loading
      ? h("p", { className: "muted" }, "Loading symbol diff...")
      : !diffData
        ? h(
            "p",
            { className: "muted" },
            "Select a commit on the timeline to inspect the symbol-only diff.",
          )
        : diffLines.length === 0
          ? h(
              "p",
              { className: "muted" },
              "Source unavailable (serve with a repository path to stream git blob slices).",
            )
          : h(
              "div",
              { className: "diff-view" },
              diffLines.map((line, idx) =>
                h(
                  "div",
                  { key: idx, className: `diff-line diff-${line.kind}` },
                  h("span", { className: "diff-ln" }, line.oldLine ?? ""),
                  h("span", { className: "diff-ln" }, line.newLine ?? ""),
                  h(
                    "span",
                    { className: "diff-marker" },
                    line.kind === "add"
                      ? "+"
                      : line.kind === "remove"
                        ? "-"
                        : " ",
                  ),
                  h("code", null, line.text),
                ),
              ),
            ),
  );
}
