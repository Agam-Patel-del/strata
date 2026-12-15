// @ts-check

import React, { useEffect, useMemo, useRef, useState } from "react";
import { CHANGE_CLASSES, classInfo } from "../classes.js";
import { formatDate, formatMonth, shortOid, subjectOf } from "../format.js";
import { computeVisibleWindow } from "../virtualize.js";

const h = React.createElement;

/** Height of one layer row in pixels (fixed, for virtualization). */
export const LAYER_HEIGHT = 30;
/** Viewport height assumed before the panel is measured (and when rendered on a server). */
const DEFAULT_VIEWPORT = 560;

/**
 * @typedef {{ id: number, commit_oid: string, commit_seq: number, path: string, qualified_name: string, start_line: number, end_line: number, change_class: string|null, author_name?: string|null, authored_at?: number, message?: string|null }} Version
 */

/**
 * The symbol's history as a core sample: one layer per version, newest on top.
 * A layer's width is the symbol's size at that version, its color the change
 * class. Only the layers in view are rendered, so 10,000-version histories stay
 * responsive.
 * @param {{
 *   versions: Version[],
 *   totalVersions?: number,
 *   hasOlder?: boolean,
 *   loadingOlder?: boolean,
 *   onLoadOlder?: () => void,
 *   suspectRanks?: Map<string, number>,
 *   edgesByTo?: Map<number, { type: string, score: number, reason: string }>,
 *   selectedVersionId: number|null,
 *   onSelectVersion: (id: number) => void,
 *   replaying?: boolean,
 *   replaySpeed?: number,
 *   onToggleReplay?: () => void,
 *   onReplaySpeed?: (speed: number) => void,
 * }} props
 */
