// @ts-check

import React from "react";
import { formatAge, formatDate, leafName } from "../format.js";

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

  /** @type {Array<[SymbolView, string, string|null]>} */
  const tabs = [
    ["history", "History", String(totalVersions)],
    ["source", "Source", null],
    ["cochange", "Co-change", partnerCount > 0 ? String(partnerCount) : null],
    ["imports", "Imports", null],
  ];

  return h(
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
        "← overview",
      ),
      h("span", { className: "crumb-sep" }, "/"),
      h(
        "span",
        { className: "mono crumb-path" },
        `${symbol.path}:${symbol.startLine}–${symbol.endLine}`,
      ),
    ),
    h(
      "div",
      { className: "sym-title" },
      h("span", { className: `sym-kind kind-${symbol.kind}` }, symbol.kind),
      h(
        "h1",
        { className: "sym-name", title: symbol.qualifiedName },
        parent ? h("span", { className: "sym-parent" }, parent) : null,
        leaf,
      ),
    ),
    h(
      "dl",
      { className: "sym-vitals" },
      h(
        "div",
        null,
        h("dt", null, "born"),
        h("dd", null, first ? formatDate(first.authored_at) : "–"),
      ),
      h(
        "div",
        null,
        h("dt", null, "last change"),
        h("dd", null, last ? formatAge(last.authored_at) : "–"),
      ),
      h(
        "div",
        null,
        h("dt", null, "versions"),
        h("dd", null, String(totalVersions)),
      ),
      h(
        "div",
        null,
        h("dt", null, "behavior changes"),
        h("dd", null, String(behavior)),
      ),
      h("div", null, h("dt", null, "authors"), h("dd", null, String(authors))),
      h(
        "div",
        null,
        h("dt", null, "suspects"),
        h(
          "dd",
          { className: suspectCount > 0 ? "is-hot" : undefined },
          String(suspectCount),
        ),
      ),
    ),
    h(
      "nav",
      { className: "sym-tabs", role: "tablist", "aria-label": "Views" },
      tabs.map(([id, label, n]) =>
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
          label,
          n ? h("span", { className: "sym-tab-n mono" }, n) : null,
        ),
      ),
    ),
  );
}
