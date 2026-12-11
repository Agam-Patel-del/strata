// @ts-check

import React, { useEffect, useMemo, useRef, useState } from "react";
import cytoscape from "cytoscape";
import {
  buildDependencyGraphElements,
  DEFAULT_GRAPH_NODE_CAP,
  MAX_GRAPH_NODE_CAP,
} from "../graph.js";

const h = React.createElement;

/**
 * Token-themed Cytoscape.js dependency explorer with commit time slider and table toggle.
 * @param {{
 *   commits: Array<{ oid: string, seq: number, authored_at?: number, message: string|null }>,
 *   selectedCommitIndex: number,
 *   onSelectCommitIndex: (index: number) => void,
 *   nodes: string[],
 *   edges: Array<{ from: string, to: string }>,
 *   resolvedTheme?: 'light'|'dark',
 * }} props
 */
export function DependencyExplorerPanel({
  commits,
  selectedCommitIndex,
  onSelectCommitIndex,
  nodes,
  edges,
  resolvedTheme = "light",
}) {
  const [nodeCap, setNodeCap] = useState(DEFAULT_GRAPH_NODE_CAP);
  const [asTable, setAsTable] = useState(false);
  const containerRef = useRef(/** @type {HTMLDivElement|null} */ (null));

  const graphData = useMemo(
    () => buildDependencyGraphElements(nodes, edges, nodeCap),
    [nodes, edges, nodeCap],
  );

  useEffect(() => {
    if (asTable || !containerRef.current || graphData.elements.length === 0) {
      return;
    }
    const cs = getComputedStyle(document.documentElement);
    const textCol = cs.getPropertyValue("--text").trim() || "#1D1B17";
    const moveCol = cs.getPropertyValue("--c-move").trim() || "#4B6A8A";
    const borderStrong =
      cs.getPropertyValue("--border-strong").trim() || "#B9B2A1";

    const cy = cytoscape({
      container: containerRef.current,
      elements: graphData.elements,
      style: [
        {
          selector: "node",
          style: {
            label: "data(label)",
            "background-color": moveCol,
            color: textCol,
            "font-size": "12px",
            "text-valign": "bottom",
            "text-margin-y": 4,
          },
        },
        {
          selector: "edge",
          style: {
            "target-arrow-shape": "triangle",
            "target-arrow-color": borderStrong,
            "curve-style": "bezier",
            "line-color": borderStrong,
            width: 1.5,
          },
        },
      ],
      layout: { name: "breadthfirst", animate: false },
    });

    return () => {
      cy.destroy();
    };
  }, [graphData, asTable, resolvedTheme]);

  const activeCommit = commits[selectedCommitIndex] ?? null;
  const commitDate =
    activeCommit && activeCommit.authored_at
      ? new Date(activeCommit.authored_at * 1000).toISOString().slice(0, 10)
      : "";

  return h(
    "section",
    { "data-testid": "dependency-explorer-panel" },
    h(
      "div",
      { className: "section-head" },
      h("h2", { className: "section-title" }, "Dependency Explorer"),
      h(
        "div",
        { style: { display: "flex", gap: "8px", alignItems: "center" } },
        h(
          "span",
          { className: "muted tabular" },
          `${graphData.renderedNodes}/${graphData.totalNodes} module(s), ${edges.length} edge(s)`,
        ),
        h(
          "button",
          {
            type: "button",
            className: "btn-secondary btn-compact",
            onClick: () => setAsTable((v) => !v),
          },
          asTable ? "View as graph" : "View as table",
        ),
      ),
    ),
    commits.length > 0
      ? h(
          "div",
          { className: "slider-row" },
          h(
            "label",
            { className: "mono muted" },
            `#${activeCommit?.seq ?? 0} ${activeCommit ? activeCommit.oid.slice(0, 7) : ""} ${commitDate}`,
          ),
          h("input", {
            type: "range",
            min: 0,
            max: Math.max(0, commits.length - 1),
            value: selectedCommitIndex,
            "aria-label": "Dependency graph commit slider",
            onChange: (/** @type {any} */ e) =>
              onSelectCommitIndex(Number.parseInt(e.target.value, 10)),
          }),
        )
      : null,
    edges.length === 0
      ? h(
          "p",
          { className: "empty-prose" },
          "No import edges recorded for this commit.",
        )
      : asTable
        ? h(
            "table",
            { className: "data-table" },
            h(
              "thead",
              null,
              h("tr", null, h("th", null, "From"), h("th", null, "To")),
            ),
            h(
              "tbody",
              null,
              edges
                .slice(0, nodeCap)
                .map((e, idx) =>
                  h(
                    "tr",
                    { key: idx },
                    h("td", { className: "mono" }, e.from),
                    h("td", { className: "mono" }, e.to),
                  ),
                ),
            ),
          )
        : h(
            "div",
            null,
            h("div", { ref: containerRef, className: "graph-canvas" }),
            graphData.hasMore && nodeCap < MAX_GRAPH_NODE_CAP
              ? h(
                  "button",
                  {
                    type: "button",
                    className: "btn-secondary",
                    style: { marginTop: "8px" },
                    onClick: () =>
                      setNodeCap((prev) =>
                        Math.min(MAX_GRAPH_NODE_CAP, prev + 25),
                      ),
                  },
                  "Show more",
                )
              : null,
          ),
  );
}
