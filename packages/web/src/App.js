// @ts-check

import React, { useEffect, useMemo, useState } from "react";
import {
  fetchCochange,
  fetchCommits,
  fetchDependencies,
  fetchFileContent,
  fetchFiles,
  fetchStatus,
  fetchSuspects,
  fetchSymbolDiff,
  fetchSymbolHistory,
  fetchSymbols,
  resolveSymbol,
} from "./api.js";
import { CochangeGraphPanel } from "./components/CochangeGraphPanel.js";
import { CommandPalette } from "./components/CommandPalette.js";
import { DependencyExplorerPanel } from "./components/DependencyExplorerPanel.js";
import { DiffPanel } from "./components/DiffPanel.js";
import { EvidencePanel } from "./components/EvidencePanel.js";
import { FileRail } from "./components/FileRail.js";
import { FileViewerPanel } from "./components/FileViewerPanel.js";
import { StatusBadge } from "./components/StatusBadge.js";
import { StatusPanel } from "./components/StatusPanel.js";
import { StrataMark } from "./components/StrataMark.js";
import { TimelinePanel } from "./components/TimelinePanel.js";
import {
  applyTheme,
  readStoredTheme,
  subscribeSystemTheme,
  writeStoredTheme,
} from "./styles/themes.js";

const h = React.createElement;

/** Files per rail page from `/api/files`. */
const RAIL_PAGE_SIZE = 200;

/**
 * The distinct files of a symbol list, in order, with their symbol counts (the
 * rail's contents when the app is rendered from preloaded data).
 * @param {Array<{ path: string }>} symbols
 */
function filesOfSymbols(symbols) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const s of symbols) counts.set(s.path, (counts.get(s.path) ?? 0) + 1);
  return [...counts].map(([path, symbolCount]) => ({ path, symbolCount }));
}

/**
 * Main Strata 3-pane investigation workbench following DESIGN.md.
 * @param {{ initialData?: any }} props
 */
