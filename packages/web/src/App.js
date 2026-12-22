// @ts-check

import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  fetchCochange,
  fetchDependencies,
  fetchFileContent,
  fetchFiles,
  fetchOverview,
  fetchRepos,
  fetchStatus,
  fetchSuspects,
  fetchSymbolDiff,
  fetchSymbolHistory,
  resolveSymbol,
  setApiRepo,
} from "./api.js";
import { CochangeGraphPanel } from "./components/CochangeGraphPanel.js";
import { CommandPalette } from "./components/CommandPalette.js";
import { CoreSample } from "./components/CoreSample.js";
import { DependencyExplorerPanel } from "./components/DependencyExplorerPanel.js";
import { DiffPanel } from "./components/DiffPanel.js";
import { EvidencePanel } from "./components/EvidencePanel.js";
import { FileRail } from "./components/FileRail.js";
import { FileViewerPanel } from "./components/FileViewerPanel.js";
import { LayerDetail } from "./components/LayerDetail.js";
import { PanelStrip } from "./components/PanelStrip.js";
import { ShortcutSheet } from "./components/ShortcutSheet.js";
import { readPaneSizes, writePaneSizes } from "./layout.js";
import { createRequestGate } from "./latest.js";
import { createLens } from "./lens.js";
import { Resizer } from "./components/Resizer.js";
import { formatMonth, leafName, modKeyLabel } from "./format.js";
import { Overview } from "./components/Overview.js";
import { RepoSwitcher } from "./components/RepoSwitcher.js";
import { StatusBadge } from "./components/StatusBadge.js";
import { StatusPanel } from "./components/StatusPanel.js";
import { StrataMark } from "./components/StrataMark.js";
import { SymbolHeader } from "./components/SymbolHeader.js";
import { Icon } from "./components/Icon.js";
import { ThemeToggle } from "./components/ThemeToggle.js";
import {
  applyTheme,
  readStoredTheme,
  subscribeSystemTheme,
  systemTheme,
} from "./styles/themes.js";

const h = React.createElement;

/** Files per rail page from `/api/files`. */
const RAIL_PAGE_SIZE = 200;
/** Versions per history page. */
const HISTORY_PAGE = 200;

/** @typedef {import("./components/SymbolHeader.js").SymbolView} SymbolView */
/** @typedef {{ symbolId: number, qualifiedName: string, kind: string, path: string, startLine: number, endLine: number }} OpenSymbol */

const PANELS_KEY = "strata.panels";

/**
 * Which side panels are open: the stored choice, or by default both on a wide
 * window and only the files on a narrow one.
 * @returns {{ rail: boolean, side: boolean }}
 */
function readPanels() {
  const wide = typeof window === "undefined" || window.innerWidth >= 1400;
  try {
    const stored = JSON.parse(
      window.localStorage.getItem(PANELS_KEY) ?? "null",
    );
    if (
      stored &&
      typeof stored.rail === "boolean" &&
      typeof stored.side === "boolean"
    )
      return stored;
  } catch {
    // storage unavailable or malformed
  }
  return { rail: true, side: wide };
}

/** @returns {{ repo: string|null, symbol: number|null, view: SymbolView }} */
function readUrl() {
  if (typeof window === "undefined")
    return { repo: null, symbol: null, view: "history" };
  const p = new URLSearchParams(window.location.search);
  const sym = Number(p.get("symbol"));
  const view = /** @type {SymbolView} */ (p.get("view") ?? "history");
  return {
    repo: p.get("repo"),
    symbol: Number.isInteger(sym) && sym > 0 ? sym : null,
    view: ["history", "source", "cochange", "imports"].includes(view)
      ? view
      : "history",
  };
}

/**
 * @param {{ repo: string|null, symbol: number|null, view: SymbolView }} state
 * @param {boolean} push
 */
