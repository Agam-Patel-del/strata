// @ts-check

import React, { useMemo, useState } from "react";
import { CHANGE_CLASSES, classInfo } from "../classes.js";
import {
  formatAge,
  formatCount,
  formatInt,
  formatYearMonth,
  leafName,
  splitPath,
  subjectOf,
} from "../format.js";
import { CountUp } from "./CountUp.js";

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

/**
 * Monthly symbol changes as stacked columns: the repository's sediment record.
 * @param {{ months: OverviewData["months"] }} props
 */
function SedimentChart({ months }) {
  const [hover, setHover] = useState(/** @type {number|null} */ (null));
  const W = 1000;
  const H = 180;
  const totals = months.map((m) =>
    Object.values(m.changes).reduce((a, b) => a + b, 0),
  );
  const max = Math.max(1, ...totals);
  const colW = months.length > 0 ? W / months.length : W;
  // Square root keeps quiet months visible next to a mass refactor.
  const scale = (/** @type {number} */ n) =>
    (Math.sqrt(n) / Math.sqrt(max)) * (H - 6);
  const years = months
    .map((m, i) => ({
      i,
      year: m.month.slice(0, 4),
      first: i === 0 || months[i - 1].month.slice(0, 4) !== m.month.slice(0, 4),
    }))
    .filter((y) => y.first);
  const yearStep = Math.max(1, Math.ceil(years.length / 12));
  const hovered = hover === null ? null : months[hover];

  return h(
    "figure",
    { className: "sediment" },
    h(
      "div",
      { className: "sediment-frame", onMouseLeave: () => setHover(null) },
      h(
        "svg",
        {
          viewBox: `0 0 ${W} ${H}`,
          preserveAspectRatio: "none",
          className: "sediment-svg",
          role: "img",
          "aria-label": `Symbol changes per month over ${months.length} months`,
        },
        months.map((m, i) => {
          let y = H;
          const total = totals[i];
          const colH = scale(total);
          return h(
            "g",
            { key: m.month, className: hover === i ? "is-hover" : undefined },
            STACK.map((cls) => {
              const n = m.changes[cls] ?? 0;
              if (n === 0 || total === 0) return null;
              const segH = (n / total) * colH;
              y -= segH;
              return h("rect", {
                key: cls,
                x: i * colW,
                y,
                width: Math.max(colW - (colW > 4 ? 0.6 : 0), 0.5),
                height: segH,
                className: `sed cls-${cls}`,
                // Columns settle left to right, oldest month first.
                style: {
                  animationDelay: `${Math.round((i / Math.max(1, months.length)) * 700)}ms`,
                },
              });
            }),
            h("rect", {
              x: i * colW,
              y: 0,
              width: colW,
              height: H,
              fill: "transparent",
              onMouseEnter: () => setHover(i),
            }),
          );
        }),
      ),
      hovered
        ? h(
            "div",
            {
              className: "sediment-tip",
              style: {
                left: `${Math.min(86, Math.max(2, ((hover ?? 0) / Math.max(1, months.length)) * 100))}%`,
              },
            },
            h("strong", null, formatYearMonth(hovered.month)),
            h(
              "span",
              { className: "mono" },
              `${hovered.commits} commits · ${totals[hover ?? 0]} symbol changes`,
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
                  `${classInfo(c === "unclassified" ? null : c).label} ${hovered.changes[c]}`,
                ),
              ),
            ),
          )
        : null,
    ),
    h(
      "div",
      { className: "sediment-axis mono", "aria-hidden": "true" },
      years
        .filter((_, k) => k % yearStep === 0)
        .map((y) =>
          h(
            "span",
            {
              key: y.year,
              style: { left: `${(y.i / Math.max(1, months.length)) * 100}%` },
            },
            y.year,
          ),
        ),
    ),
    h(
      "figcaption",
      { className: "sediment-legend" },
      CHANGE_CLASSES.filter((c) => c.id !== "delete").map((c) =>
        h(
          "span",
          { key: c.id, className: `legend-item cls-${c.id}`, title: c.meaning },
          h("span", { className: "chip-swatch", "aria-hidden": "true" }),
          c.label,
        ),
      ),
    ),
  );
}

