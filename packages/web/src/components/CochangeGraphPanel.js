// @ts-check

import React, { useEffect, useMemo, useRef, useState } from "react";
import cytoscape from "cytoscape";
import {
  buildCochangeGraphElements,
  DEFAULT_GRAPH_NODE_CAP,
  MAX_GRAPH_NODE_CAP,
} from "../graph.js";

const h = React.createElement;

/**
 * Interactive Cytoscape.js co-change graph with node cap and "Show more" expansion.
 * @param {{
 *   rootSymbol: { symbolId: number, qualifiedName: string, path: string }|null,
 *   partners: import("../graph.js").CochangePartner[],
 * }} props
 */
export function CochangeGraphPanel({ rootSymbol, partners }) {
  const [nodeCap, setNodeCap] = useState(DEFAULT_GRAPH_NODE_CAP);
  const containerRef = useRef(/** @type {HTMLDivElement|null} */ (null));

  const graphData = useMemo(() => {
    if (!rootSymbol) return null;
    return buildCochangeGraphElements(rootSymbol, partners, nodeCap);
  }, [rootSymbol, partners, nodeCap]);

  useEffect(() => {
    if (!containerRef.current || !graphData) return;
    const cy = cytoscape({
      container: containerRef.current,
      elements: graphData.elements,
      style: [
        {
          selector: "node",
          style: {
            label: "data(label)",
            "background-color": "#38bdf8",
            color: "#e2e8f0",
            "font-size": "11px",
            "text-valign": "bottom",
            "text-margin-y": 4,
          },
        },
        {
          selector: "node[?isRoot]",
          style: {
            "background-color": "#f59e0b",
            width: 34,
            height: 34,
          },
        },
        {
          selector: "edge",
          style: {
            label: "data(label)",
            "line-color": "#64748b",
            "font-size": "9px",
            color: "#94a3b8",
            width: 2,
          },
        },
      ],
      layout: { name: "cose", animate: false },
    });

    return () => {
      cy.destroy();
    };
  }, [graphData]);

  return h(
    "section",
    { className: "panel", "data-testid": "cochange-graph-panel" },
    h(
      "div",
      { className: "panel-header" },
      h("h2", null, "Co-Change Graph"),
      graphData
        ? h(
            "span",
            { className: "muted" },
            `Showing ${graphData.renderedNodes} node(s)` +
              (graphData.hiddenCount > 0
                ? ` (${graphData.hiddenCount} hidden by cap)`
                : ""),
          )
        : null,
    ),
    !rootSymbol
      ? h("p", { className: "muted" }, "Resolve a symbol to view co-change.")
      : partners.length === 0
        ? h(
            "p",
            { className: "muted" },
            "No co-change partners above threshold.",
          )
        : h(
            "div",
            null,
            h("div", { ref: containerRef, className: "graph-canvas" }),
            graphData && graphData.hasMore && nodeCap < MAX_GRAPH_NODE_CAP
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
