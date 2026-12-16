// @ts-check

import React from "react";
import { formatDate, shortOid, splitPath } from "../format.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/** Most files shown on each side before "and N more". */
const SIDE_CAP = 18;

/**
 * A file's place in the import graph at one commit: the files that import it
 * (left), the file (middle), the files it imports (right).
 * @param {{
 *   path: string|null,
 *   edges: Array<{ from: string, to: string, sinceSeq?: number }>,
 *   commit: { oid: string, authoredAt?: number }|null,
 *   loading?: boolean,
 *   partial?: boolean,
 *   onOpenFile?: (path: string) => void,
 * }} props
 */
export function DependencyExplorerPanel({
  path,
  edges,
  commit,
  loading = false,
  partial = false,
  onOpenFile,
}) {
  if (!path) {
    return h(
      "section",
      { className: "imports is-empty" },
      h("p", null, "Open a symbol to see its file's imports."),
    );
  }
  const importers = [
    ...new Set(
      edges.filter((e) => e.to === path && e.from !== path).map((e) => e.from),
    ),
  ].sort();
  const imports = [
    ...new Set(
      edges.filter((e) => e.from === path && e.to !== path).map((e) => e.to),
    ),
  ].sort();
  const left = importers.slice(0, SIDE_CAP);
  const right = imports.slice(0, SIDE_CAP);
  const rows = Math.max(left.length, right.length, 1);
  const ROW = 30;
  const height = rows * ROW + 20;
  const mid = height / 2;

  const fileButton = (
    /** @type {string} */ p,
    /** @type {'left'|'right'} */ side,
  ) => {
    const { dir, base } = splitPath(p);
    return h(
      "button",
      {
        key: p,
        type: "button",
        className: `imp-file imp-${side}`,
        title: p,
        onClick: () => onOpenFile?.(p),
      },
      h("span", { className: "imp-base" }, base),
      h("span", { className: "imp-dir mono" }, dir),
    );
  };

  const curves = (
    /** @type {string[]} */ list,
    /** @type {'left'|'right'} */ side,
  ) =>
    list.map((p, i) => {
      const y = 10 + i * ROW + ROW / 2 + (rows - list.length) * (ROW / 2);
      const d =
        side === "left"
          ? `M 0 ${y} C 60 ${y}, 60 ${mid}, 120 ${mid}`
          : `M 0 ${mid} C 60 ${mid}, 60 ${y}, 120 ${y}`;
      return h("path", {
        key: p,
        d,
        pathLength: 1,
        className: `imp-curve imp-curve-${side}`,
        style: { "--i": String(Math.min(i, 18)) },
      });
    });

  const { dir, base } = splitPath(path);

  return h(
    "section",
    {
      className: `imports${loading ? " is-loading" : ""}`,
      "aria-label": "Dependency Explorer",
    },
    h(
      "header",
      { className: "imports-head" },
      h(
        "span",
        { className: "pill imports-asof" },
        h(Icon, { name: "commit", size: 13 }),
        commit
          ? h(
              React.Fragment,
              null,
              "As of ",
              h(
                "span",
                { className: "mono" },
                shortOid(commit.oid).slice(0, 7),
              ),
              ` · ${formatDate(commit.authoredAt)}`,
            )
          : "At the indexed HEAD",
      ),
      h(
        "span",
        { className: "muted" },
        "Select a version in History to travel in time",
      ),
      partial
        ? h(
            "span",
            { className: "imports-partial" },
            "partial: the import pass has not reached this commit",
          )
        : null,
    ),
    h(
      "div",
      { className: "imports-labels" },
      h("h4", null, `Imported by · ${importers.length}`),
      h("span", null),
      h("h4", { className: "imp-label-right" }, `Imports · ${imports.length}`),
    ),
    h(
      "div",
      { className: "imports-flow", style: { minHeight: `${height}px` } },
      h(
        "div",
        {
          className: "imp-col imp-col-left",
          style: {
            paddingTop: `${10 + ((rows - Math.max(1, left.length)) * ROW) / 2}px`,
          },
        },
        left.length === 0
          ? h("p", { className: "imp-none" }, "No file imports it")
          : left.map((p) => fileButton(p, "left")),
        importers.length > SIDE_CAP
          ? h(
              "p",
              { className: "imp-more mono" },
              `and ${importers.length - SIDE_CAP} more`,
            )
          : null,
      ),
      h(
        "svg",
        {
          className: "imp-wires",
          viewBox: `0 0 120 ${height}`,
          preserveAspectRatio: "none",
          "aria-hidden": "true",
          style: { height: `${height}px` },
        },
        curves(left, "left"),
      ),
      h(
        "div",
        { className: "imp-center", style: { marginTop: `${mid - 28}px` } },
        h(
          "span",
          { className: "imp-center-base" },
          h(Icon, { name: "file", size: 14 }),
          base,
        ),
        h("span", { className: "imp-center-dir mono" }, dir || "./"),
      ),
      h(
        "svg",
        {
          className: "imp-wires",
          viewBox: `0 0 120 ${height}`,
          preserveAspectRatio: "none",
          "aria-hidden": "true",
          style: { height: `${height}px` },
        },
        curves(right, "right"),
      ),
      h(
        "div",
        {
          className: "imp-col imp-col-right",
          style: {
            paddingTop: `${10 + ((rows - Math.max(1, right.length)) * ROW) / 2}px`,
          },
        },
        right.length === 0
          ? h("p", { className: "imp-none" }, "Imports no project file")
          : right.map((p) => fileButton(p, "right")),
        imports.length > SIDE_CAP
          ? h(
              "p",
              { className: "imp-more mono" },
              `and ${imports.length - SIDE_CAP} more`,
            )
          : null,
      ),
    ),
  );
}
