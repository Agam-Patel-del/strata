// @ts-check

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createLens, passesFilters, useLens } from "../lens.js";
import { CHANGE_CLASSES, classInfo } from "../classes.js";
import {
  formatDate,
  formatDayMonth,
  formatYear,
  shortOid,
  subjectOf,
} from "../format.js";
import { Icon } from "./Icon.js";
import { computeVisibleWindow } from "../virtualize.js";

const h = React.createElement;

/** Height of one layer row in pixels (fixed, for virtualization). */
export const LAYER_HEIGHT = 60;
/** Viewport height assumed before the panel is measured (and when rendered on a server). */
const DEFAULT_VIEWPORT = 560;

/**
 * @typedef {{ id: number, commit_oid: string, commit_seq: number, path: string, qualified_name: string, start_line: number, end_line: number, change_class: string|null, author_name?: string|null, authored_at?: number, message?: string|null }} Version
 */

/**
 * The symbol's history as a timeline: one row per version, newest on top, on a
 * rail whose nodes are colored by change class. Each row says what changed, in
 * which commit, by whom, and how the symbol's size moved. Only the rows in view
 * are rendered, so 10,000-version histories stay responsive.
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
 *   lens?: import("../lens.js").Lens,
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
  lens: sharedLens,
}) {
  // Filters and the pointer are shared with the Life chart.
  const ownLens = useMemo(createLens, []);
  const lens = sharedLens ?? ownLens;
  const hiddenClasses = useLens(lens, (st) => st.hidden);
  const author = useLens(lens, (st) => st.author);
  const linkedId = useLens(lens, (st) =>
    st.hoverFrom === "chart" ? st.hoverId : null,
  );
  const setAuthor = (/** @type {string} */ a) => lens.set({ author: a });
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
      newestFirst.filter((v) =>
        passesFilters({ hidden: hiddenClasses, author }, v),
      ),
    [newestFirst, hiddenClasses, author],
  );
  // Position of each version in chronological order, for its size change.
  const indexOf = useMemo(
    () => new Map(versions.map((v, i) => [v.id, i])),
    [versions],
  );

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

  const toggleClass = (/** @type {string} */ id) => {
    const next = new Set(lens.get().hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    lens.set({ hidden: next });
  };

  const total = totalVersions ?? versions.length;

  const sizeDelta = (/** @type {Version} */ v) => {
    const i = indexOf.get(v.id) ?? 0;
    const prev = i > 0 ? versions[i - 1] : null;
    if (!prev) return null;
    return v.end_line - v.start_line - (prev.end_line - prev.start_line);
  };

  return h(
    "section",
    { className: "core", "aria-label": `Symbol Timeline (${total})` },
    h(
      "header",
      { className: "core-head" },
      h(
        "div",
        { className: "core-title" },
        h("h2", null, "Timeline"),
        h(
          "span",
          { className: "core-count mono" },
          `${total} ${total === 1 ? "version" : "versions"}`,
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
                "span",
                {
                  className: "replay-speed",
                  role: "group",
                  "aria-label": "Replay speed",
                },
                [0.5, 1, 2, 4].map((sp) =>
                  h(
                    "button",
                    {
                      key: sp,
                      type: "button",
                      "aria-pressed": replaySpeed === sp ? "true" : "false",
                      onClick: () => onReplaySpeed?.(sp),
                    },
                    sp === 0.5 ? "½×" : `${sp}×`,
                  ),
                ),
              ),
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
                h(Icon, {
                  name: replaying ? "pause" : "play",
                  size: 13,
                  fill: !replaying,
                  strokeWidth: replaying ? 2 : 1.5,
                }),
                replaying ? "Pause" : "Replay",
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
              "span",
              { className: "select select-s core-author" },
              h(Icon, { name: "user", size: 13 }),
              h(
                "select",
                {
                  "aria-label": "Filter by author",
                  value: author,
                  onChange: (/** @type {any} */ e) => setAuthor(e.target.value),
                },
                h("option", { value: "" }, `All authors (${authors.length})`),
                authors.map(([name, n]) =>
                  h("option", { key: name, value: name }, `${name} · ${n}`),
                ),
              ),
              h(Icon, {
                name: "chevronDown",
                size: 12,
                className: "select-caret",
              }),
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
              : "No versions match these filters.",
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
                const year = formatYear(v.authored_at);
                const showYear =
                  !newer || formatYear(newer.authored_at) !== year;
                const size = v.end_line - v.start_line + 1;
                const delta = sizeDelta(v);
                const cls = v.change_class ?? "unknown";
                const info = classInfo(cls);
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
                    : null;
                const isFirst = index === 0;
                const isLast = index === shown.length - 1 && !hasOlder;
                return h(
                  "div",
                  {
                    key: v.id,
                    id: `layer-${v.id}`,
                    role: "option",
                    "aria-selected": selected ? "true" : "false",
                    className: `timeline-row layer cls-${cls}${selected ? " is-selected" : ""}${rank ? " is-suspect" : ""}${isFirst ? " is-first" : ""}${isLast ? " is-last" : ""}${linkedId === v.id ? " is-linked" : ""}`,
                    style: {
                      height: `${LAYER_HEIGHT}px`,
                      "--i": String(Math.min(i, 30)),
                    },
                    title: `${info.label} · ${shortOid(v.commit_oid)} · ${formatDate(v.authored_at)} · ${v.author_name ?? ""}\n${subjectOf(v.message)}`,
                    onClick: () => onSelectVersion(v.id),
                    onMouseEnter: () =>
                      lens.set({ hoverId: v.id, hoverFrom: "timeline" }),
                    onMouseLeave: () => {
                      if (lens.get().hoverFrom === "timeline")
                        lens.set({ hoverId: null, hoverFrom: null });
                    },
                  },
                  h(
                    "span",
                    { className: "layer-date" },
                    h(
                      "span",
                      { className: "layer-day" },
                      formatDayMonth(v.authored_at),
                    ),
                    h(
                      "span",
                      {
                        className: `layer-year mono${showYear ? "" : " is-repeat"}`,
                      },
                      year,
                    ),
                  ),
                  h(
                    "span",
                    { className: "layer-rail", "aria-hidden": "true" },
                    h("span", { className: "layer-node" }),
                  ),
                  h(
                    "span",
                    { className: "layer-body" },
                    h(
                      "span",
                      { className: "layer-line1" },
                      tag
                        ? h("span", { className: `layer-tag tag-${tag}` }, tag)
                        : null,
                      h(
                        "span",
                        { className: "layer-subject" },
                        subjectOf(v.message) || shortOid(v.commit_oid),
                      ),
                    ),
                    h(
                      "span",
                      { className: "layer-line2" },
                      h("span", { className: "layer-cls" }, info.label),
                      h(
                        "span",
                        { className: "layer-oid mono" },
                        shortOid(v.commit_oid).slice(0, 7),
                      ),
                      v.author_name && authors.length > 1
                        ? h(
                            "span",
                            { className: "layer-author" },
                            v.author_name,
                          )
                        : null,
                      h(
                        "span",
                        {
                          className: "layer-size mono",
                          title: `${size} lines`,
                        },
                        `${size}L`,
                        delta
                          ? h(
                              "span",
                              { className: delta > 0 ? "is-up" : "is-down" },
                              delta > 0 ? ` +${delta}` : ` −${-delta}`,
                            )
                          : null,
                      ),
                    ),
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
                            {
                              className:
                                rank === 1
                                  ? "layer-suspect"
                                  : "layer-suspect is-soft",
                            },
                            String(rank),
                          )
                        : h("span", { className: "layer-suspect-tick" })
                      : null,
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
            h(Icon, { name: "chevronDown", size: 14 }),
            loadingOlder
              ? "Loading older versions…"
              : `Load ${Math.max(0, total - versions.length)} older versions`,
          )
        : versions.length > 0
          ? h(
              "div",
              { className: "core-bedrock" },
              h(Icon, { name: "sprout", size: 14 }),
              h(
                "span",
                null,
                `Born ${formatDate(versions[0].authored_at)} in `,
                h(
                  "span",
                  { className: "mono" },
                  shortOid(versions[0].commit_oid),
                ),
              ),
            )
          : null,
    ),
  );
}
