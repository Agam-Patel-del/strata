// @ts-check

import React, { useMemo, useState } from "react";
import { CHANGE_CLASSES, classInfo } from "../classes.js";
import {
  formatAge,
  formatCount,
  formatInt,
  formatYearMonth,
  leafName,
  modKeyLabel,
  splitPath,
  subjectOf,
} from "../format.js";
import { CountUp } from "./CountUp.js";
import { KIND_GLYPH } from "./FileRail.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/**
 * @typedef {{ totals: { commits: number, firstAt: number|null, lastAt: number|null, authors: number, liveSymbols: number, files: number }, months: Array<{ month: string, commits: number, changes: Record<string, number> }>, hotSymbols: Array<{ symbolId: number, kind: string, versions: number, path: string, qualifiedName: string, startLine: number, endLine: number, authors: number }>, recentChanges: Array<{ symbolId: number, qualifiedName: string, kind: string, path: string, startLine: number, changeClass: string|null, commitOid: string, authoredAt: number, authorName: string|null, message: string|null }>, topAuthors: Array<{ name: string, commits: number }> }} OverviewData
 */

/** Order of classes from the bottom of a column up. */
const STACK = [
  "add",
  "behavior",
  "signature",
  "refactor",
  "rename",
  "move",
  "format",
  "delete",
  "unclassified",
];

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * Monthly symbol changes as stacked columns: the repository's activity, by kind.
 * @param {{ months: OverviewData["months"] }} props
 */
function SedimentChart({ months }) {
  const [hover, setHover] = useState(/** @type {number|null} */ (null));
  const totals = months.map((m) =>
    Object.values(m.changes).reduce((a, b) => a + b, 0),
  );
  const max = Math.max(1, ...totals);
  // Square root keeps quiet months visible next to a mass refactor.
  const scale = (/** @type {number} */ n) =>
    n === 0 ? 0 : Math.max(2, (Math.sqrt(n) / Math.sqrt(max)) * 100);
  const dense = months.length > 18;
  const labelEvery = dense ? Math.max(1, Math.ceil(months.length / 14)) : 1;
  const hovered = hover === null ? null : months[hover];
  const present = new Set(
    months.flatMap((m) => Object.keys(m.changes).filter((k) => m.changes[k])),
  );

  return h(
    "figure",
    { className: "sediment" },
    h(
      "div",
      {
        className: `sediment-plot${dense ? " is-dense" : ""}`,
        role: "img",
        "aria-label": `Symbol changes per month over ${months.length} months`,
        onMouseLeave: () => setHover(null),
      },
      h(
        "div",
        { className: "sediment-grid", "aria-hidden": "true" },
        h("span", null),
        h("span", null),
        h("span", null),
      ),
      months.map((m, i) => {
        const total = totals[i];
        return h(
          "div",
          {
            key: m.month,
            className: `sed-col${hover === i ? " is-hover" : ""}`,
            onMouseEnter: () => setHover(i),
          },
          h(
            "div",
            {
              className: "sed-bar",
              style: {
                height: `${scale(total)}%`,
                // Columns settle left to right, oldest month first.
                animationDelay: `${Math.round((i / Math.max(1, months.length)) * 600)}ms`,
              },
            },
            STACK.map((cls) => {
              const n = m.changes[cls] ?? 0;
              if (n === 0 || total === 0) return null;
              return h("span", {
                key: cls,
                className: `sed cls-${cls}`,
                style: { flexGrow: n },
              });
            }),
          ),
        );
      }),
      hovered
        ? h(
            "div",
            {
              className: "sediment-tip",
              style: {
                left: `${((hover ?? 0) + 0.5) * (100 / Math.max(1, months.length))}%`,
                bottom: `${scale(totals[hover ?? 0])}%`,
              },
            },
            h("strong", null, formatYearMonth(hovered.month)),
            h(
              "span",
              { className: "sediment-tip-sub" },
              `${formatInt(totals[hover ?? 0])} symbol changes · ${formatInt(hovered.commits)} commits`,
            ),
            h(
              "span",
              { className: "sediment-tip-classes" },
              STACK.filter((c) => hovered.changes[c]).map((c) =>
                h(
                  "span",
                  { key: c, className: `tip-cls cls-${c}` },
                  h("span", {
                    className: "chip-swatch",
                    "aria-hidden": "true",
                  }),
                  h(
                    "span",
                    null,
                    classInfo(c === "unclassified" ? null : c).label,
                  ),
                  h("span", { className: "mono" }, String(hovered.changes[c])),
                ),
              ),
            ),
          )
        : null,
    ),
    h(
      "div",
      { className: "sediment-axis mono", "aria-hidden": "true" },
      months.map((m, i) => {
        const [y, mo] = m.month.split("-");
        const monthIdx = Number(mo) - 1;
        const show = i % labelEvery === 0;
        const yearMark = i === 0 || monthIdx === 0;
        return h(
          "span",
          { key: m.month, className: hover === i ? "is-hover" : undefined },
          show ? (dense && !yearMark ? "" : (MONTH_SHORT[monthIdx] ?? mo)) : "",
          show && yearMark ? h("em", null, y) : null,
        );
      }),
    ),
    h(
      "figcaption",
      { className: "sediment-legend" },
      CHANGE_CLASSES.filter((c) => c.id !== "delete" && present.has(c.id)).map(
        (c) =>
          h(
            "span",
            {
              key: c.id,
              className: `legend-item cls-${c.id}`,
              title: c.meaning,
            },
            h("span", { className: "chip-swatch", "aria-hidden": "true" }),
            c.label,
          ),
      ),
    ),
  );
}

