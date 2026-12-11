# @strata/web

Plain-ESM React + Vite + Cytoscape UI for Strata, built to [DESIGN.md](../../DESIGN.md):

- **Left Rail & File Browser** (`FileViewerPanel`): browse indexed files and symbols, view syntax-highlighted source lines, and click any line to resolve its enclosing symbol and open its timeline.
- **Virtualized Symbol Timeline** (`TimelinePanel`): renders 10k+ commit histories smoothly with O(1) windowing, Strata alternating horizontal bands, shape+color+text class filters, author filter, suspect ring overlay, and accessible table toggle.
- **Symbol-Only Diff** (`DiffPanel`): line-by-line syntax-highlighted diff between **any two selected versions** (`From (A)` -> `To (B)`), with formatting-only filter and copy-hash action.
- **Co-Change Graph** (`CochangeGraphPanel`): token-themed Cytoscape.js graph capped at `DEFAULT_GRAPH_NODE_CAP` (25) with incremental "Show more" expansion up to `MAX_GRAPH_NODE_CAP` (150) and table toggle.
- **Dependency Explorer** (`DependencyExplorerPanel`): token-themed Cytoscape.js import graph with a commit time slider and table toggle.
- **Evidence & Suspects** (`EvidencePanel`): displays lineage edge `reason`/`score`, refactor attribution, and ranked suspects explicitly labeled `"suspect"` with `"Ranked by evidence. Not proof of cause."`
- **Partial-Data Indicator** (`StatusBadge` & `StatusPanel`): surfaces index issues, query budget caps, or response truncation.
