// @ts-check

import React, { useMemo, useState } from "react";
import { computeVisibleWindow } from "../virtualize.js";
import { ChangeBadge, ChangeShape } from "./ChangeBadge.js";

const h = React.createElement;
const ROW_HEIGHT = 44;
const VIEWPORT_HEIGHT = 396;

const CHANGE_CLASSES = [
  "add",
  "behavior",
  "signature",
  "format",
  "rename",
  "move",
  "refactor",
  "delete",
];

/**
 * Virtualized symbol timeline with Strata bands, shape+color+text filter chips,
 * suspect overlay ring, keyboard navigation, and accessible table toggle.
 * @param {{
 *   versions: Array<{ id: number, commit_oid: string, commit_seq: number, path: string, qualified_name: string, start_line: number, end_line: number, change_class: string|null, author_name: string|null, authored_at: number, message: string|null }>,
 *   suspectOids?: Set<string>,
 *   selectedVersionId: number|null,
 *   onSelectVersion: (versionId: number) => void,
 *   totalVersions?: number,
 *   hasOlder?: boolean,
 *   loadingOlder?: boolean,
 *   onLoadOlder?: () => void,
 * }} props
 */
export function TimelinePanel({
  versions,
  suspectOids = new Set(),
  selectedVersionId,
  onSelectVersion,
  totalVersions = 0,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
}) {
  const [authorFilter, setAuthorFilter] = useState("all");
  const [activeClasses, setActiveClasses] = useState(
    /** @type {Set<string>} */ (new Set()),
  );
  const [viewMode, setViewMode] = useState(
    /** @type {'timeline'|'table'} */ ("timeline"),
  );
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
        activeClasses.size > 0 &&
        !activeClasses.has(v.change_class ?? "unknown")
      ) {
        return false;
      }
      return true;
    });
  }, [versions, authorFilter, activeClasses]);

  const toggleClass = (/** @type {string} */ cls) => {
    setActiveClasses((prev) => {
      const next = new Set(prev);
      if (next.has(cls)) next.delete(cls);
      else next.add(cls);
      return next;
    });
    setScrollTop(0);
  };

  const handleKeyDown = (/** @type {any} */ e) => {
    if (filtered.length === 0) return;
    const idx = filtered.findIndex((v) => v.id === selectedVersionId);
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      e.preventDefault();
      const next =
        filtered[Math.min(filtered.length - 1, Math.max(0, idx + 1))];
      if (next) onSelectVersion(next.id);
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      e.preventDefault();
      const prev = filtered[Math.max(0, idx - 1)];
      if (prev) onSelectVersion(prev.id);
    }
  };

  const win = computeVisibleWindow(
    filtered.length,
    scrollTop,
    VIEWPORT_HEIGHT,
    ROW_HEIGHT,
  );
  const visibleRows = filtered.slice(win.startIndex, win.endIndex);

  return h(
    "section",
    {
      "data-testid": "timeline-panel",
      onKeyDown: handleKeyDown,
    },
    h(
      "div",
      { className: "section-head" },
      h(
        "h2",
        { className: "section-title" },
        totalVersions > versions.length
          ? `Symbol Timeline (${filtered.length} of ${totalVersions})`
          : `Symbol Timeline (${filtered.length})`,
      ),
      hasOlder && onLoadOlder
        ? h(
            "button",
            {
              type: "button",
              className: "btn-secondary btn-compact",
              "data-testid": "timeline-load-older",
              disabled: loadingOlder,
              onClick: () => onLoadOlder(),
            },
            loadingOlder ? "Loading older…" : "Load older versions",
          )
        : null,
      h(
        "div",
        { style: { display: "flex", gap: "8px", alignItems: "center" } },
        h(
          "select",
          {
            className: "input",
            "aria-label": "Filter by author",
            value: authorFilter,
            onChange: (/** @type {any} */ e) => {
              setAuthorFilter(e.target.value);
              setScrollTop(0);
            },
          },
          authors.map((a) => h("option", { key: a, value: a }, a)),
        ),
        h(
          "button",
          {
            type: "button",
            className: "btn-secondary btn-compact",
            onClick: () =>
              setViewMode((m) => (m === "timeline" ? "table" : "timeline")),
          },
          viewMode === "timeline" ? "View as table" : "View as timeline",
        ),
      ),
    ),
    h(
      "div",
      {
        className: "chip-row",
        role: "group",
        "aria-label": "Change class filter and legend",
      },
      CHANGE_CLASSES.map((cls) => {
        const pressed = activeClasses.has(cls);
        return h(
          "button",
          {
            key: cls,
            type: "button",
            className: "filter-chip",
            "aria-pressed": pressed ? "true" : "false",
            onClick: () => toggleClass(cls),
          },
          h(ChangeShape, { changeClass: cls, size: 11 }),
          h("span", null, cls),
        );
      }),
    ),
    filtered.length === 0
      ? h(
          "p",
          { className: "empty-prose" },
          "No commits match the selected filters. Clear a filter or select another symbol from the left rail.",
        )
      : viewMode === "table"
        ? h(
            "table",
            { className: "data-table" },
            h(
              "thead",
              null,
              h(
                "tr",
                null,
                h("th", null, "Class"),
                h("th", null, "Commit"),
                h("th", null, "Message"),
                h("th", null, "Author"),
                h("th", null, "Location"),
              ),
            ),
            h(
              "tbody",
              null,
              visibleRows.map((v) => {
                const cls = v.change_class ?? "unknown";
                const subject = (v.message ?? "").split(/\r?\n/)[0];
                const isSelected = v.id === selectedVersionId;
                return h(
                  "tr",
                  {
                    key: v.id,
                    className: isSelected ? "selected" : "",
                    onClick: () => onSelectVersion(v.id),
                    style: { cursor: "pointer" },
                  },
                  h("td", null, h(ChangeBadge, { changeClass: cls })),
                  h("td", { className: "mono" }, v.commit_oid.slice(0, 7)),
                  h("td", null, subject || "(no message)"),
                  h("td", { className: "muted" }, v.author_name ?? "unknown"),
                  h(
                    "td",
                    { className: "mono muted tabular" },
                    `${v.path}:${v.start_line}-${v.end_line}`,
                  ),
                );
              }),
            ),
          )
        : h(
            "div",
            {
              className: "timeline-viewport",
              style: {
                maxHeight: `${VIEWPORT_HEIGHT}px`,
                overflowY:
                  win.totalHeight > VIEWPORT_HEIGHT ? "auto" : "hidden",
              },
              onScroll: (/** @type {any} */ e) => {
                setScrollTop(e.currentTarget.scrollTop);
                // Oldest versions are at the top: reaching it loads the next page.
                if (
                  e.currentTarget.scrollTop === 0 &&
                  hasOlder &&
                  !loadingOlder &&
                  onLoadOlder
                ) {
                  onLoadOlder();
                }
              },
            },
            h(
              "div",
              {
                style: { height: `${win.totalHeight}px`, position: "relative" },
              },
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
                visibleRows.map((v, idx) => {
                  const cls = v.change_class ?? "unknown";
                  const subject = (v.message ?? "").split(/\r?\n/)[0];
                  const isSelected = v.id === selectedVersionId;
                  const isSuspect = suspectOids.has(v.commit_oid);
                  const bandMonth = new Date(
                    (v.authored_at || 0) * 1000,
                  ).getUTCMonth();
                  const altBand = bandMonth % 2 === 1;
                  const rowIndex = win.startIndex + idx;
                  return h(
                    "button",
                    {
                      key: v.id,
                      type: "button",
                      "data-row-index": rowIndex,
                      className: `timeline-row ${altBand ? "band-alt" : ""} ${isSelected ? "selected" : ""} ${isSuspect ? "is-suspect" : ""}`,
                      style: { height: `${ROW_HEIGHT}px` },
                      onClick: () => onSelectVersion(v.id),
                    },
                    h(
                      "span",
                      { className: "timeline-track" },
                      h(
                        "span",
                        {
                          className: "timeline-node",
                          title: isSuspect ? `${cls} (suspect)` : cls,
                        },
                        h(ChangeShape, { changeClass: cls, size: 12 }),
                      ),
                    ),
                    h("span", { className: "timeline-class-label" }, cls),
                    h(
                      "span",
                      { className: "mono muted" },
                      v.commit_oid.slice(0, 7),
                    ),
                    h(
                      "span",
                      {
                        style: {
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        },
                      },
                      subject || "(no message)",
                      isSuspect
                        ? h("span", { className: "suspect-pill" }, "suspect")
                        : null,
                    ),
                    h(
                      "span",
                      { className: "mono muted tabular" },
                      `${v.author_name ?? "unknown"} · :${v.start_line}-${v.end_line}`,
                    ),
                  );
                }),
              ),
            ),
          ),
  );
}
