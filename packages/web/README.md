# @strata/web

Plain-ESM React + Vite + Cytoscape UI for Strata:

- **Virtualized Symbol Timeline** (`TimelinePanel`): renders 10k+ commit histories smoothly with O(1) windowing, author/change-class filters, and click-to-inspect symbol diffs.
- **Symbol-Only Diff** (`DiffPanel`): line-by-line diff of the selected symbol version against its predecessor.
- **Co-Change Graph** (`CochangeGraphPanel`): Cytoscape.js graph capped at `DEFAULT_GRAPH_NODE_CAP` (25) with incremental "Show more" expansion up to `MAX_GRAPH_NODE_CAP` (150).
- **Dependency Explorer** (`DependencyExplorerPanel`): Cytoscape.js import graph with a commit time slider.
- **Evidence & Suspects** (`EvidencePanel`): displays lineage edge `reason`/`score`, refactor attribution, and ranked suspects explicitly labeled `"suspect"` with correlation-vs-causation notice.
- **Partial-Data Indicator** (`StatusBadge`): surfaces index issues, query budget caps, or response truncation.
