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
 * Token-themed Cytoscape.js co-change graph with node cap, "Show more",
 * and accessible table view toggle.
 * @param {{
 *   rootSymbol: { symbolId: number, qualifiedName: string, path: string }|null,
 *   partners: import("../graph.js").CochangePartner[],
 *   resolvedTheme?: 'light'|'dark',
 * }} props
 */
export function CochangeGraphPanel({
  rootSymbol,
  partners,
  resolvedTheme = "light",
}) {
  const [nodeCap, setNodeCap] = useState(DEFAULT_GRAPH_NODE_CAP);
  const [asTable, setAsTable] = useState(false);
  const containerRef = useRef(/** @type {HTMLDivElement|null} */ (null));

  const graphData = useMemo(() => {
    if (!rootSymbol) return null;
    return buildCochangeGraphElements(rootSymbol, partners, nodeCap);
  }, [rootSymbol, partners, nodeCap]);

  useEffect(() => {
    if (asTable || !containerRef.current || !graphData) return;
    const cs = getComputedStyle(document.documentElement);
    const textCol = cs.getPropertyValue("--text").trim() || "#1D1B17";
    const mutedCol = cs.getPropertyValue("--text-muted").trim() || "#5E594E";
    const accentCol = cs.getPropertyValue("--accent").trim() || "#A8431A";
    const borderStrong =
      cs.getPropertyValue("--border-strong").trim() || "#B9B2A1";
    const signatureCol =
      cs.getPropertyValue("--c-signature").trim() || "#1F7A7A";

    const cy = cytoscape({
      container: containerRef.current,
      elements: graphData.elements,
      style: [
        {
          selector: "node",
          style: {
            label: "data(label)",
            "background-color": signatureCol,
            color: textCol,
            "font-size": "12px",
            "text-valign": "bottom",
            "text-margin-y": 4,
          },
        },
        {
          selector: "node[?isRoot]",
          style: {
            "background-color": accentCol,
            width: 30,
            height: 30,
          },
        },
        {
          selector: "edge",
          style: {
            label: "data(label)",
            "line-color": borderStrong,
            "line-opacity": 0.7,
            "font-size": "11px",
            color: mutedCol,
            width: 2,
          },
        },
      ],
      layout: { name: "concentric", animate: false },
    });

    return () => {
      cy.destroy();
    };
  }, [graphData, asTable, resolvedTheme]);

  return h(
    "section",
    { "data-testid": "cochange-graph-panel" },
    h(
      "div",
      { className: "section-head" },
      h("h2", { className: "section-title" }, "Co-Change Graph"),
      h(
        "div",
        { style: { display: "flex", gap: "8px", alignItems: "center" } },
        graphData
          ? h(
              "span",
              { className: "muted tabular" },
              `Showing ${graphData.renderedNodes} of ${graphData.totalPartners + 1}`,
            )
          : null,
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
    !rootSymbol
      ? h(
          "p",
          { className: "empty-prose" },
          "Select a symbol from the left rail to inspect its co-change partners.",
        )
      : partners.length === 0
        ? h(
            "p",
            { className: "empty-prose" },
            "No co-change partners met the minimum support threshold.",
          )
        : asTable
          ? h(
              "table",
              { className: "data-table" },
              h(
                "thead",
                null,
                h(
                  "tr",
                  null,
                  h("th", null, "Symbol"),
                  h("th", null, "Path"),
                  h("th", { className: "num" }, "Support"),
                  h("th", { className: "num" }, "Confidence"),
                  h("th", { className: "num" }, "Weight"),
                ),
              ),
              h(
                "tbody",
                null,
                partners
                  .slice(0, nodeCap - 1)
                  .map((p) =>
                    h(
                      "tr",
                      { key: p.symbolId },
                      h(
                        "td",
                        { className: "mono" },
                        p.qualifiedName ?? `#${p.symbolId}`,
                      ),
                      h("td", { className: "mono muted" }, p.path ?? ""),
                      h("td", { className: "num tabular" }, p.support),
                      h(
                        "td",
                        { className: "num tabular" },
                        `${(p.confidence * 100).toFixed(0)}%`,
                      ),
                      h(
                        "td",
                        { className: "num tabular" },
                        p.weight.toFixed(2),
                      ),
                    ),
                  ),
              ),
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
                      style: { marginTop: "8px" },
                      onClick: () =>
                        setNodeCap((prev) =>
                          Math.min(MAX_GRAPH_NODE_CAP, prev + 25),
                        ),
                    },
                    `Show more (${graphData.hiddenCount} hidden)`,
                  )
                : null,
            ),
  );
}
