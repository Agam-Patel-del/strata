// @ts-check

import React, { useEffect, useRef, useState } from "react";
import { formatAge, formatDate, leafName } from "../format.js";
import { KIND_GLYPH } from "./FileRail.js";
import { Icon } from "./Icon.js";
import { LifeChart } from "./LifeChart.js";

const h = React.createElement;

/** @typedef {'history'|'source'|'cochange'|'imports'} SymbolView */

/**
 * The open symbol: its name, where it lives, its vital statistics, and the
 * views onto it.
 * @param {{
 *   symbol: { symbolId: number, qualifiedName: string, kind: string, path: string, startLine: number, endLine: number },
 *   versions: Array<{ authored_at?: number, author_name?: string|null, change_class: string|null }>,
 *   totalVersions: number,
 *   suspectCount: number,
 *   partnerCount: number,
 *   view: SymbolView,
 *   onView: (view: SymbolView) => void,
 *   onBack: () => void,
 *   life: Omit<Parameters<typeof LifeChart>[0], "versions">,
 * }} props
 */
export function SymbolHeader({
  symbol,
  versions,
  totalVersions,
  suspectCount,
  partnerCount,
  view,
  onView,
  onBack,
  life,
}) {
  const leaf = leafName(symbol.qualifiedName);
  const parent =
    leaf !== symbol.qualifiedName
      ? symbol.qualifiedName.slice(0, symbol.qualifiedName.length - leaf.length)
      : "";
  const first = versions[0];
  const last = versions[versions.length - 1];
  const authors = new Set(versions.map((v) => v.author_name ?? "unknown")).size;
  const behavior = versions.filter((v) => v.change_class === "behavior").length;

  // Once the big name scrolls out of view, the pinned tab bar shows a compact one.
  const titleRef = useRef(/** @type {HTMLHeadingElement|null} */ (null));
  const [titleHidden, setTitleHidden] = useState(false);
  useEffect(() => {
    const el = titleRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return undefined;
    const io = new IntersectionObserver(
      ([entry]) => setTitleHidden(!entry.isIntersecting),
      { root: el.closest(".stage"), rootMargin: "-48px 0px 0px 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [symbol.symbolId]);

  /** @type {Array<[SymbolView, string, string, string|null]>} */
  const tabs = [
    ["history", "History", "history", String(totalVersions)],
    ["source", "Source", "code", null],
    [
      "cochange",
      "Co-change",
      "graph",
      partnerCount > 0 ? String(partnerCount) : null,
    ],
    ["imports", "Imports", "imports", null],
  ];

  /** @type {Array<[string, string, string|undefined]>} */
  const vitals = [
    ["Born", first ? formatDate(first.authored_at) : "–", undefined],
    ["Last change", last ? formatAge(last.authored_at) : "–", undefined],
    ["Versions", String(totalVersions), undefined],
    ["Behavior changes", String(behavior), undefined],
    ["Authors", String(authors), undefined],
    ["Suspects", String(suspectCount), suspectCount > 0 ? "is-hot" : undefined],
  ];

  return h(
    React.Fragment,
    null,
    h(
      "header",
      { className: "sym-head" },
      h(
        "div",
        { className: "sym-crumbs" },
        h(
          "button",
          {
            type: "button",
            className: "crumb-back",
            onClick: onBack,
            title: "Repository overview",
          },
          h(Icon, { name: "arrowLeft", size: 14 }),
          "Overview",
        ),
        h(Icon, { name: "chevronRight", size: 12, className: "crumb-sep" }),
        h(
          "span",
          { className: "mono crumb-path", title: symbol.path },
          symbol.path,
          h(
            "span",
            { className: "crumb-lines" },
            `:${symbol.startLine}–${symbol.endLine}`,
          ),
        ),
      ),
      h(
        "div",
        { className: "sym-title" },
        h(
          "span",
          { className: `sym-kind kind-${symbol.kind}` },
          h(
            "span",
            {
              className: `kind-glyph kind-${symbol.kind}`,
              "aria-hidden": "true",
            },
            KIND_GLYPH[symbol.kind] ?? "·",
          ),
          symbol.kind,
        ),
        h(
          "h1",
          { className: "sym-name", title: symbol.qualifiedName, ref: titleRef },
          parent ? h("span", { className: "sym-parent" }, parent) : null,
          leaf,
        ),
      ),
      h(
        "dl",
        { className: "sym-vitals" },
        vitals.map(([label, value, cls]) =>
          h(
            "div",
            { key: label, className: cls },
            h("dt", null, label),
            h("dd", null, value),
          ),
        ),
      ),
      h(LifeChart, { key: symbol.symbolId, versions, ...life }),
    ),
    h(
      "div",
      { className: `sym-bar${titleHidden ? " is-stuck" : ""}` },
      h(
        "span",
        {
          className: "sym-bar-name",
          "aria-hidden": titleHidden ? undefined : "true",
        },
        h(
          "span",
          { className: `kind-glyph kind-${symbol.kind}` },
          KIND_GLYPH[symbol.kind] ?? "·",
        ),
        leaf,
      ),
      h(
        "nav",
        { className: "sym-tabs", role: "tablist", "aria-label": "Views" },
        tabs.map(([id, label, icon, n]) =>
          h(
            "button",
            {
              key: id,
              type: "button",
              role: "tab",
              className: "sym-tab",
              "aria-selected": view === id ? "true" : "false",
              onClick: () => onView(id),
            },
            h(Icon, { name: icon, size: 15 }),
            label,
            n ? h("span", { className: "sym-tab-n mono" }, n) : null,
          ),
        ),
      ),
    ),
  );
}