function writeUrl(state, push) {
  if (typeof window === "undefined") return;
  const p = new URLSearchParams();
  if (state.repo) p.set("repo", state.repo);
  if (state.symbol) p.set("symbol", String(state.symbol));
  if (state.symbol && state.view !== "history") p.set("view", state.view);
  const url = `${window.location.pathname}${p.toString() ? `?${p}` : ""}`;
  if (url === `${window.location.pathname}${window.location.search}`) return;
  if (push) window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

/**
 * The symbol a history page describes, from its newest version.
 * @param {number} symbolId
 * @param {any} page a history page in newest-first order
 * @returns {OpenSymbol|null}
 */
function symbolFromHistory(symbolId, page) {
  const v = page?.versions?.[0];
  if (!v) return null;
  return {
    symbolId,
    qualifiedName: v.qualified_name,
    kind: v.kind ?? page.symbol?.kind ?? "function",
    path: v.path,
    startLine: v.start_line,
    endLine: v.end_line,
  };
}

/**
 * Strata's workspace: a repository overview, and for an open symbol its core
 * sample (history), source, co-change and imports, with suspects alongside.
 * `initialData` renders preloaded data without fetching (used by tests).
 * @param {{ initialData?: any }} props
 */
export function App(props) {
  const initialData = props?.initialData;
  const preloaded = Boolean(initialData);
  const initialUrl = useMemo(() => readUrl(), []);

  const [themeChoice, setThemeChoice] = useState(() => readStoredTheme());
  const [resolvedTheme, setResolvedTheme] = useState(
    /** @returns {'light'|'dark'} */ () =>
      typeof document !== "undefined" &&
      document.documentElement.getAttribute("data-theme") === "light"
        ? "light"
        : "dark",
  );

  const [repos, setRepos] = useState(
    /** @type {any[]} */ (initialData?.repos ?? []),
  );
  const [repoId, setRepoId] = useState(
    /** @type {string|null} */ (initialData?.repoId ?? null),
  );

  const [status, setStatus] = useState(initialData?.status ?? null);
  const [overview, setOverview] = useState(initialData?.overview ?? null);
  const [overviewError, setOverviewError] = useState(
    /** @type {string|null} */ (null),
  );

  const [railFilter, setRailFilter] = useState("");
  const [railFiles, setRailFiles] = useState(
    /** @type {{ items: Array<{ path: string, symbolCount: number }>, nextCursor: string|null }} */ (
      initialData?.railFiles ?? { items: [], nextCursor: null }
    ),
  );
  const [railLoadingMore, setRailLoadingMore] = useState(false);
  const [fileData, setFileData] = useState(initialData?.fileData ?? null);
  const [fileLoading, setFileLoading] = useState(false);
  const [selectedLine, setSelectedLine] = useState(
    /** @type {number|null} */ (null),
  );
  const [lineNotice, setLineNotice] = useState(
    /** @type {string|null} */ (null),
  );

  const [symbol, setSymbol] = useState(
    /** @type {OpenSymbol|null} */ (initialData?.symbol ?? null),
  );
  const [view, setView] = useState(
    /** @type {SymbolView} */ (initialData?.view ?? initialUrl.view),
  );
  const [history, setHistory] = useState(initialData?.history ?? null);
  const [cochange, setCochange] = useState(
    /** @type {any[]} */ (initialData?.cochange ?? []),
  );
  const [suspects, setSuspects] = useState(
    /** @type {any[]} */ (initialData?.suspects ?? []),
  );
  const [selectedVersionId, setSelectedVersionId] = useState(
    /** @type {number|null} */ (initialData?.selectedVersionId ?? null),
  );
  const [compareFromId, setCompareFromId] = useState(
    /** @type {number|null} */ (initialData?.compareFromId ?? null),
  );
  const [compareToId, setCompareToId] = useState(
    /** @type {number|null} */ (initialData?.selectedVersionId ?? null),
  );
  const [diffData, setDiffData] = useState(initialData?.diffData ?? null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [deps, setDeps] = useState(initialData?.deps ?? null);
  const [depsLoading, setDepsLoading] = useState(false);

  // Shared by the timeline and the Life chart: pointer and filters.
  const lens = useMemo(createLens, []);
  const [panels, setPanels] = useState(() => readPanels());
  const togglePanel = useCallback((/** @type {'rail'|'side'} */ which) => {
    setPanels((prev) => {
      const next = { ...prev, [which]: !prev[which] };
      try {
        window.localStorage.setItem(PANELS_KEY, JSON.stringify(next));
      } catch {
        // storage unavailable
      }
      return next;
    });
  }, []);
  // Widths the person dragged the panes to (null: the stylesheet's default).
  const [paneSizes, setPaneSizes] = useState(() => readPaneSizes());
  const bodyRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const historyRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const commitPane = useCallback(
    (
      /** @type {import("./layout.js").PaneId} */ pane,
      /** @type {number|null} */ width,
    ) => {
      setPaneSizes((prev) => {
        const next = { ...prev, [pane]: width };
        writePaneSizes(next);
        return next;
      });
    },
    [],
  );
  /** @param {string} selector */
  const widthOf = (selector) =>
    bodyRef.current?.querySelector(selector)?.getBoundingClientRect().width ??
    0;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  // Replay: step through the versions from the oldest loaded to the newest.
  const [replay, setReplay] = useState({ playing: false, speed: 1 });
  // How the diff panel shows a change; Typing plays it as editing.
  const [diffMode, setDiffMode] = useState(
    /** @returns {'diff'|'typing'} */ () => {
      try {
        return window.localStorage.getItem("strata.diffMode") === "typing"
          ? "typing"
          : "diff";
      } catch {
        return "diff";
      }
    },
  );
  const [typingDoneFor, setTypingDoneFor] = useState(
    /** @type {number|null} */ (null),
  );
  const replayToggleRef = useRef(() => {});
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [toast, setToast] = useState(
    /** @type {{ kind: 'error'|'info', text: string }|null} */ (null),
  );
  const [busy, setBusy] = useState(false);
  // One gate per loader: a response that is no longer current belongs to an
  // earlier selection and is dropped.
  const symbolGate = useRef(createRequestGate()).current;
  const diffGate = useRef(createRequestGate()).current;
  const fileGate = useRef(createRequestGate()).current;
  const railGate = useRef(createRequestGate()).current;

  const fail = useCallback((/** @type {unknown} */ err) => {
    setToast({
      kind: "error",
      text: err instanceof Error ? err.message : String(err),
    });
  }, []);

  // Theme.
  useEffect(() => {
    setResolvedTheme(applyTheme(themeChoice));
    return subscribeSystemTheme((next) => setResolvedTheme(next));
  }, [themeChoice]);

  useEffect(() => {
    if (!toast) return undefined;
    const t = setTimeout(
      () => setToast(null),
      toast.kind === "error" ? 7000 : 2500,
    );
    return () => clearTimeout(t);
  }, [toast]);

  // Keyboard: Ctrl/Cmd-K search, Escape closes overlays.
  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onKeyDown = (/** @type {KeyboardEvent} */ e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === "Escape") {
        setDrawerOpen(false);
        setSheetOpen(false);
      } else if (
        ["[", "]", "p", "?"].includes(e.key) &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        // Not while typing in a field.
        const t = /** @type {HTMLElement|null} */ (e.target);
        if (
          t &&
          (t.isContentEditable ||
            ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))
        )
          return;
        e.preventDefault();
        if (e.key === "p") replayToggleRef.current();
        else if (e.key === "?") setSheetOpen((v) => !v);
        else togglePanel(e.key === "[" ? "rail" : "side");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const resetSymbol = () => {
    symbolGate.invalidate();
    diffGate.invalidate();
    setBusy(false);
    setDiffLoading(false);
    setSymbol(null);
    setHistory(null);
    setCochange([]);
    setSuspects([]);
    setSelectedVersionId(null);
    setCompareFromId(null);
    setCompareToId(null);
    setDiffData(null);
    setDeps(null);
  };

  const loadFile = useCallback(
    async (/** @type {string} */ path) => {
      const isCurrent = fileGate.next();
      setFileLoading(true);
      setLineNotice(null);
      try {
        const data = await fetchFileContent(path);
        if (isCurrent()) setFileData(data);
      } catch (err) {
        if (isCurrent()) fail(err);
      } finally {
        if (isCurrent()) setFileLoading(false);
      }
    },
    [fail],
  );

  const showDiff = useCallback(
    async (
      /** @type {number} */ symbolId,
      /** @type {number} */ toId,
      /** @type {number|null} */ fromId,
    ) => {
      const isCurrent = diffGate.next();
      setCompareFromId(fromId);
      setCompareToId(toId);
      setSelectedVersionId(toId);
      setDiffLoading(true);
      try {
        const data = await fetchSymbolDiff(symbolId, toId, fromId);
        if (isCurrent()) setDiffData(data);
      } catch (err) {
        if (isCurrent()) fail(err);
      } finally {
        if (isCurrent()) setDiffLoading(false);
      }
    },
    [fail],
  );

  // Open a symbol: its newest history page, co-change partners and suspects,
  // with the newest version selected.
  const openSymbolById = useCallback(
    async (
      /** @type {number} */ symbolId,
      /** @type {{ page?: any, push?: boolean, keepView?: boolean }} */ opts = {},
    ) => {
      const isCurrent = symbolGate.next();
      setBusy(true);
      try {
        const [page, co, sus] = await Promise.all([
          opts.page ??
            fetchSymbolHistory(symbolId, {
              limit: HISTORY_PAGE,
              order: "desc",
            }),
          fetchCochange(symbolId, 150),
          fetchSuspects(symbolId, 50),
        ]);
        if (!isCurrent()) return;
        const sym = symbolFromHistory(symbolId, page);
        if (!sym) throw new Error(`Symbol #${symbolId} has no versions`);
        const versions = [...(page.versions ?? [])].reverse();
        // A different symbol starts at the top of the page.
        if (
          typeof document !== "undefined" &&
          sym.symbolId !== symbol?.symbolId
        ) {
          document.getElementById("stage")?.scrollTo({ top: 0 });
        }
        setSymbol(sym);
        setHistory({ ...page, versions });
        setCochange(co.items ?? []);
        setSuspects(sus.suspects ?? []);
        setDeps(null);
        if (!opts.keepView) setView("history");
        writeUrl(
          {
            repo: repoId,
            symbol: symbolId,
            view: opts.keepView ? view : "history",
          },
          opts.push !== false,
        );
        if (!fileData || fileData.path !== sym.path) void loadFile(sym.path);
        const latest = versions[versions.length - 1];
        const prev =
          versions.length >= 2 ? versions[versions.length - 2] : null;
        if (latest) await showDiff(symbolId, latest.id, prev ? prev.id : 0);
      } catch (err) {
        if (isCurrent()) fail(err);
      } finally {
        if (isCurrent()) setBusy(false);
      }
    },
    [repoId, view, fileData, symbol, loadFile, showDiff, fail],
  );

  // Open the symbol enclosing a line.
  const openSymbolAt = useCallback(
    async (
      /** @type {string} */ path,
      /** @type {number} */ line,
      /** @type {{ fromSource?: boolean }} */ opts = {},
    ) => {
      setSelectedLine(line);
      setLineNotice(null);
      try {
        const resolved = await resolveSymbol(path, line);
        await openSymbolById(resolved.symbol.symbolId, {
          keepView: opts.fromSource,
        });
      } catch (err) {
        if (opts.fromSource)
          setLineNotice(
            `Line ${line} of ${path} is not inside an indexed symbol.`,
          );
        else fail(err);
      }
    },
    [openSymbolById, fail],
  );

  // Repositories, then the chosen one's data.
  useEffect(() => {
    if (preloaded) return;
    let active = true;
    fetchRepos()
      .then((/** @type {any} */ list) => {
        if (!active) return;
        const all = list.repos ?? [];
        setRepos(all);
        const wanted = all.find(
          (/** @type {any} */ r) => r.id === initialUrl.repo && r.available,
        );
        const fallback =
          all.find(
            (/** @type {any} */ r) =>
              r.id === list.defaultRepoId && r.available,
          ) ?? all.find((/** @type {any} */ r) => r.available);
        setRepoId((wanted ?? fallback)?.id ?? null);
      })
      .catch(fail);
    return () => {
      active = false;
    };
  }, [preloaded]);

  useEffect(() => {
    if (preloaded || !repoId) return;
    setApiRepo(repoId);
    let active = true;
    setOverview(null);
    setOverviewError(null);
    fileGate.invalidate();
    setFileLoading(false);
    setFileData(null);
    resetSymbol();
    const fromUrl = initialUrl.repo === repoId ? initialUrl.symbol : null;
    writeUrl({ repo: repoId, symbol: fromUrl, view: initialUrl.view }, false);
    fetchStatus()
      .then((st) => active && setStatus(st))
      .catch(fail);
    // The server computes the overview off its main thread and answers
    // `pending` until it is ready; ask again until then.
    /** @type {ReturnType<typeof setTimeout>|undefined} */
    let overviewRetry;
    const loadOverview = () =>
      fetchOverview()
        .then((ov) => {
          if (!active) return;
          if (ov?.pending) overviewRetry = setTimeout(loadOverview, 500);
          else setOverview(ov);
        })
        .catch(
          (err) =>
            active &&
            setOverviewError(err instanceof Error ? err.message : String(err)),
        );
    void loadOverview();
    if (fromUrl) void openSymbolById(fromUrl, { push: false, keepView: true });
    return () => {
      active = false;
      clearTimeout(overviewRetry);
    };
  }, [repoId, preloaded]);

  // Browser back/forward.
  useEffect(() => {
    if (preloaded || typeof window === "undefined") return undefined;
    const onPop = () => {
      const u = readUrl();
      if (u.repo && u.repo !== repoId) {
        setRepoId(u.repo);
        return;
      }
      setView(u.view);
      if (u.symbol && u.symbol !== symbol?.symbolId)
        void openSymbolById(u.symbol, { push: false, keepView: true });
      else if (!u.symbol) resetSymbol();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [repoId, symbol, openSymbolById, preloaded]);

  // The rail pages through `/api/files`, filtered on the server; typing waits
  // briefly so each keystroke does not start a query.
  useEffect(() => {
    if (preloaded || !repoId) return undefined;
    let active = true;
    // A pending "load more" belongs to the previous filter or repository.
    railGate.invalidate();
    const timer = setTimeout(() => {
      fetchFiles(railFilter, 0, RAIL_PAGE_SIZE)
        .then(
          (page) =>
            active &&
            setRailFiles({
              items: page.items ?? [],
              nextCursor: page.nextCursor ?? null,
            }),
        )
        .catch((err) => active && fail(err));
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [railFilter, repoId, preloaded]);

  const loadMoreFiles = async () => {
    if (!railFiles.nextCursor) return;
    const isCurrent = railGate.peek();
    setRailLoadingMore(true);
    try {
      const page = await fetchFiles(
        railFilter,
        railFiles.nextCursor,
        RAIL_PAGE_SIZE,
      );
      if (!isCurrent()) return;
      setRailFiles((prev) => ({
        items: [...prev.items, ...(page.items ?? [])],
        nextCursor: page.nextCursor ?? null,
      }));
    } catch (err) {
      fail(err);
    } finally {
      setRailLoadingMore(false);
    }
  };

  const loadOlderVersions = async () => {
    if (!symbol || !history?.hasMore || !history.nextCursor || loadingOlder)
      return null;
    // Another symbol opened meanwhile (or this one reloaded): the page is not
    // a continuation of the history now shown.
    const isCurrent = symbolGate.peek();
    setLoadingOlder(true);
    try {
      const page = await fetchSymbolHistory(symbol.symbolId, {
        cursor: history.nextCursor,
        limit: HISTORY_PAGE,
        order: "desc",
      });
      if (!isCurrent()) return null;
      /** @type {any} */
      let merged = null;
      setHistory((/** @type {any} */ prev) => {
        if (!prev) return prev;
        const seen = new Set(
          (prev.edges ?? []).map(
            (/** @type {any} */ e) =>
              `${e.from_version}:${e.to_version}:${e.type}`,
          ),
        );
        merged = {
          ...prev,
          versions: [...[...(page.versions ?? [])].reverse(), ...prev.versions],
          edges: [
            ...(prev.edges ?? []),
            ...(page.edges ?? []).filter(
              (/** @type {any} */ e) =>
                !seen.has(`${e.from_version}:${e.to_version}:${e.type}`),
            ),
          ],
          nextCursor: page.nextCursor,
          hasMore: page.hasMore,
          partial: Boolean(prev.partial || page.partial),
        };
        return merged;
      });
      return merged;
    } catch (err) {
      if (isCurrent()) fail(err);
      return null;
    } finally {
      setLoadingOlder(false);
    }
  };

  const versions = /** @type {any[]} */ (history?.versions ?? []);
  const selectedVersion =
    versions.find((v) => v.id === selectedVersionId) ?? null;

  const selectVersion = (/** @type {number} */ id) => {
    if (!symbol) return;
    const idx = versions.findIndex((v) => v.id === id);
    void showDiff(symbol.symbolId, id, idx > 0 ? versions[idx - 1].id : 0);
  };

  const replayIndex = versions.findIndex((v) => v.id === selectedVersionId);
  const toggleReplay = () => {
    if (!symbol || versions.length < 2) return;
    if (replay.playing) {
      setReplay((r) => ({ ...r, playing: false }));
      return;
    }
    setView("history");
    // Focus: scroll the name and statistics away so the core and the diff
    // fill the window, but keep the Life chart, which grows as it plays.
    if (typeof document !== "undefined") {
      const stage = document.getElementById("stage");
      const life = document.querySelector(".sym-head .life");
      const head = document.querySelector(".sym-head");
      if (stage) {
        const top = life
          ? stage.scrollTop +
            life.getBoundingClientRect().top -
            stage.getBoundingClientRect().top -
            12
          : (/** @type {HTMLElement|null} */ (head)?.offsetHeight ?? 0);
        stage.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      }
    }
    // From the newest version, start again at the oldest.
    if (replayIndex < 0 || replayIndex === versions.length - 1) {
      selectVersion(versions[0].id);
    }
    setReplay((r) => ({ ...r, playing: true }));
  };
  replayToggleRef.current = toggleReplay;

  // One step per beat; stops at the newest version. In Typing mode the step
  // waits for the typing of the current version to finish, then holds a moment.
  useEffect(() => {
    if (!replay.playing || !symbol) return undefined;
    if (diffMode === "typing" && typingDoneFor !== selectedVersionId)
      return undefined;
    const t = setTimeout(
      () => {
        const next = replayIndex + 1;
        if (next >= versions.length) {
          setReplay((r) => ({ ...r, playing: false }));
          return;
        }
        selectVersion(versions[next].id);
      },
      (diffMode === "typing" ? 900 : 1500) / replay.speed,
    );
    return () => clearTimeout(t);
  }, [
    replay.playing,
    replay.speed,
    selectedVersionId,
    versions,
    symbol,
    diffMode,
    typingDoneFor,
  ]);

  // A different symbol, view or repository stops the replay.
  useEffect(() => {
    setReplay((r) => (r.playing ? { ...r, playing: false } : r));
  }, [symbol?.symbolId, repoId]);

  /** Select the layer a commit made, loading older pages until it is found. */
  const selectCommit = async (/** @type {string} */ oid) => {
    setView("history");
    let list = versions;
    for (let i = 0; i < 20; i += 1) {
      const v = list.find((x) => x.commit_oid === oid);
      if (v) {
        selectVersion(v.id);
        return;
      }
      const merged = await loadOlderVersions();
      if (!merged) break;
      list = merged.versions;
    }
    setToast({
      kind: "info",
      text: "That commit is not in the loaded history.",
    });
  };

  // Imports follow the selected layer through time.
  useEffect(() => {
    if (preloaded || view !== "imports" || !symbol) return undefined;
    let active = true;
    const target = selectedVersion ?? versions[versions.length - 1];
    setDepsLoading(true);
    fetchDependencies(target?.commit_oid, 200, target?.path ?? symbol.path)
      .then(
        (d) =>
          active &&
          setDeps({
            ...d,
            commit: target
              ? { oid: target.commit_oid, authoredAt: target.authored_at }
              : null,
          }),
      )
      .catch((err) => active && fail(err))
      .finally(() => active && setDepsLoading(false));
    return () => {
      active = false;
    };
  }, [view, selectedVersion?.commit_oid, symbol?.symbolId, preloaded]);

  const changeView = (/** @type {SymbolView} */ next) => {
    setView(next);
    writeUrl(
      { repo: repoId, symbol: symbol?.symbolId ?? null, view: next },
      false,
    );
  };

  const backToOverview = () => {
    resetSymbol();
    writeUrl({ repo: repoId, symbol: null, view: "history" }, true);
  };

  const suspectRanks = useMemo(
    () => new Map(suspects.map((s) => [s.commitOid, s.rank])),
    [suspects],
  );
  const edgesByTo = useMemo(() => {
    /** @type {Map<number, any>} */
    const m = new Map();
    for (const e of history?.edges ?? []) {
      const prev = m.get(e.to_version);
      if (!prev || e.score > prev.score) m.set(e.to_version, e);
    }
    return m;
  }, [history]);

  const currentRepo = repos.find((r) => r.id === repoId) ?? null;

  // The tab names what is open.
  useEffect(() => {
    if (typeof document === "undefined") return;
    const repoName = currentRepo?.name;
    document.title = symbol
      ? `${leafName(symbol.qualifiedName)} · ${repoName ?? "Strata"}`
      : repoName
        ? `${repoName} · Strata`
        : "Strata";
  }, [symbol?.symbolId, currentRepo?.name]);
  const symbolScope = Boolean(history);
  const behind = Math.max(
    0,
    .../** @type {number[]} */ (Object.values(status?.stagesBehind ?? {})),
  );
  const paletteSymbols = (overview?.hotSymbols ?? []).map(
    (/** @type {any} */ s) => ({
      symbolId: s.symbolId,
      path: s.path,
      qualifiedName: s.qualifiedName,
      kind: s.kind,
      startLine: s.startLine,
      endLine: s.endLine,
    }),
  );

  let stage;
  if (!symbol) {
    stage = h(Overview, {
      repoName: currentRepo?.name ?? initialData?.repoName ?? "Strata",
      repoPath: currentRepo?.path ?? null,
      data: overview,
      error:
        overviewError ??
        (repos.length > 0 && !repos.some((r) => r.available)
          ? "No indexed repository can be opened."
          : null),
      onOpenSymbol: (path, line) => void openSymbolAt(path, line),
    });
  } else {
    let body;
    if (view === "source") {
      body = h(FileViewerPanel, {
        fileData,
        selectedSymbolId: symbol.symbolId,
        selectedLine,
        lineNotice,
        loading: fileLoading,
        onSelectLine: (p, l) => void openSymbolAt(p, l, { fromSource: true }),
      });
    } else if (view === "cochange") {
      body = h(CochangeGraphPanel, {
        rootSymbol: symbol,
        partners: cochange,
        resolvedTheme,
        onOpenSymbol: (id) => void openSymbolById(id),
      });
    } else if (view === "imports") {
      body = h(DependencyExplorerPanel, {
        path: selectedVersion?.path ?? symbol.path,
        edges: deps?.edges ?? [],
        commit: deps?.commit ?? null,
        loading: depsLoading,
        partial: Boolean(deps?.partial),
        onOpenFile: (p) => {
          setView("source");
          void loadFile(p);
        },
      });
    } else {
      body = h(
        "div",
        {
          className: `history${paneSizes.timeline !== null ? " has-timeline-w" : ""}`,
          ref: historyRef,
          style: /** @type {any} */ (
            paneSizes.timeline !== null
              ? { "--timeline-w": `${paneSizes.timeline}px` }
              : undefined
          ),
        },
        h(Resizer, {
          pane: "timeline",
          label: "Resize the timeline",
          cssVar: "--timeline-w",
          direction: 1,
          value: paneSizes.timeline,
          className: "resizer-timeline",
          getTarget: () => historyRef.current,
          measure: () =>
            historyRef.current?.querySelector(".core")?.getBoundingClientRect()
              .width ?? 0,
          // The change keeps at least 420px (the stylesheet enforces it too).
          room: () =>
            (historyRef.current?.getBoundingClientRect().width ?? 0) - 420,
          onCommit: (w) => commitPane("timeline", w),
        }),
        h(CoreSample, {
          versions,
          totalVersions: history?.totalVersions ?? versions.length,
          hasOlder: Boolean(history?.hasMore),
          loadingOlder,
          onLoadOlder: () => void loadOlderVersions(),
          suspectRanks,
          edgesByTo,
          selectedVersionId,
          onSelectVersion: (id) => {
            setReplay((r) => (r.playing ? { ...r, playing: false } : r));
            selectVersion(id);
          },
          replaying: replay.playing,
          replaySpeed: replay.speed,
          onToggleReplay: toggleReplay,
          onReplaySpeed: (speed) => setReplay((r) => ({ ...r, speed })),
          lens,
        }),
        h(
          "div",
          { className: "history-detail" },
          replay.playing && selectedVersion
            ? h(
                "div",
                { className: "replay-hud", role: "status" },
                h(
                  "span",
                  { className: "replay-hud-date" },
                  formatMonth(selectedVersion.authored_at),
                ),
                h(
                  "span",
                  { className: "replay-hud-step" },
                  h("span", {
                    className: "replay-hud-live",
                    "aria-hidden": "true",
                  }),
                  "Replaying · ",
                  h(
                    "span",
                    { className: "mono" },
                    `${replayIndex + 1} / ${versions.length}`,
                  ),
                ),
                h(
                  "span",
                  { className: "replay-hud-track", "aria-hidden": "true" },
                  h("span", {
                    className: "replay-hud-fill",
                    style: {
                      width: `${((replayIndex + 1) / versions.length) * 100}%`,
                    },
                  }),
                ),
              )
            : null,
          h(LayerDetail, {
            key: selectedVersion?.id ?? "none",
            version: selectedVersion,
            edges: history?.edges ?? [],
            suspectRank: selectedVersion
              ? (suspectRanks.get(selectedVersion.commit_oid) ?? null)
              : null,
            onCopy: () =>
              setToast({ kind: "info", text: "Commit hash copied" }),
          }),
          h(DiffPanel, {
            versions,
            compareFromId,
            compareToId,
            onChangeCompare: (fromId, toId) =>
              void showDiff(symbol.symbolId, toId, fromId),
            diffData,
            loading: diffLoading,
            animate: replay.playing,
            mode: diffMode,
            onMode: (m) => {
              setDiffMode(m);
              try {
                window.localStorage.setItem("strata.diffMode", m);
              } catch {
                // storage unavailable
              }
            },
            speed: replay.speed,
            onTypingDone: (id) => setTypingDoneFor(id),
          }),
        ),
      );
    }
    stage = h(
      "div",
      { className: "symbol-stage" },
      h(SymbolHeader, {
        symbol,
        versions,
        totalVersions: history?.totalVersions ?? versions.length,
        suspectCount: suspects.length,
        partnerCount: cochange.length,
        view,
        onView: changeView,
        onBack: backToOverview,
        life: {
          selectedVersionId,
          compareFromId,
          compareToId,
          suspectRanks,
          edgesByTo,
          hasOlder: Boolean(history?.hasMore),
          endTs: currentRepo?.lastCommitAt ?? null,
          replaying: replay.playing,
          lens,
          // Imports follows the selected version through time, so it stays;
          // Source and Co-change show the indexed HEAD, so the version opens
          // in History.
          onSelect: (id) => {
            setReplay((r) => (r.playing ? { ...r, playing: false } : r));
            if (view === "source" || view === "cochange") changeView("history");
            selectVersion(id);
          },
          onRange: (fromId, toId) => {
            setReplay((r) => (r.playing ? { ...r, playing: false } : r));
            if (view !== "history") changeView("history");
            void showDiff(symbol.symbolId, toId, fromId);
          },
        },
      }),
      body,
    );
  }

  return h(
    "div",
    { className: `app${busy ? " is-busy" : ""}` },
    h("a", { href: "#stage", className: "skip-link" }, "Skip to content"),
    h(
      "header",
      { className: "bar" },
      h(
        "div",
        { className: "bar-left" },
        h(
          "button",
          {
            type: "button",
            className: "brand",
            onClick: backToOverview,
            title: "Repository overview",
          },
          h(StrataMark, { size: 20 }),
          h("span", { className: "brand-word" }, "strata"),
        ),
        h("span", { className: "bar-slash", "aria-hidden": "true" }, "/"),
        h(RepoSwitcher, {
          repos,
          currentId: repoId,
          onSelect: (id) => setRepoId(id),
        }),
      ),
      h(
        "button",
        {
          type: "button",
          className: "bar-search",
          onClick: () => setPaletteOpen(true),
        },
        h(Icon, { name: "search", size: 15 }),
        h("span", { className: "bar-search-text" }, "Search symbols and files"),
        h(
          "span",
          { className: "bar-keys" },
          h("kbd", null, modKeyLabel()),
          h("kbd", null, "K"),
        ),
      ),
      h(
        "div",
        { className: "bar-right" },
        h(StatusBadge, {
          partial: Boolean(
            (symbolScope ? history?.partial : status?.partial) ||
            diffData?.partial,
          ),
          issueCount: symbolScope
            ? (history?.issueCount ?? 0)
            : (status?.issueCount ?? 0),
          issueKinds: symbolScope ? (history?.issueKinds ?? []) : [],
          truncated: Boolean(history?.truncated),
          behind,
          scope: symbolScope ? "symbol" : "index",
          onClick: () => setDrawerOpen(true),
        }),
        h("span", { className: "bar-divider", "aria-hidden": "true" }),
        h(
          "button",
          {
            type: "button",
            className: "icon-btn",
            onClick: () => setSheetOpen(true),
            title: "Keyboard shortcuts (?)",
            "aria-label": "Keyboard shortcuts",
          },
          h(Icon, { name: "keyboard" }),
        ),
        h(ThemeToggle, {
          choice: themeChoice,
          resolved: resolvedTheme,
          onChange: (c) => {
            setThemeChoice(c);
            setResolvedTheme(c === "system" ? systemTheme() : c);
          },
        }),
      ),
      h("div", { className: "bar-progress", "aria-hidden": "true" }),
    ),
    h(
      "div",
      {
        ref: bodyRef,
        style: /** @type {any} */ ({
          ...(paneSizes.rail !== null && { "--rail-w": `${paneSizes.rail}px` }),
          ...(paneSizes.side !== null && { "--side-w": `${paneSizes.side}px` }),
        }),
        className: [
          "body",
          panels.rail ? "rail-open" : "rail-closed",
          symbol ? `has-side ${panels.side ? "side-open" : "side-closed"}` : "",
        ].join(" "),
      },
      !panels.rail
        ? h(PanelStrip, {
            side: "left",
            label: "Files",
            detail: fileData?.path ? fileData.path.split("/").pop() : null,
            shortcut: "[",
            onOpen: () => togglePanel("rail"),
          })
        : h(FileRail, {
            onCollapse: () => togglePanel("rail"),
            // The open file stays reachable even when it is not on the loaded page.
            files:
              fileData && !railFiles.items.some((f) => f.path === fileData.path)
                ? [
                    {
                      path: fileData.path,
                      symbolCount: fileData.symbols?.length ?? 0,
                    },
                    ...railFiles.items,
                  ]
                : railFiles.items,
            hasMore: Boolean(railFiles.nextCursor),
            loadingMore: railLoadingMore,
            filter: railFilter,
            openPath: fileData?.path ?? null,
            openSymbols: fileData?.symbols ?? [],
            selectedSymbolId: symbol?.symbolId ?? null,
            onFilterChange: setRailFilter,
            onOpenFile: (path) => {
              if (fileData?.path === path) {
                setFileData(null);
                return;
              }
              void loadFile(path);
            },
            onSelectSymbol: (path, line) => void openSymbolAt(path, line),
            onLoadMore: () => void loadMoreFiles(),
          }),
      panels.rail
        ? h(Resizer, {
            pane: "rail",
            label: "Resize the files panel",
            cssVar: "--rail-w",
            direction: 1,
            value: paneSizes.rail,
            className: "resizer-rail",
            getTarget: () => bodyRef.current,
            measure: () => widthOf(":scope > .rail"),
            // The stage keeps at least 480px.
            room: () =>
              (bodyRef.current?.getBoundingClientRect().width ?? 0) -
              widthOf(":scope > .side, :scope > .strip-right") -
              480,
            onCommit: (w) => commitPane("rail", w),
          })
        : null,
      h("main", { id: "stage", className: "stage" }, stage),
      symbol && panels.side
        ? h(Resizer, {
            pane: "side",
            label: "Resize the suspects panel",
            cssVar: "--side-w",
            direction: -1,
            value: paneSizes.side,
            className: "resizer-side",
            getTarget: () => bodyRef.current,
            measure: () => widthOf(":scope > .side"),
            room: () =>
              (bodyRef.current?.getBoundingClientRect().width ?? 0) -
              widthOf(":scope > .rail, :scope > .strip-left") -
              480,
            onCommit: (w) => commitPane("side", w),
          })
        : null,
      symbol && !panels.side
        ? h(PanelStrip, {
            side: "right",
            label: "Suspects",
            detail: String(suspects.length),
            alert: suspects.length > 0,
            shortcut: "]",
            onOpen: () => togglePanel("side"),
          })
        : symbol
          ? h(EvidencePanel, {
              onCollapse: () => togglePanel("side"),
              suspects,
              refactors: history?.refactors ?? [],
              selectedOid: selectedVersion?.commit_oid ?? null,
              onSelectCommit: (oid) => void selectCommit(oid),
            })
          : null,
    ),
    sheetOpen ? h(ShortcutSheet, { onClose: () => setSheetOpen(false) }) : null,
    h(CommandPalette, {
      open: paletteOpen,
      onClose: () => setPaletteOpen(false),
      symbols: paletteSymbols,
      onSelectSymbol: (s) => void openSymbolAt(s.path, s.startLine),
    }),
    drawerOpen
      ? h(
          "div",
          {
            className: "drawer-backdrop",
            onClick: (/** @type {any} */ e) => {
              if (e.target === e.currentTarget) setDrawerOpen(false);
            },
          },
          h(StatusPanel, { status, onClose: () => setDrawerOpen(false) }),
        )
      : null,
    toast
      ? h(
          "div",
          {
            className: `toast is-${toast.kind}`,
            role: toast.kind === "error" ? "alert" : "status",
          },
          h(Icon, {
            name: toast.kind === "error" ? "alert" : "check",
            size: 15,
            className: "toast-icon",
          }),
          h("span", { className: "toast-text" }, toast.text),
          h(
            "button",
            {
              type: "button",
              className: "icon-btn",
              onClick: () => setToast(null),
              "aria-label": "Dismiss",
            },
            h(Icon, { name: "x", size: 14 }),
          ),
        )
      : null,
  );
}
