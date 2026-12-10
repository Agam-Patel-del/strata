// @ts-check

import React, { useEffect, useState } from "react";
import {
  fetchCochange,
  fetchCommits,
  fetchDependencies,
  fetchStatus,
  fetchSuspects,
  fetchSymbolDiff,
  fetchSymbolHistory,
  resolveSymbol,
} from "./api.js";
import { CochangeGraphPanel } from "./components/CochangeGraphPanel.js";
import { DependencyExplorerPanel } from "./components/DependencyExplorerPanel.js";
import { DiffPanel } from "./components/DiffPanel.js";
import { EvidencePanel } from "./components/EvidencePanel.js";
import { StatusBadge } from "./components/StatusBadge.js";
import { TimelinePanel } from "./components/TimelinePanel.js";

const h = React.createElement;

/**
 * Main Strata Web UI application orchestrating symbol lookup, timeline, diff,
 * co-change graph, dependency explorer, and evidence display.
 * @param {{ initialData?: any }} props
 */
export function App(props) {
  const initialData = props?.initialData;
  const [pathInput, setPathInput] = useState(
    initialData?.pathInput ?? "src/index.js",
  );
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
    if (initialData) return;
    let active = true;
    void (async () => {
      try {
        const [st, cm] = await Promise.all([
          fetchStatus(),
          fetchCommits(0, 200),
        ]);
        if (!active) return;
        setStatus(st);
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

  const handleSelectVersion = async (
    /** @type {number} */ versionId,
    /** @type {number} */ symId = symbol?.symbolId,
  ) => {
    if (!symId) return;
    setSelectedVersionId(versionId);
    setDiffLoading(true);
    try {
      const diff = await fetchSymbolDiff(symId, versionId);
      setDiffData(diff);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiffLoading(false);
    }
  };

  const handleLookup = async (/** @type {any} */ e) => {
    e.preventDefault();
    setError(null);
    const line = Number.parseInt(lineInput, 10);
    if (!pathInput.trim() || !Number.isInteger(line) || line <= 0) {
      setError("Enter a valid file path and positive 1-based line number.");
      return;
    }

    setLoading(true);
    try {
      const resolved = await resolveSymbol(pathInput.trim(), line);
      const sym = resolved.symbol;
      setSymbol(sym);

      const [hist, co, sus] = await Promise.all([
        fetchSymbolHistory(sym.symbolId, 0, 200),
        fetchCochange(sym.symbolId, 150),
        fetchSuspects(sym.symbolId, 50),
      ]);
      setHistory(hist);
      setCochange(co.items ?? []);
      setSuspects(sus.suspects ?? []);

      const latest = hist.versions?.[hist.versions.length - 1];
      if (latest) {
        await handleSelectVersion(latest.id, sym.symbolId);
      } else {
        setSelectedVersionId(null);
        setDiffData(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const anyPartial = Boolean(
    status?.partial ||
    history?.partial ||
    depGraph?.partial ||
    diffData?.partial,
  );
  const totalIssues = (history?.issueCount ?? 0) + (status?.issueCount ?? 0);

  return h(
    "div",
    { className: "app-shell" },
    h(
      "header",
      { className: "top-bar" },
      h(
        "div",
        { className: "brand" },
        h("h1", null, "Strata"),
        h(StatusBadge, {
          partial: anyPartial,
          issueCount: totalIssues,
          truncated: Boolean(history?.truncated),
        }),
      ),
      h(
        "form",
        { className: "lookup-form", onSubmit: handleLookup },
        h("input", {
          type: "text",
          value: pathInput,
          placeholder: "src/module.js",
          "aria-label": "Symbol file path",
          onChange: (/** @type {any} */ e) => setPathInput(e.target.value),
        }),
        h("input", {
          type: "number",
          min: 1,
          value: lineInput,
          "aria-label": "Line number",
          onChange: (/** @type {any} */ e) => setLineInput(e.target.value),
        }),
        h(
          "button",
          { type: "submit", className: "btn-primary", disabled: loading },
          loading ? "Loading..." : "Inspect Symbol",
        ),
      ),
    ),
    error
      ? h("div", { className: "error-banner", role: "alert" }, error)
      : null,
    symbol
      ? h(
          "div",
          { className: "symbol-banner" },
          h("strong", null, symbol.qualifiedName),
          ` (${symbol.kind}) · ${symbol.path}:${symbol.startLine}-${symbol.endLine} · #${symbol.symbolId}`,
        )
      : null,
    h(
      "main",
      { className: "grid-layout" },
      h(TimelinePanel, {
        versions: history?.versions ?? [],
        selectedVersionId,
        onSelectVersion: (id) => void handleSelectVersion(id),
      }),
      h(DiffPanel, { diffData, loading: diffLoading }),
      h(EvidencePanel, {
        edges: history?.edges ?? [],
        refactors: history?.refactors ?? [],
        suspects,
      }),
      h(CochangeGraphPanel, {
        rootSymbol: symbol,
        partners: cochange,
      }),
      h(DependencyExplorerPanel, {
        commits,
        selectedCommitIndex,
        onSelectCommitIndex: (idx) => void handleSelectCommitIndex(idx),
        nodes: depGraph.nodes ?? [],
        edges: depGraph.edges ?? [],
      }),
    ),
  );
}
