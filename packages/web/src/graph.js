// @ts-check

export const DEFAULT_GRAPH_NODE_CAP = 25;
export const MAX_GRAPH_NODE_CAP = 150;

/**
 * @typedef {object} CochangePartner
 * @property {number} symbolId
 * @property {string|null} path
 * @property {string|null} qualifiedName
 * @property {string|null} kind
 * @property {number} support
 * @property {number} confidence
 * @property {number} reverseConfidence
 * @property {number} weight
 */

/**
 * Build Cytoscape elements for a symbol's co-change graph, enforcing a hard node cap.
 * @param {{ symbolId: number, qualifiedName: string, path: string }} rootSymbol
 * @param {CochangePartner[]} partners
 * @param {number} [nodeCap]
 * @returns {{ elements: Array<{ data: Record<string, unknown> }>, renderedNodes: number, totalPartners: number, hiddenCount: number, hasMore: boolean }}
 */
export function buildCochangeGraphElements(
  rootSymbol,
  partners,
  nodeCap = DEFAULT_GRAPH_NODE_CAP,
) {
  const effectiveCap = Math.max(2, Math.min(nodeCap, MAX_GRAPH_NODE_CAP));
  const maxPartners = effectiveCap - 1;
  const visiblePartners = partners.slice(0, maxPartners);
  const hiddenCount = Math.max(0, partners.length - visiblePartners.length);

  /** @type {Array<{ data: Record<string, unknown> }>} */
  const elements = [
    {
      data: {
        id: `sym:${rootSymbol.symbolId}`,
        label: rootSymbol.qualifiedName,
        path: rootSymbol.path,
        isRoot: true,
      },
    },
  ];

  for (const p of visiblePartners) {
    const nodeId = `sym:${p.symbolId}`;
    elements.push({
      data: {
        id: nodeId,
        label: p.qualifiedName ?? `#${p.symbolId}`,
        path: p.path ?? "",
        isRoot: false,
        support: p.support,
        confidence: p.confidence,
        weight: p.weight,
      },
    });
    elements.push({
      data: {
        id: `edge:${rootSymbol.symbolId}-${p.symbolId}`,
        source: `sym:${rootSymbol.symbolId}`,
        target: nodeId,
        weight: p.weight,
        support: p.support,
        confidence: p.confidence,
        label: `${(p.confidence * 100).toFixed(0)}% (${p.support})`,
      },
    });
  }

  return {
    elements,
    renderedNodes: 1 + visiblePartners.length,
    totalPartners: partners.length,
    hiddenCount,
    hasMore: hiddenCount > 0,
  };
}

/**
 * Build Cytoscape elements for a file dependency graph, enforcing a hard node cap.
 * @param {string[]} nodes
 * @param {Array<{ from: string, to: string }>} edges
 * @param {number} [nodeCap]
 * @returns {{ elements: Array<{ data: Record<string, unknown> }>, renderedNodes: number, totalNodes: number, hiddenCount: number, hasMore: boolean }}
 */
export function buildDependencyGraphElements(
  nodes,
  edges,
  nodeCap = DEFAULT_GRAPH_NODE_CAP,
) {
  const effectiveCap = Math.max(1, Math.min(nodeCap, MAX_GRAPH_NODE_CAP));
  const visibleNodes = nodes.slice(0, effectiveCap);
  const visibleSet = new Set(visibleNodes);
  const hiddenCount = Math.max(0, nodes.length - visibleNodes.length);

  /** @type {Array<{ data: Record<string, unknown> }>} */
  const elements = visibleNodes.map((path) => ({
    data: {
      id: path,
      label: path.split("/").pop() ?? path,
      fullPath: path,
    },
  }));

  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (!visibleSet.has(e.from) || !visibleSet.has(e.to)) continue;
    elements.push({
      data: {
        id: `dep:${i}:${e.from}->${e.to}`,
        source: e.from,
        target: e.to,
      },
    });
  }

  return {
    elements,
    renderedNodes: visibleNodes.length,
    totalNodes: nodes.length,
    hiddenCount,
    hasMore: hiddenCount > 0,
  };
}