export function CoreSample({
  versions,
  totalVersions,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  suspectRanks = new Map(),
  edgesByTo = new Map(),
  selectedVersionId,
  onSelectVersion,
  replaying = false,
  replaySpeed = 1,
  onToggleReplay,
  onReplaySpeed,
}) {
  const [hiddenClasses, setHiddenClasses] = useState(
    /** @type {Set<string>} */ (new Set()),
  );
  const [author, setAuthor] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  // Layers settle in when a symbol's history first appears (not while scrolling).
  const firstId = versions[0]?.id ?? null;
  const [settling, setSettling] = useState(true);
  useEffect(() => {
    setSettling(true);
    const t = setTimeout(() => setSettling(false), 1400);
    return () => clearTimeout(t);
  }, [firstId]);
  const [viewport, setViewport] = useState(DEFAULT_VIEWPORT);
  const scrollRef = useRef(/** @type {HTMLDivElement|null} */ (null));

  // Newest first: geology puts the youngest layer on top.
  const newestFirst = useMemo(() => [...versions].reverse(), [versions]);
  const classCounts = useMemo(() => {
    /** @type {Map<string, number>} */
    const counts = new Map();
    for (const v of versions) {
      const c = v.change_class ?? "unknown";
      counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    return counts;
  }, [versions]);
  const authors = useMemo(() => {
    /** @type {Map<string, number>} */
    const counts = new Map();
    for (const v of versions) {
      const a = v.author_name ?? "unknown";
      counts.set(a, (counts.get(a) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [versions]);
  const shown = useMemo(
    () =>
      newestFirst.filter(
        (v) =>
          !hiddenClasses.has(v.change_class ?? "unknown") &&
          (!author || (v.author_name ?? "unknown") === author),
      ),
    [newestFirst, hiddenClasses, author],
  );
  // Widths span the symbol's own range of sizes, so growth and shrinkage show
  // even when it only ever varied between, say, 80 and 110 lines.
  const sizeRange = useMemo(() => {
    const sizes = versions.map((v) => v.end_line - v.start_line + 1);
    return { min: Math.min(...sizes, 1), max: Math.max(...sizes, 1) };
  }, [versions]);
  /** @param {number} size */
  const widthOf = (size) => {
    const span = sizeRange.max - sizeRange.min;
    if (span <= 0) return 70;
    return 22 + 78 * Math.sqrt((size - sizeRange.min) / span);
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() =>
      setViewport(el.clientHeight || DEFAULT_VIEWPORT),
    );
    ro.observe(el);
    setViewport(el.clientHeight || DEFAULT_VIEWPORT);
    return () => ro.disconnect();
  }, []);

  const selectedIndex = shown.findIndex((v) => v.id === selectedVersionId);

  // Keep the selected layer in view when it changes from outside or by keys.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || selectedIndex < 0) return;
    const top = selectedIndex * LAYER_HEIGHT;
    // Out of view: bring it to the middle, which stays on screen even while
    // the page header still pushes the bottom of this panel below the window.
    if (
      top < el.scrollTop ||
      top + LAYER_HEIGHT > el.scrollTop + el.clientHeight
    ) {
      el.scrollTop = Math.max(0, top - el.clientHeight / 2 + LAYER_HEIGHT / 2);
    }
  }, [selectedIndex]);

  const win = computeVisibleWindow(
    shown.length,
    scrollTop,
    viewport,
    LAYER_HEIGHT,
    6,
  );
  const rows = shown.slice(win.startIndex, win.endIndex);

  const onKeyDown = (/** @type {React.KeyboardEvent} */ e) => {
    if (shown.length === 0) return;
    const step =
      e.key === "ArrowDown" || e.key === "j"
        ? 1
        : e.key === "ArrowUp" || e.key === "k"
          ? -1
          : 0;
    if (step === 0) return;
    e.preventDefault();
    const next = Math.min(
      shown.length - 1,
      Math.max(0, (selectedIndex < 0 ? -1 : selectedIndex) + step),
    );
    onSelectVersion(shown[next].id);
  };

  const toggleClass = (/** @type {string} */ id) =>
    setHiddenClasses((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const total = totalVersions ?? versions.length;

  return h(
    "section",
    { className: "core", "aria-label": `Symbol Timeline (${total})` },
    h(
      "header",
      { className: "core-head" },
      h(
        "div",
        { className: "core-title" },
        h("h2", null, "Core sample"),
        h(
          "span",
          { className: "core-count mono" },
          `${total} ${total === 1 ? "layer" : "layers"}`,
          versions.length < total ? ` · ${versions.length} loaded` : "",
        ),
        h(
          "span",
          { className: "visually-hidden" },
          `Symbol Timeline (${total})`,
        ),
        onToggleReplay && versions.length > 1
          ? h(
              "div",
              { className: `replay${replaying ? " is-playing" : ""}` },
              h(
                "button",
                {
                  type: "button",
                  className: "replay-btn",
                  onClick: onToggleReplay,
                  title: replaying
                    ? "Pause (p)"
                    : "Replay this symbol's history from its birth (p)",
                },
                h(
                  "svg",
                  {
                    width: 10,
                    height: 10,
                    viewBox: "0 0 10 10",
                    "aria-hidden": "true",
                  },
                  replaying
                    ? [
                        h("rect", {
                          key: "a",
                          x: 1.5,
                          y: 1,
                          width: 2.4,
                          height: 8,
                          fill: "currentColor",
                        }),
                        h("rect", {
                          key: "b",
                          x: 6.1,
                          y: 1,
                          width: 2.4,
                          height: 8,
                          fill: "currentColor",
                        }),
                      ]
                    : h("path", { d: "M2 1 9 5 2 9Z", fill: "currentColor" }),
                ),
                replaying ? "Pause" : "Replay",
              ),
              h(
                "span",
                {
                  className: "replay-speed",
                  role: "group",
                  "aria-label": "Replay speed",
                },
                [0.5, 1, 2, 4].map((s) =>
                  h(
                    "button",
                    {
                      key: s,
                      type: "button",
                      "aria-pressed": replaySpeed === s ? "true" : "false",
                      onClick: () => onReplaySpeed?.(s),
                    },
                    s === 0.5 ? "½×" : `${s}×`,
                  ),
                ),
              ),
            )
          : null,
      ),
      h(
        "div",
        { className: "core-filters" },
        CHANGE_CLASSES.filter((c) => classCounts.has(c.id)).map((c) =>
          h(
            "button",
            {
              key: c.id,
              type: "button",
              className: `chip cls-${c.id}${hiddenClasses.has(c.id) ? " is-off" : ""}`,
              "aria-pressed": hiddenClasses.has(c.id) ? "false" : "true",
              title: `${c.meaning}. Click to ${hiddenClasses.has(c.id) ? "show" : "hide"}.`,
              onClick: () => toggleClass(c.id),
            },
            h("span", { className: "chip-swatch", "aria-hidden": "true" }),
            c.label,
            h(
              "span",
              { className: "chip-n mono" },
              String(classCounts.get(c.id)),
            ),
          ),
        ),
        authors.length > 1
          ? h(
              "select",
              {
                className: "core-author",
                "aria-label": "Filter by author",
                value: author,
                onChange: (/** @type {any} */ e) => setAuthor(e.target.value),
              },
              h("option", { value: "" }, `All authors (${authors.length})`),
              authors.map(([name, n]) =>
                h("option", { key: name, value: name }, `${name} · ${n}`),
              ),
            )
          : null,
      ),
    ),
    h(
      "div",
      {
        className: "core-scroll",
        ref: scrollRef,
        tabIndex: 0,
        role: "listbox",
        "aria-label": "Versions, newest first. Arrow keys or j/k to move.",
        "aria-activedescendant": selectedVersionId
          ? `layer-${selectedVersionId}`
          : undefined,
        onScroll: (/** @type {any} */ e) =>
          setScrollTop(e.currentTarget.scrollTop),
        onKeyDown,
      },
      shown.length === 0
        ? h(
            "p",
            { className: "core-empty" },
            versions.length === 0
              ? "No versions loaded."
              : "No layers match these filters.",
          )
        : h(
            "div",
            {
              className: `core-track${settling ? " is-settling" : ""}`,
              style: { height: `${win.totalHeight}px` },
            },
            h(
              "div",
              {
                className: "core-window",
                style: { transform: `translateY(${win.offsetTop}px)` },
              },
              rows.map((v, i) => {
                const index = win.startIndex + i;
                const newer = index > 0 ? shown[index - 1] : null;
                const monthLabel = formatMonth(v.authored_at);
                const showMonth =
                  !newer || formatMonth(newer.authored_at) !== monthLabel;
                const size = v.end_line - v.start_line + 1;
                const width = widthOf(size);
                const cls = v.change_class ?? "unknown";
                const rank = suspectRanks.get(v.commit_oid);
                const edge = edgesByTo.get(v.id);
                const selected = v.id === selectedVersionId;
                const tag =
                  edge &&
                  (edge.type === "renamed" ||
                    edge.type === "moved" ||
                    edge.type === "split" ||
                    edge.type === "merged")
                    ? edge.type
                    : cls === "add"
                      ? "born"
                      : null;
                return h(
                  "div",
                  {
                    key: v.id,
                    id: `layer-${v.id}`,
                    role: "option",
                    "aria-selected": selected ? "true" : "false",
                    className: `timeline-row layer cls-${cls}${selected ? " is-selected" : ""}${rank ? " is-suspect" : ""}`,
                    style: {
                      height: `${LAYER_HEIGHT}px`,
                      "--i": String(Math.min(i, 30)),
                    },
                    title: `${classInfo(cls).label} · ${shortOid(v.commit_oid)} · ${formatDate(v.authored_at)} · ${v.author_name ?? ""}\n${subjectOf(v.message)}`,
                    onClick: () => onSelectVersion(v.id),
                  },
                  h(
                    "span",
                    {
                      className: `layer-month mono${showMonth ? "" : " is-repeat"}`,
                    },
                    monthLabel,
                  ),
                  h(
                    "span",
                    {
                      className: "layer-rank mono",
                      title: rank ? `Suspect #${rank}` : undefined,
                    },
                    rank
                      ? rank <= 5
                        ? h(
                            "span",
                            { className: "layer-suspect" },
                            String(rank),
                          )
                        : h("span", { className: "layer-suspect-tick" })
                      : null,
                  ),
                  h(
                    "span",
                    { className: "layer-core" },
                    h("span", {
                      className: "layer-bar",
                      style: { width: `${width}%` },
                    }),
                  ),
                  h(
                    "span",
                    { className: "layer-text" },
                    tag
                      ? h("span", { className: `layer-tag tag-${tag}` }, tag)
                      : null,
                    h(
                      "span",
                      { className: "layer-subject" },
                      subjectOf(v.message) || shortOid(v.commit_oid),
                    ),
                    h(
                      "span",
                      { className: "layer-author" },
                      v.author_name ?? "",
                    ),
                  ),
                );
              }),
            ),
          ),
      hasOlder
        ? h(
            "button",
            {
              type: "button",
              className: "core-older",
              disabled: loadingOlder,
              onClick: onLoadOlder,
            },
            loadingOlder
              ? "Drilling…"
              : `Drill deeper · ${Math.max(0, total - versions.length)} older layers`,
          )
        : versions.length > 0
          ? h(
              "div",
              { className: "core-bedrock mono" },
              `bedrock · born ${formatDate(versions[0].authored_at)} in ${shortOid(versions[0].commit_oid)}`,
            )
          : null,
    ),
  );
}