/**
 * A repository at a glance: totals, monthly activity, the most reworked
 * symbols and the latest changes. Clicking a symbol opens it.
 * @param {{ repoName: string, repoPath?: string|null, data: OverviewData|null, error?: string|null, onOpenSymbol: (path: string, line: number) => void }} props
 */
export function Overview({
  repoName,
  repoPath = null,
  data,
  error = null,
  onOpenSymbol,
}) {
  const span = useMemo(() => {
    if (!data?.totals.firstAt || !data.totals.lastAt) return null;
    const years = (data.totals.lastAt - data.totals.firstAt) / (365.25 * 86400);
    const month = (/** @type {number} */ ts) => {
      const d = new Date(ts * 1000);
      return `${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
    };
    return {
      from: month(data.totals.firstAt),
      to: month(data.totals.lastAt),
      years:
        years >= 1
          ? `${years.toFixed(1)} years`
          : `${Math.max(1, Math.round(years * 12))} months`,
    };
  }, [data]);
  const maxHot = Math.max(
    1,
    ...(data?.hotSymbols ?? []).map((s) => s.versions),
  );
  const maxAuthor = Math.max(
    1,
    ...(data?.topAuthors ?? []).map((a) => a.commits),
  );

  /** @type {Array<[string, string, number|string, string|null]>} */
  const stats = data
    ? [
        ["Commits", "commit", data.totals.commits, "indexed"],
        [
          "Live symbols",
          "layers",
          data.totals.liveSymbols,
          `in ${formatInt(data.totals.files)} files`,
        ],
        ["Files", "file", data.totals.files, "with symbols"],
        ["Authors", "users", data.totals.authors, "committed"],
        [
          "History",
          "calendar",
          span?.years ?? "–",
          span ? `${span.from} → ${span.to}` : null,
        ],
      ]
    : [];

  return h(
    "div",
    { className: "overview" },
    h(
      "header",
      { className: "ov-hero" },
      h(
        "span",
        { className: "eyebrow" },
        h(Icon, { name: "repo", size: 13 }),
        "Repository",
      ),
      h("h1", { className: "ov-name" }, repoName),
      repoPath
        ? h(
            "p",
            { className: "ov-path mono" },
            h(Icon, { name: "folder", size: 13 }),
            repoPath,
          )
        : null,
      error
        ? h(
            "p",
            { className: "ov-error", role: "alert" },
            h(Icon, { name: "alert", size: 14 }),
            error,
          )
        : null,
      span && data
        ? h(
            "p",
            { className: "ov-lede" },
            `${span.years} of history, last commit ${formatAge(data.totals.lastAt)}. Open a file on the left, press `,
            h("kbd", null, modKeyLabel()),
            h("kbd", null, "K"),
            " to search, or start with what changed most.",
          )
        : null,
    ),
    data
      ? h(
          "dl",
          { className: "ov-stats" },
          stats.map(([label, icon, value, sub], i) =>
            h(
              "div",
              {
                key: label,
                className: "ov-stat",
                style: { "--i": String(i) },
              },
              h("dt", null, h(Icon, { name: icon, size: 14 }), label),
              h(
                "dd",
                null,
                typeof value === "number"
                  ? h(CountUp, { value, format: formatInt })
                  : value,
              ),
              sub ? h("dd", { className: "ov-stat-sub" }, sub) : null,
            ),
          ),
        )
      : !error
        ? h(
            "div",
            { className: "ov-stats is-loading", "aria-busy": "true" },
            [0, 1, 2, 3, 4].map((i) =>
              h(
                "div",
                { key: i, className: "ov-stat" },
                h("span", { className: "skeleton skeleton-s" }),
                h("span", { className: "skeleton skeleton-l" }),
              ),
            ),
            h("span", { className: "visually-hidden" }, "Reading the record…"),
          )
        : null,
    data && data.months.length > 0
      ? h(
          "section",
          { className: "ov-panel ov-activity" },
          h(
            "header",
            { className: "ov-panel-head" },
            h("h2", null, "Activity"),
            h(
              "p",
              { className: "ov-sub" },
              "Symbol changes per month, by kind of change",
            ),
          ),
          h(SedimentChart, { months: data.months }),
        )
      : null,
    data
      ? h(
          "div",
          { className: "ov-columns" },
          h(
            "section",
            { className: "ov-panel" },
            h(
              "header",
              { className: "ov-panel-head" },
              h("h2", null, "Most reworked"),
              h(
                "p",
                { className: "ov-sub" },
                "Live symbols with the most versions",
              ),
            ),
            h(
              "ol",
              { className: "hot" },
              data.hotSymbols.map((s, i) => {
                const { dir, base } = splitPath(s.path);
                return h(
                  "li",
                  { key: s.symbolId },
                  h(
                    "button",
                    {
                      type: "button",
                      className: "hot-item",
                      onClick: () => onOpenSymbol(s.path, s.startLine),
                      title: s.qualifiedName,
                    },
                    h(
                      "span",
                      { className: "hot-rank mono" },
                      String(i + 1).padStart(2, "0"),
                    ),
                    h(
                      "span",
                      {
                        className: `kind-glyph kind-${s.kind}`,
                        "aria-hidden": "true",
                      },
                      KIND_GLYPH[s.kind] ?? "·",
                    ),
                    h(
                      "span",
                      { className: "hot-body" },
                      h(
                        "span",
                        { className: "hot-name" },
                        leafName(s.qualifiedName),
                      ),
                      h(
                        "span",
                        { className: "hot-path mono" },
                        h("span", { className: "dim" }, dir),
                        base,
                      ),
                    ),
                    h(
                      "span",
                      { className: "hot-meter" },
                      h(
                        "span",
                        { className: "hot-n" },
                        h("strong", { className: "mono" }, String(s.versions)),
                        ` versions · ${s.authors} ${s.authors === 1 ? "author" : "authors"}`,
                      ),
                      h(
                        "span",
                        { className: "hot-track" },
                        h("span", {
                          className: "hot-bar",
                          style: {
                            width: `${(s.versions / maxHot) * 100}%`,
                            "--i": String(i),
                          },
                        }),
                      ),
                    ),
                    h(Icon, {
                      name: "chevronRight",
                      size: 14,
                      className: "row-go",
                    }),
                  ),
                );
              }),
            ),
          ),
          h(
            "div",
            { className: "ov-stack" },
            h(
              "section",
              { className: "ov-panel" },
              h(
                "header",
                { className: "ov-panel-head" },
                h("h2", null, "Latest changes"),
                h(
                  "p",
                  { className: "ov-sub" },
                  "Newest changes to live symbols",
                ),
              ),
              h(
                "ul",
                { className: "recent" },
                data.recentChanges.map((c, i) => {
                  const info = classInfo(c.changeClass);
                  return h(
                    "li",
                    { key: `${c.symbolId}-${c.commitOid}-${i}` },
                    h(
                      "button",
                      {
                        type: "button",
                        className: "recent-item",
                        onClick: () => onOpenSymbol(c.path, c.startLine),
                      },
                      h(
                        "span",
                        {
                          className: `recent-cls cls-${info.id}`,
                          title: info.meaning,
                        },
                        h("span", { className: "recent-dot" }),
                      ),
                      h(
                        "span",
                        { className: "recent-body" },
                        h(
                          "span",
                          { className: "recent-top" },
                          h(
                            "span",
                            { className: "recent-name" },
                            leafName(c.qualifiedName),
                          ),
                          h(
                            "span",
                            { className: `recent-label cls-${info.id}` },
                            info.label,
                          ),
                        ),
                        h(
                          "span",
                          { className: "recent-msg" },
                          subjectOf(c.message),
                        ),
                      ),
                      h(
                        "span",
                        { className: "recent-age" },
                        formatAge(c.authoredAt),
                      ),
                    ),
                  );
                }),
              ),
            ),
            h(
              "section",
              { className: "ov-panel" },
              h(
                "header",
                { className: "ov-panel-head" },
                h("h2", { className: "ov-authors-title" }, "Most commits"),
                h("p", { className: "ov-sub" }, "Authors by commit count"),
              ),
              h(
                "ul",
                { className: "authors" },
                data.topAuthors.map((a, i) =>
                  h(
                    "li",
                    { key: a.name },
                    h(
                      "span",
                      { className: "author-avatar", "aria-hidden": "true" },
                      a.name.slice(0, 1).toUpperCase(),
                    ),
                    h("span", { className: "author-name" }, a.name),
                    h(
                      "span",
                      { className: "author-track" },
                      h("span", {
                        className: "author-bar",
                        style: {
                          width: `${(a.commits / maxAuthor) * 100}%`,
                          "--i": String(i),
                        },
                      }),
                    ),
                    h(
                      "span",
                      { className: "author-n mono" },
                      formatCount(a.commits),
                    ),
                  ),
                ),
              ),
            ),
          ),
        )
      : null,
  );
}
