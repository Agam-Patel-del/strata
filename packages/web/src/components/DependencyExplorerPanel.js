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
 * Interactive Cytoscape.js dependency explorer with a commit time slider.
 * @param {{
 *   commits: Array<{ oid: string, seq: number, message: string|null }>,
 *   selectedCommitIndex: number,
 *   onSelectCommitIndex: (index: number) => void,
 *   nodes: string[],
 *   edges: Array<{ from: string, to: string }>,
 * }} props
 */
export function DependencyExplorerPanel({
  commits,
  selectedCommitIndex,
  onSelectCommitIndex,
  nodes,
  edges,
}) {
  const [nodeCap, setNodeCap] = useState(DEFAULT_GRAPH_NODE_CAP);
  const containerRef = useRef(/** @type {HTMLDivElement|null} */ (null));

  const graphData = useMemo(
    () => buildDependencyGraphElements(nodes, edges, nodeCap),
    [nodes, edges, nodeCap],
  );

  useEffect(() => {
    if (!containerRef.current || graphData.elements.length === 0) return;
    const cy = cytoscape({
      container: containerRef.current,
      elements: graphData.elements,
      style: [
        {
          selector: "node",
          style: {
            label: "data(label)",
            "background-color": "#a78bfa",
            color: "#e2e8f0",
            "font-size": "11px",
            "text-valign": "bottom",
            "text-margin-y": 4,
          },
        },
        {
          selector: "edge",
          style: {
            "target-arrow-shape": "triangle",
            "target-arrow-color": "#64748b",
            "curve-style": "bezier",
            "line-color": "#64748b",
            width: 1.5,
          },
        },
      ],
      layout: { name: "breadthfirst", animate: false },
    });

    return () => {
      cy.destroy();
    };
  }, [graphData]);

  const activeCommit = commits[selectedCommitIndex] ?? null;

  return h(
    "section",
    { className: "panel", "data-testid": "dependency-explorer-panel" },
    h(
      "div",
      { className: "panel-header" },
      h("h2", null, "Dependency Explorer"),
      h(
        "span",
        { className: "muted" },
        `${graphData.renderedNodes}/${graphData.totalNodes} module(s), ${edges.length} edge(s)`,
      ),
    ),
    commits.length > 0
      ? h(
          "div",
          { className: "slider-row" },
          h(
            "label",
            null,
            `Commit #${activeCommit?.seq ?? 0} (${activeCommit ? activeCommit.oid.slice(0, 8) : ""})`,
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
          { className: "muted" },
          "No import edges recorded for this commit.",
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