export function App(props) {
  const initialData = props?.initialData;

  const [themeChoice, setThemeChoice] = useState(() => readStoredTheme());
  const [resolvedTheme, setResolvedTheme] = useState(() =>
    applyTheme(readStoredTheme()),
  );
  const [activeTab, setActiveTab] = useState(
    /** @type {'timeline'|'file'|'cochange'|'dependencies'|'status'} */ (
      "timeline"
    ),
  );
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [fileData, setFileData] = useState(initialData?.fileData ?? null);
  const [fileLoading, setFileLoading] = useState(false);
  const [selectedLine, setSelectedLine] = useState(
    /** @type {number|null} */ (null),
  );
  const [lineNotice, setLineNotice] = useState(
    /** @type {string|null} */ (null),
  );
  const [compareFromId, setCompareFromId] = useState(
    /** @type {number|null} */ (null),
  );
  const [compareToId, setCompareToId] = useState(
    /** @type {number|null} */ (null),
  );

  const [railFilter, setRailFilter] = useState("");
  const [indexedSymbols, setIndexedSymbols] = useState(
    /** @type {Array<{ symbolId: number, path: string, qualifiedName: string, kind: string, startLine: number, endLine: number }>} */ (
      initialData?.indexedSymbols ?? []
    ),
  );

  const [railFiles, setRailFiles] = useState(
    /** @type {{ items: Array<{ path: string, symbolCount: number }>, nextCursor: string|null }} */ (
      initialData?.railFiles ?? {
        items: filesOfSymbols(initialData?.indexedSymbols ?? []),
        nextCursor: null,
      }
    ),
  );
  const [railLoadingMore, setRailLoadingMore] = useState(false);

  const [pathInput, setPathInput] = useState(initialData?.pathInput ?? "");
  const [lineInput, setLineInput] = useState(
    String(initialData?.lineInput ?? 1),
  );
  const [loading, setLoading] = useState(false);
  const [diffLoading, setDiffLoading] = useState(false);
  const [error, setError] = useState(/** @type {string|null} */ (null));

  const [status, setStatus] = useState(initialData?.status ?? null);
  const [symbol, setSymbol] = useState(initialData?.symbol ?? null);
  const [history, setHistory] = useState(initialData?.history ?? null);
  const [cochange, setCochange] = useState(initialData?.cochange ?? []);
  const [suspects, setSuspects] = useState(initialData?.suspects ?? []);
  const [selectedVersionId, setSelectedVersionId] = useState(
    /** @type {number|null} */ (initialData?.selectedVersionId ?? null),
  );
  const [diffData, setDiffData] = useState(initialData?.diffData ?? null);

  const [commits, setCommits] = useState(initialData?.commits ?? []);
  const [selectedCommitIndex, setSelectedCommitIndex] = useState(0);
  const [depGraph, setDepGraph] = useState(
    initialData?.depGraph ?? { nodes: [], edges: [], partial: false },
  );

  useEffect(() => {
    setResolvedTheme(applyTheme(themeChoice));
    return subscribeSystemTheme((nextResolved) =>
      setResolvedTheme(nextResolved),
    );
  }, [themeChoice]);

  useEffect(() => {
    const onKeyDown = (/** @type {KeyboardEvent} */ e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const loadFile = async (/** @type {string} */ targetPath) => {
    setFileLoading(true);
    setLineNotice(null);
    setSelectedLine(null);
    try {
      const data = await fetchFileContent(targetPath);
      setFileData(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFileLoading(false);
    }
  };

  const loadSymbolByLocation = async (
    /** @type {string} */ targetPath,
    /** @type {number} */ targetLine,
    /** @type {{ fromFileClick?: boolean }} */ opts = {},
  ) => {
    setError(null);
    setLineNotice(null);
    setPathInput(targetPath);
    setLineInput(String(targetLine));
    setSelectedLine(targetLine);
    setLoading(true);
    try {
      const resolved = await resolveSymbol(targetPath, targetLine);
      const sym = resolved.symbol;
      setSymbol(sym);

      const [newestPage, co, sus] = await Promise.all([
        // Newest first, so the latest version is always loaded; older pages are
        // fetched on demand from the timeline.
        fetchSymbolHistory(sym.symbolId, { limit: 200, order: "desc" }),
        fetchCochange(sym.symbolId, 150),
        fetchSuspects(sym.symbolId, 50),
      ]);
      const hist = {
        ...newestPage,
        versions: [...(newestPage.versions ?? [])].reverse(),
      };
      setHistory(hist);
      setCochange(co.items ?? []);
      setSuspects(sus.suspects ?? []);

      if (!fileData || fileData.path !== targetPath) {
        void loadFile(targetPath);
      }

      const latest = hist.versions?.[hist.versions.length - 1];
      const prev =
        hist.versions?.length >= 2
          ? hist.versions[hist.versions.length - 2]
          : null;
      if (latest) {
        setSelectedVersionId(latest.id);
        setCompareFromId(prev ? prev.id : 0);
        setCompareToId(latest.id);
        setDiffLoading(true);
        try {
          const diff = await fetchSymbolDiff(
            sym.symbolId,
            latest.id,
            prev ? prev.id : 0,
          );
          setDiffData(diff);
        } finally {
          setDiffLoading(false);
        }
      } else {
        setSelectedVersionId(null);
        setCompareFromId(null);
        setCompareToId(null);
        setDiffData(null);
      }
      if (opts.fromFileClick) {
        setActiveTab("timeline");
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (opts.fromFileClick) {
        setLineNotice(
          `Line ${targetLine} in ${targetPath} is not inside an indexed symbol.`,
        );
      } else {
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (initialData) return;
    let active = true;
    void (async () => {
      try {
        const [st, cm, syms] = await Promise.all([
          fetchStatus(),
          fetchCommits(0, 200),
          fetchSymbols("", 0, 200),
        ]);
        if (!active) return;
        setStatus(st);
        const symList = syms.items ?? [];
        setIndexedSymbols(symList);
        if (symList.length > 0 && !pathInput) {
          void loadSymbolByLocation(symList[0].path, symList[0].startLine);
        }
        const list = cm.commits ?? [];
        setCommits(list);
        if (list.length > 0) {
          const lastIdx = list.length - 1;
          setSelectedCommitIndex(lastIdx);
          const deps = await fetchDependencies(list[lastIdx].oid);
          if (active) setDepGraph(deps);
        }
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : String(err));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [initialData]);

  const handleThemeChange = (/** @type {'system'|'light'|'dark'} */ choice) => {
    setThemeChoice(choice);
    writeStoredTheme(choice);
    setResolvedTheme(applyTheme(choice));
  };

  const handleSelectCommitIndex = async (/** @type {number} */ idx) => {
    setSelectedCommitIndex(idx);
    const target = commits[idx];
    if (!target) return;
    try {
      const deps = await fetchDependencies(target.oid);
      setDepGraph(deps);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const [loadingOlder, setLoadingOlder] = useState(false);
  const loadOlderVersions = async () => {
    if (!symbol?.symbolId || !history?.hasMore || !history.nextCursor) return;
    if (loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await fetchSymbolHistory(symbol.symbolId, {
        cursor: history.nextCursor,
        limit: 200,
        order: "desc",
      });
      setHistory((/** @type {any} */ prev) => {
        if (!prev || prev.symbol?.id !== page.symbol?.id) return prev;
        const seenEdges = new Set(
          (prev.edges ?? []).map(
            (/** @type {any} */ e) =>
              `${e.from_version}:${e.to_version}:${e.type}`,
          ),
        );
        return {
          ...prev,
          versions: [...[...(page.versions ?? [])].reverse(), ...prev.versions],
          edges: [
            ...(prev.edges ?? []),
            ...(page.edges ?? []).filter(
              (/** @type {any} */ e) =>
                !seenEdges.has(`${e.from_version}:${e.to_version}:${e.type}`),
            ),
          ],
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
          partial: Boolean(prev.partial || page.partial),
        };
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleSelectVersion = async (/** @type {number} */ versionId) => {
    if (!symbol?.symbolId) return;
    setSelectedVersionId(versionId);
    const versions = history?.versions ?? [];
    const idx = versions.findIndex(
      (/** @type {{ id: number }} */ v) => v.id === versionId,
    );
    const prevId = idx > 0 ? versions[idx - 1].id : 0;
    setCompareFromId(prevId);
    setCompareToId(versionId);
    setDiffLoading(true);
    try {
      const diff = await fetchSymbolDiff(symbol.symbolId, versionId, prevId);
      setDiffData(diff);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffLoading(false);
    }
  };

  const handleCompareVersions = async (
    /** @type {number|null} */ fromId,
    /** @type {number} */ toId,
  ) => {
    if (!symbol?.symbolId) return;
    setCompareFromId(fromId);
    setCompareToId(toId);
    setSelectedVersionId(toId);
    setDiffLoading(true);
    try {
      const diff = await fetchSymbolDiff(symbol.symbolId, toId, fromId);
      setDiffData(diff);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffLoading(false);
    }
  };

  const handleLookup = (/** @type {any} */ e) => {
    e.preventDefault();
    const line = Number.parseInt(lineInput, 10);
    if (!pathInput.trim() || !Number.isInteger(line) || line <= 0) {
      setError(
        "Enter a valid repository-relative path and positive 1-based line number.",
      );
      return;
    }
    void loadSymbolByLocation(pathInput.trim(), line);
  };

  // The rail pages through `/api/files`, filtered on the server; typing waits
  // briefly so each keystroke does not start a query.
  useEffect(() => {
    if (initialData) return;
    let active = true;
    const timer = setTimeout(() => {
      fetchFiles(railFilter, 0, RAIL_PAGE_SIZE)
        .then((page) => {
          if (active) {
            setRailFiles({
              items: page.items ?? [],
              nextCursor: page.nextCursor ?? null,
            });
          }
        })
        .catch((err) => {
          if (active)
            setError(err instanceof Error ? err.message : String(err));
        });
    }, 200);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [railFilter, initialData]);

  const loadMoreFiles = async () => {
    if (!railFiles.nextCursor) return;
    setRailLoadingMore(true);
    try {
      const page = await fetchFiles(
        railFilter,
        railFiles.nextCursor,
        RAIL_PAGE_SIZE,
      );
      setRailFiles((prev) => ({
        items: [...prev.items, ...(page.items ?? [])],
        nextCursor: page.nextCursor ?? null,
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRailLoadingMore(false);
    }
  };

  const suspectOids = useMemo(
    () =>
      new Set(
        suspects.map((/** @type {{ commitOid: string }} */ s) => s.commitOid),
      ),
    [suspects],
  );

  const selectedEdgeReason = useMemo(() => {
    if (!selectedVersionId || !history?.edges) return null;
    const edge = history.edges.find(
      (/** @type {{ to_version: number }} */ e) =>
        e.to_version === selectedVersionId,
    );
    return edge ? `${edge.type}: ${edge.reason}` : null;
  }, [selectedVersionId, history]);

  // With a symbol open, the badge reports issues touching its history; the
  // index-wide count (every parse_partial anywhere) would flag every symbol.
  const symbolScope = Boolean(history);
  const anyPartial = Boolean(
    (symbolScope ? history?.partial : status?.partial) ||
    depGraph?.partial ||
    diffData?.partial,
  );
  const totalIssues = symbolScope
    ? (history?.issueCount ?? 0)
    : (status?.issueCount ?? 0);
  const behindCommits = Math.max(
    0,
    .../** @type {number[]} */ (Object.values(status?.stagesBehind ?? {})),
  );

  return h(
    "div",
    { className: "app-shell" },
    h("a", { href: "#workspace", className: "skip-link" }, "Skip to workspace"),
    h(
      "header",
      { className: "top-bar" },
      h(
        "div",
        { className: "brand" },
        h(StrataMark, { size: 18 }),
        h("span", { className: "wordmark" }, "Strata"),
        h(StatusBadge, {
          partial: anyPartial,
          issueCount: totalIssues,
          issueKinds: symbolScope ? (history?.issueKinds ?? []) : [],
          truncated: Boolean(history?.truncated),
          behind: behindCommits,
          scope: symbolScope ? "symbol" : "index",
        }),
      ),
      h(
        "div",
        { className: "top-actions" },
        h(
          "button",
          {
            type: "button",
            className: "btn-secondary btn-compact mono",
            onClick: () => setPaletteOpen(true),
          },
          "Search symbols (Ctrl+K)",
        ),
        h(
          "div",
          {
            className: "segmented",
            role: "group",
            "aria-label": "Theme selection",
          },
          ["system", "light", "dark"].map((choice) =>
            h(
              "button",
              {
                key: choice,
                type: "button",
                "aria-pressed": themeChoice === choice ? "true" : "false",
                onClick: () =>
                  handleThemeChange(
                    /** @type {'system'|'light'|'dark'} */ (choice),
                  ),
              },
              choice.charAt(0).toUpperCase() + choice.slice(1),
            ),
          ),
        ),
      ),
    ),
    h(
      "div",
      { className: "workbench" },
      h(FileRail, {
        files: railFiles.items,
        hasMore: Boolean(railFiles.nextCursor),
        loadingMore: railLoadingMore,
        filter: railFilter,
        openPath: fileData?.path ?? null,
        openSymbols: fileData?.symbols ?? [],
        selectedSymbolId: symbol?.symbolId ?? null,
        onFilterChange: setRailFilter,
        onOpenFile: (filePath) => {
          setActiveTab("file");
          void loadFile(filePath);
        },
        onSelectSymbol: (filePath, line) =>
          void loadSymbolByLocation(filePath, line),
        onLoadMore: () => void loadMoreFiles(),
      }),
      h(
        "main",
        { id: "workspace", className: "workspace" },
        h(
          "form",
          { className: "lookup-bar", onSubmit: handleLookup },
          h(
            "div",
            { className: "field-group", style: { flex: 1, minWidth: "200px" } },
            h(
              "label",
              { className: "field-label", htmlFor: "lookup-path" },
              "File path (repo-relative)",
            ),
            h("input", {
              id: "lookup-path",
              className: "input mono",
              type: "text",
              value: pathInput,
              onChange: (/** @type {any} */ e) => setPathInput(e.target.value),
            }),
          ),
          h(
            "div",
            { className: "field-group", style: { width: "90px" } },
            h(
              "label",
              { className: "field-label", htmlFor: "lookup-line" },
              "Line",
            ),
            h("input", {
              id: "lookup-line",
              className: "input mono tabular",
              type: "number",
              min: 1,
              value: lineInput,
              onChange: (/** @type {any} */ e) => setLineInput(e.target.value),
            }),
          ),
          h(
            "button",
            { type: "submit", className: "btn-primary", disabled: loading },
            loading ? "Loading..." : "Inspect symbol",
          ),
        ),
        h(
          "div",
          { className: "tabs", role: "tablist", "aria-label": "Views" },
          [
            ["timeline", "Timeline & Diff"],
            ["file", "Browse file"],
            ["cochange", "Co-change"],
            ["dependencies", "Dependencies"],
            ["status", "Index status"],
          ].map(([id, label]) =>
            h(
              "button",
              {
                key: id,
                type: "button",
                role: "tab",
                className: "tab",
                "aria-selected": activeTab === id ? "true" : "false",
                onClick: () =>
                  setActiveTab(
                    /** @type {'timeline'|'file'|'cochange'|'dependencies'|'status'} */ (
                      id
                    ),
                  ),
              },
              label,
            ),
          ),
        ),
        h(
          "div",
          { className: "workspace-body" },
          error
            ? h(
                "div",
                { className: "banner is-error", role: "alert" },
                h(
                  "span",
                  null,
                  `Query failed: ${error}. Select a symbol from the left rail or verify the path is indexed.`,
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "btn-secondary btn-compact",
                    onClick: () => void navigator.clipboard?.writeText(error),
                  },
                  "Copy diagnostics",
                ),
              )
            : null,
          anyPartial
            ? h(
                "div",
                { className: "banner" },
                h(
                  "span",
                  null,
                  `${totalIssues} index issue(s) recorded or query budget reached. History may have gaps.`,
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "btn-secondary btn-compact",
                    onClick: () => setActiveTab("status"),
                  },
                  "See index status",
                ),
              )
            : null,
          symbol
            ? h(
                "p",
                { className: "mono muted", style: { marginTop: 0 } },
                `${symbol.qualifiedName} (${symbol.kind}) · ${symbol.path}:${symbol.startLine}-${symbol.endLine} · #${symbol.symbolId}`,
              )
            : null,
          activeTab === "timeline"
            ? h(
                "div",
                {
                  style: {
                    display: "flex",
                    flexDirection: "column",
                    gap: "24px",
                  },
                },
                h(TimelinePanel, {
                  versions: history?.versions ?? [],
                  totalVersions: history?.totalVersions ?? 0,
                  hasOlder: Boolean(history?.hasMore),
                  loadingOlder,
                  onLoadOlder: () => void loadOlderVersions(),
                  suspectOids,
                  selectedVersionId,
                  onSelectVersion: (id) => void handleSelectVersion(id),
                }),
                h(DiffPanel, {
                  versions: history?.versions ?? [],
                  compareFromId,
                  compareToId,
                  onChangeCompare: (fromId, toId) =>
                    void handleCompareVersions(fromId, toId),
                  diffData,
                  edgeReason: selectedEdgeReason,
                  loading: diffLoading,
                }),
              )
            : activeTab === "file"
              ? h(FileViewerPanel, {
                  fileData,
                  selectedSymbolId: symbol?.symbolId ?? null,
                  selectedLine,
                  lineNotice,
                  loading: fileLoading,
                  onSelectLine: (p, l) =>
                    void loadSymbolByLocation(p, l, { fromFileClick: true }),
                })
              : activeTab === "cochange"
                ? h(CochangeGraphPanel, {
                    rootSymbol: symbol,
                    partners: cochange,
                    resolvedTheme,
                  })
                : activeTab === "dependencies"
                  ? h(DependencyExplorerPanel, {
                      commits,
                      selectedCommitIndex,
                      onSelectCommitIndex: (idx) =>
                        void handleSelectCommitIndex(idx),
                      nodes: depGraph.nodes ?? [],
                      edges: depGraph.edges ?? [],
                      resolvedTheme,
                    })
                  : h(StatusPanel, { status }),
        ),
      ),
      h(EvidencePanel, {
        edges: history?.edges ?? [],
        refactors: history?.refactors ?? [],
        suspects,
      }),
    ),
    h(CommandPalette, {
      open: paletteOpen,
      onClose: () => setPaletteOpen(false),
      symbols: indexedSymbols,
      onSelectSymbol: (s) => void loadSymbolByLocation(s.path, s.startLine),
    }),
  );
}
