// @ts-check

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  buildCochangeGraphElements,
  DEFAULT_GRAPH_NODE_CAP,
  MAX_GRAPH_NODE_CAP,
} from "../graph.js";
import { leafName, splitPath } from "../format.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/** @typedef {typeof import("cytoscape")} Cytoscape */

/**
 * Cytoscape is most of the bundle and only this panel uses it, so it is loaded
 * the first time the panel draws a graph, then kept.
 * @type {Cytoscape|null}
 */
let loadedCytoscape = null;
/** @type {Promise<Cytoscape>|null} */
let loadingCytoscape = null;

/** @returns {Promise<Cytoscape>} */
export function loadCytoscape() {
  loadingCytoscape ??= import("cytoscape").then(
    (m) => (loadedCytoscape = m.default),
    (err) => {
      // Let a later attempt try again (for example after a rebuild).
      loadingCytoscape = null;
      throw err;
    },
  );
  return loadingCytoscape;
}

/** Golden angle: spreads partners evenly around the root without clumping. */
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/**
 * Read a CSS custom property from the document (graph colors follow the theme).
 * @param {string} name
 * @param {string} fallback
 */
function cssVar(name, fallback) {
  if (typeof document === "undefined") return fallback;
  return (
    getComputedStyle(document.documentElement).getPropertyValue(name).trim() ||
    fallback
  );
}

/**
 * Co-change partners as a constellation: the symbol in the middle, partners
 * closer the more often they change with it, larger the more commits they
 * share. A ranked list beside it carries the numbers. Click a partner to open it.
 * @param {{
 *   rootSymbol: { symbolId: number, qualifiedName: string, path: string }|null,
 *   partners: import("../graph.js").CochangePartner[],
 *   resolvedTheme?: 'light'|'dark',
 *   onOpenSymbol?: (symbolId: number) => void,
 * }} props
 */