/**
 * A repository at a glance: totals, the sediment record of changes, the most
 * reworked symbols and the latest changes. Clicking a symbol opens it.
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
    return {
      from: new Date(data.totals.firstAt * 1000).getUTCFullYear(),
      to: new Date(data.totals.lastAt * 1000).getUTCFullYear(),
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

  return h(
    "div",
    { className: "overview" },
    h(
      "header",
      { className: "ov-hero" },
      h("span", { className: "eyebrow" }, "repository"),
      h("h1", { className: "ov-name" }, repoName),
      repoPath ? h("p", { className: "ov-path mono" }, repoPath) : null,
      error ? h("p", { className: "ov-error" }, error) : null,
      data
        ? h(
            "dl",
            { className: "ov-stats" },
            [
              ["commits", data.totals.commits],
              ["authors", data.totals.authors],
              ["live symbols", data.totals.liveSymbols],
              ["files", data.totals.files],
              ["history", span ? `${span.from}–${span.to}` : "–"],
            ].map(([label, value], i) =>
              h(
                "div",
                {
                  key: label,
                  className: "ov-stat",
                  style: { "--i": String(i) },
                },
                h("dt", null, label),
                h(
                  "dd",
                  null,
                  typeof value === "number"
                    ? h(CountUp, { value, format: formatInt })
                    : value,
                ),
              ),
            ),
          )
        : !error
          ? h(
              "div",
              { className: "ov-stats is-loading", "aria-busy": "true" },
              "Reading the record…",
            )
          : null,
      span && data
        ? h(
            "p",
            { className: "ov-lede" },
            `${span.years} of history. Last commit ${formatAge(data.totals.lastAt)}. Pick a symbol from the files on the left, press `,
            h("kbd", null, "Ctrl"),
            " ",
            h("kbd", null, "K"),
            " to search, or start with what changed most.",
          )
        : null,
    ),
    data && data.months.length > 0
      ? h(SedimentChart, { months: data.months })
      : null,
    data
      ? h(
          "div",
          { className: "ov-columns" },
          h(
            "section",
            { className: "ov-block" },
            h("h2", null, "Most reworked"),
            h(
              "p",
              { className: "ov-sub" },
              "Live symbols with the most versions",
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
                      h("span", {
                        className: "hot-bar",
                        style: {
                          width: `${(s.versions / maxHot) * 100}%`,
                          "--i": String(i),
                        },
                      }),
                      h(
                        "span",
                        { className: "hot-n mono" },
                        `${s.versions} v · ${s.authors} ppl`,
                      ),
                    ),
                  ),
                );
              }),
            ),
          ),
          h(
            "section",
            { className: "ov-block" },
            h("h2", null, "Latest changes"),
            h("p", { className: "ov-sub" }, "Newest changes to live symbols"),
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
                      h("span", { className: "chip-swatch" }),
                    ),
                    h(
                      "span",
                      { className: "recent-body" },
                      h(
                        "span",
                        { className: "recent-name" },
                        leafName(c.qualifiedName),
                      ),
                      h(
                        "span",
                        { className: "recent-msg" },
                        subjectOf(c.message),
                      ),
                    ),
                    h(
                      "span",
                      { className: "recent-age mono" },
                      formatAge(c.authoredAt),
                    ),
                  ),
                );
              }),
            ),
            h("h2", { className: "ov-authors-title" }, "Most commits"),
            h(
              "ul",
              { className: "authors" },
              data.topAuthors.map((a, i) =>
                h(
                  "li",
                  { key: a.name },
                  h("span", { className: "author-name" }, a.name),
                  h("span", {
                    className: "author-bar",
                    style: {
                      width: `${(a.commits / maxAuthor) * 100}%`,
                      "--i": String(i),
                    },
                  }),
                  h(
                    "span",
                    { className: "author-n mono" },
                    formatCount(a.commits),
                  ),
                ),
              ),
            ),
          ),
        )
      : null,
  );
}
