// @ts-check

import React, { useMemo, useState } from "react";
import { computeVisibleWindow } from "../virtualize.js";

const h = React.createElement;
const ROW_HEIGHT = 56;
const VIEWPORT_HEIGHT = 360;

const CHANGE_CLASSES = [
  "all",
  "add",
  "behavior",
  "signature",
  "format",
  "rename",
  "move",
  "refactor",
];

/**
 * Virtualized symbol timeline with author and change-class filters.
 * @param {{
 *   versions: Array<{ id: number, commit_oid: string, commit_seq: number, path: string, qualified_name: string, start_line: number, end_line: number, change_class: string|null, author_name: string|null, authored_at: number, message: string|null }>,
 *   selectedVersionId: number|null,
 *   onSelectVersion: (versionId: number) => void,
 * }} props
 */
export function TimelinePanel({
  versions,
  selectedVersionId,
  onSelectVersion,
}) {
  const [authorFilter, setAuthorFilter] = useState("all");
  const [classFilter, setClassFilter] = useState("all");
  const [scrollTop, setScrollTop] = useState(0);

  const authors = useMemo(() => {
    const set = new Set();
    for (const v of versions) {
      if (v.author_name) set.add(v.author_name);
    }
    return ["all", ...Array.from(set).sort()];
  }, [versions]);

  const filtered = useMemo(() => {
    return versions.filter((v) => {
      if (authorFilter !== "all" && v.author_name !== authorFilter) {
        return false;
      }
      if (
        classFilter !== "all" &&
        (v.change_class ?? "unknown") !== classFilter
      ) {
        return false;
      }
      return true;
    });
  }, [versions, authorFilter, classFilter]);

  const win = computeVisibleWindow(
    filtered.length,
    scrollTop,
    VIEWPORT_HEIGHT,
    ROW_HEIGHT,
  );
  const visibleRows = filtered.slice(win.startIndex, win.endIndex);

  return h(
    "section",
    { className: "panel", "data-testid": "timeline-panel" },
    h(
      "div",
      { className: "panel-header" },
      h("h2", null, `Symbol Timeline (${filtered.length})`),
      h(
        "div",
        { className: "filters" },
        h(
          "select",
          {
            "aria-label": "Filter by change class",
            value: classFilter,
            onChange: (/** @type {any} */ e) => {
              setClassFilter(e.target.value);
              setScrollTop(0);
            },
          },
          CHANGE_CLASSES.map((c) => h("option", { key: c, value: c }, c)),
        ),
        h(
          "select",
          {
            "aria-label": "Filter by author",
            value: authorFilter,
            onChange: (/** @type {any} */ e) => {
              setAuthorFilter(e.target.value);
              setScrollTop(0);
            },
          },
          authors.map((a) => h("option", { key: a, value: a }, a)),
        ),
      ),
    ),
    filtered.length === 0
      ? h(
          "p",
          { className: "muted" },
          "No symbol versions match the current filters.",
        )
      : h(
          "div",
          {
            className: "timeline-viewport",
            style: { height: `${VIEWPORT_HEIGHT}px`, overflowY: "auto" },
            onScroll: (/** @type {any} */ e) =>
              setScrollTop(e.currentTarget.scrollTop),
          },
          h(
            "div",
            { style: { height: `${win.totalHeight}px`, position: "relative" } },
            h(
              "div",
              {
                style: {
                  position: "absolute",
                  top: `${win.offsetTop}px`,
                  left: 0,
                  right: 0,
                },
              },
              visibleRows.map((v) => {
                const cls = v.change_class ?? "unknown";
                const subject = (v.message ?? "").split(/\r?\n/)[0];
                const isSelected = v.id === selectedVersionId;
                return h(
                  "button",
                  {
                    key: v.id,
                    type: "button",
                    className: `timeline-row ${isSelected ? "selected" : ""}`,
                    style: { height: `${ROW_HEIGHT}px` },
                    onClick: () => onSelectVersion(v.id),
                  },
                  h("span", { className: `class-pill class-${cls}` }, cls),
                  h(
                    "span",
                    { className: "commit-oid" },
                    v.commit_oid.slice(0, 8),
                  ),
                  h(
                    "span",
                    { className: "commit-msg" },
                    subject || "(no message)",
                  ),
                  h(
                    "span",
                    { className: "commit-meta" },
                    `${v.author_name ?? "unknown"} · ${v.path}:${v.start_line}-${v.end_line}`,
                  ),
                );
              }),
            ),
          ),
        ),
  );
}