export function CochangeGraphPanel({
  rootSymbol,
  partners,
  resolvedTheme = "dark",
  onOpenSymbol,
}) {
  const [nodeCap, setNodeCap] = useState(DEFAULT_GRAPH_NODE_CAP);
  const [hovered, setHovered] = useState(/** @type {number|null} */ (null));
  const containerRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const cyRef = useRef(/** @type {import("cytoscape").Core|null} */ (null));
  const [graphReady, setGraphReady] = useState(loadedCytoscape !== null);
  const [loadFailed, setLoadFailed] = useState(false);
  const wantsGraph = rootSymbol !== null && partners.length > 0;

  useEffect(() => {
    if (graphReady || !wantsGraph) return undefined;
    let alive = true;
    setLoadFailed(false);
    loadCytoscape().then(
      () => {
        if (alive) setGraphReady(true);
      },
      () => {
        if (alive) setLoadFailed(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [graphReady, wantsGraph]);

  const graphData = useMemo(
    () =>
      rootSymbol
        ? buildCochangeGraphElements(rootSymbol, partners, nodeCap)
        : null,
    [rootSymbol, partners, nodeCap],
  );
  const maxWeight = Math.max(0.0001, ...partners.map((p) => p.weight));
  const maxSupport = Math.max(1, ...partners.map((p) => p.support));

  useEffect(() => {
    const cytoscape = loadedCytoscape;
    if (!cytoscape || !containerRef.current || !graphData || !rootSymbol)
      return undefined;
    const ink = cssVar("--ink", "#ede7dc");
    const ink3 = cssVar("--ink-3", "#807a6f");
    const line = cssVar("--line-strong", "#3d3a34");
    const accent = cssVar("--accent", "#ff5b2e");
    const kindColor = (/** @type {string} */ kind) =>
      kind === "class"
        ? cssVar("--cls-refactor", "#7f9fd9")
        : kind === "method"
          ? cssVar("--cls-move", "#5fbab2")
          : cssVar("--cls-behavior", "#e5a53c");

    const R0 = 70;
    const R1 = 250;
    const positions = /** @type {Record<string, { x: number, y: number }>} */ ({
      [`sym:${rootSymbol.symbolId}`]: { x: 0, y: 0 },
    });
    partners.slice(0, nodeCap - 1).forEach((p, i) => {
      const r = R0 + (1 - Math.sqrt(p.weight / maxWeight)) * (R1 - R0);
      const a = i * GOLDEN;
      positions[`sym:${p.symbolId}`] = {
        x: Math.cos(a) * r,
        y: Math.sin(a) * r,
      };
    });
    const kinds = new Map(
      partners.map((p) => [`sym:${p.symbolId}`, p.kind ?? "function"]),
    );
    // Permanent labels for the strongest partners only; the rest on hover.
    const labelled = new Set(
      partners.slice(0, 8).map((p) => `sym:${p.symbolId}`),
    );

    const cy = cytoscape({
      container: containerRef.current,
      elements: graphData.elements.map((el) => ({
        ...el,
        data: {
          ...el.data,
          label:
            typeof el.data.label === "string"
              ? leafName(el.data.label)
              : el.data.label,
        },
      })),
      userZoomingEnabled: true,
      boxSelectionEnabled: false,
      autoungrabify: true,
      minZoom: 0.4,
      maxZoom: 2.2,
      style: [
        {
          selector: "node",
          style: {
            "background-color": (/** @type {any} */ n) =>
              kindColor(kinds.get(n.id()) ?? "function"),
            width: (/** @type {any} */ n) =>
              8 + 22 * Math.sqrt((n.data("support") ?? 1) / maxSupport),
            height: (/** @type {any} */ n) =>
              8 + 22 * Math.sqrt((n.data("support") ?? 1) / maxSupport),
            label: "data(label)",
            color: ink3,
            "font-family": "IBM Plex Mono, monospace",
            "font-size": 10,
            "text-valign": "bottom",
            "text-margin-y": 5,
            "text-opacity": (/** @type {any} */ n) =>
              labelled.has(n.id()) ? 1 : 0,
            "border-width": 0,
          },
        },
        {
          selector: "node[?isRoot]",
          style: {
            "background-color": accent,
            width: 38,
            height: 38,
            color: ink,
            "font-family": "Inter Variable, system-ui, sans-serif",
            "font-size": 13,
            "font-weight": 600,
            "text-valign": "top",
            "text-margin-y": -8,
            "text-opacity": 1,
            "border-width": 6,
            "border-color": accent,
            "border-opacity": 0.25,
          },
        },
        {
          selector: "node.is-hover",
          style: {
            "text-opacity": 1,
            color: ink,
            "border-width": 3,
            "border-color": ink,
          },
        },
        {
          selector: "edge",
          style: {
            "line-color": line,
            width: (/** @type {any} */ e) =>
              0.5 + 3 * ((e.data("weight") ?? 0) / maxWeight),
            opacity: (/** @type {any} */ e) =>
              0.25 + 0.6 * ((e.data("weight") ?? 0) / maxWeight),
            "curve-style": "straight",
          },
        },
        {
          selector: "edge.is-hover",
          style: { "line-color": accent, opacity: 1 },
        },
      ],
      layout: {
        name: "preset",
        positions: (/** @type {any} */ n) =>
          positions[n.id()] ?? { x: 0, y: 0 },
        fit: true,
        padding: 36,
      },
    });
    // A handful of partners would be fitted at a huge zoom; keep a calm scale
    // and keep the symbol in the middle, where the distance rings are drawn.
    const root = cy.nodes("[?isRoot]").first();
    cy.zoom(Math.min(cy.zoom(), 1.15));
    cy.center(root);
    // The distance rings behind the graph follow its zoom and pan.
    const stage = containerRef.current.parentElement;
    const syncRings = () => {
      const p = root.renderedPosition();
      stage?.style.setProperty("--z", String(cy.zoom()));
      stage?.style.setProperty("--cx", `${p.x}px`);
      stage?.style.setProperty("--cy", `${p.y}px`);
    };
    syncRings();
    cy.on("viewport", syncRings);
    // Partners fly out from the symbol to their places (skipped with reduced motion).
    const still =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!still) {
      // The view was fitted to the final positions; start every partner at the
      // centre and let it travel out.
      cy.nodes().forEach((node) => {
        if (!node.data("isRoot")) node.position({ x: 0, y: 0 });
      });
      cy.nodes().forEach((node, i) => {
        const target = positions[node.id()];
        if (!target || node.data("isRoot")) return;
        node
          .delay(Math.min(i, 30) * 14)
          .animate(
            { position: target },
            { duration: 700, easing: "ease-out-cubic" },
          );
      });
    }
    cy.on("mouseover", "node", (e) => {
      const id = String(e.target.id());
      if (id.startsWith("sym:")) setHovered(Number(id.slice(4)));
    });
    cy.on("mouseout", "node", () => setHovered(null));
    cy.on("tap", "node", (e) => {
      const id = String(e.target.id());
      if (!e.target.data("isRoot") && id.startsWith("sym:"))
        onOpenSymbol?.(Number(id.slice(4)));
    });
    cyRef.current = cy;
    // Panels can be resized without the window changing; keep the symbol
    // centred in whatever room the graph has.
    /** @type {ResizeObserver|null} */
    let ro = null;
    if (typeof ResizeObserver !== "undefined" && containerRef.current) {
      ro = new ResizeObserver(() => {
        cy.resize();
        cy.center(root);
      });
      ro.observe(containerRef.current);
    }
    return () => {
      ro?.disconnect();
      cy.destroy();
      cyRef.current = null;
    };
  }, [graphReady, graphData, resolvedTheme]);

  useEffect(() => {
    const cy = cyRef.current;
    if (!cy || !rootSymbol) return;
    cy.elements().removeClass("is-hover");
    if (hovered !== null) {
      cy.$id(`sym:${hovered}`).addClass("is-hover");
      cy.$id(`edge:${rootSymbol.symbolId}-${hovered}`).addClass("is-hover");
    }
  }, [hovered]);

  if (!rootSymbol) {
    return h(
      "section",
      { className: "cochange is-empty" },
      h("p", null, "Open a symbol to see what changes with it."),
    );
  }

  return h(
    "section",
    {
      className: "cochange",
      "data-testid": "cochange-graph-panel",
      "aria-label": "Co-Change Graph",
    },
    partners.length === 0
      ? h(
          "div",
          { className: "empty-state cochange-none" },
          h(
            "span",
            { className: "empty-icon" },
            h(Icon, { name: "graph", size: 22 }),
          ),
          h("h3", null, "Changes alone"),
          h(
            "p",
            null,
            "No other symbol changed together with this one in at least three commits (mass commits over 30 files are not counted).",
          ),
        )
      : h(
          React.Fragment,
          null,
          h(
            "div",
            { className: "cochange-stage" },
            h("div", {
              ref: containerRef,
              className: "cochange-canvas",
              role: "img",
              "aria-label": `Co-change constellation of ${rootSymbol.qualifiedName}`,
            }),
            graphReady
              ? null
              : h(
                  "p",
                  { className: "cochange-loading", role: "status" },
                  loadFailed
                    ? "The graph could not be loaded. Reload the page to try again; the list beside it has every partner."
                    : "Loading graph…",
                ),
            h(
              "div",
              { className: "cochange-key" },
              h(
                "span",
                null,
                h("b", null, "Closer"),
                " changes together more often",
              ),
              h("span", null, h("b", null, "Larger"), " more shared commits"),
            ),
            graphData && graphData.hasMore && nodeCap < MAX_GRAPH_NODE_CAP
              ? h(
                  "button",
                  {
                    type: "button",
                    className: "cochange-more",
                    onClick: () =>
                      setNodeCap((c) => Math.min(MAX_GRAPH_NODE_CAP, c + 25)),
                  },
                  `Show more (${graphData.hiddenCount} hidden)`,
                )
              : null,
          ),
          h(
            "ol",
            { className: "partners" },
            partners.slice(0, Math.max(nodeCap - 1, 24)).map((p) => {
              const { dir, base } = splitPath(p.path ?? "");
              const samePath = p.path === rootSymbol.path;
              return h(
                "li",
                { key: p.symbolId },
                h(
                  "button",
                  {
                    type: "button",
                    className: `partner${hovered === p.symbolId ? " is-hover" : ""}`,
                    onMouseEnter: () => setHovered(p.symbolId),
                    onMouseLeave: () => setHovered(null),
                    onClick: () => onOpenSymbol?.(p.symbolId),
                  },
                  h(
                    "span",
                    { className: "partner-body" },
                    h(
                      "span",
                      { className: "partner-name" },
                      leafName(p.qualifiedName ?? `#${p.symbolId}`),
                    ),
                    h(
                      "span",
                      { className: "partner-path mono" },
                      samePath
                        ? "same file"
                        : h(
                            React.Fragment,
                            null,
                            h("span", { className: "dim" }, dir),
                            base,
                          ),
                    ),
                  ),
                  h(
                    "span",
                    { className: "partner-nums mono" },
                    h(
                      "span",
                      {
                        title:
                          "Share of this symbol's commits that also changed the partner",
                      },
                      `${Math.round(p.confidence * 100)}%`,
                    ),
                    h(
                      "span",
                      { className: "dim", title: "Commits that changed both" },
                      `${p.support}×`,
                    ),
                  ),
                  h("span", {
                    className: "partner-bar",
                    style: { width: `${(p.weight / maxWeight) * 100}%` },
                    "aria-hidden": "true",
                  }),
                ),
              );
            }),
          ),
        ),
  );
}
