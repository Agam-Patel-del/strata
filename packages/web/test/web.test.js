import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  indexRepository,
  indexSymbols,
  openDatabase,
  parseConfig,
} from "../../core/src/index.js";
import { buildLineage } from "../../lineage/src/index.js";
import { analyzeRepository } from "../../analysis/src/index.js";
import { startServer } from "@strata/server";
import { App } from "../src/App.js";
import { FileViewerPanel } from "../src/components/FileViewerPanel.js";
import { EvidencePanel } from "../src/components/EvidencePanel.js";
import {
  CochangeGraphPanel,
  loadCytoscape,
} from "../src/components/CochangeGraphPanel.js";
import { CoreSample, LAYER_HEIGHT } from "../src/components/CoreSample.js";
import { DependencyExplorerPanel } from "../src/components/DependencyExplorerPanel.js";
import { Overview } from "../src/components/Overview.js";
import { PanelStrip } from "../src/components/PanelStrip.js";
import { ShortcutSheet } from "../src/components/ShortcutSheet.js";
import { RepoSwitcher } from "../src/components/RepoSwitcher.js";
import { StatusBadge } from "../src/components/StatusBadge.js";
import { FileRail } from "../src/components/FileRail.js";
import { CommandPalette } from "../src/components/CommandPalette.js";
import { createLatestSearch } from "../src/search.js";
import { createRequestGate } from "../src/latest.js";
import { computeLineDiff } from "../src/diff.js";
import {
  buildCochangeGraphElements,
  buildDependencyGraphElements,
  DEFAULT_GRAPH_NODE_CAP,
  MAX_GRAPH_NODE_CAP,
} from "../src/graph.js";
import { computeVisibleWindow } from "../src/virtualize.js";

/** @type {string[]} */
const tempDirs = [];

/** @param {string} prefix */
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * @param {string} repoDir
 * @param {Record<string, string>} files
 * @param {string} message
 * @param {number} ts
 * @returns {string}
 */
function commitFiles(repoDir, files, message, ts) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repoDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  execFileSync("git", ["add", "-A"], { cwd: repoDir });
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: `${ts} +0000`,
    GIT_COMMITTER_DATE: `${ts} +0000`,
  };
  execFileSync("git", ["commit", "-m", message], { cwd: repoDir, env });
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoDir,
    encoding: "utf8",
  }).trim();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("web UI virtualization, graph caps, and diff", () => {
  it("renders only the rows in view of a 10,000-version timeline", () => {
    computeVisibleWindow(10_000, 280_000, 360, 56, 6);
    const t0 = performance.now();
    const win = computeVisibleWindow(10_000, 280_000, 360, 56, 6);
    expect(performance.now() - t0).toBeLessThan(50);
    expect(win.totalHeight).toBe(560_000);
    expect(win.endIndex - win.startIndex).toBeLessThanOrEqual(20);

    const versions = Array.from({ length: 10_000 }, (_, i) => ({
      id: i + 1,
      commit_oid: `${String(i).padStart(40, "0")}`,
      commit_seq: i + 1,
      path: "src/app.js",
      qualified_name: "run",
      start_line: 1,
      end_line: 5 + (i % 40),
      change_class: i === 0 ? "add" : "behavior",
      author_name: "Dev",
      authored_at: 1_700_000_000 + i * 3600,
      message: `commit ${i + 1}`,
    }));
    const element = React.createElement(CoreSample, {
      versions,
      selectedVersionId: 10_000,
      onSelectVersion: () => {},
      suspectRanks: new Map([[versions[9_999].commit_oid, 1]]),
    });
    renderToStaticMarkup(element);
    const start = performance.now();
    const html = renderToStaticMarkup(element);
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(html).toContain("Symbol Timeline (10000)");
    expect(html).toContain("10000 versions");
    // A 560 px viewport of fixed-height rows plus 6 rows of overscan below.
    const rows = html.match(/class="timeline-row/g) ?? [];
    expect(rows.length).toBeLessThanOrEqual(Math.ceil(560 / LAYER_HEIGHT) + 6);
    // Newest on top: the first row is the last version, and it is a suspect.
    expect(html.indexOf("commit 10000")).toBeLessThan(
      html.indexOf("commit 9999"),
    );
    expect(html).toContain('class="layer-suspect">1<');
    expect(html).toContain("is-selected");
  });

  it("enforces co-change and dependency graph node caps with hasMore indicators", () => {
    const partners = Array.from({ length: 500 }, (_, i) => ({
      symbolId: i + 2,
      path: `src/f${i}.js`,
      qualifiedName: `fn${i}`,
      kind: "function",
      support: 5,
      confidence: 0.8,
      reverseConfidence: 0.7,
      weight: 4,
    }));
    const coDefault = buildCochangeGraphElements(
      { symbolId: 1, qualifiedName: "rootFn", path: "src/root.js" },
      partners,
    );
    expect(coDefault.renderedNodes).toBe(DEFAULT_GRAPH_NODE_CAP);
    expect(coDefault.hasMore).toBe(true);
    expect(coDefault.hiddenCount).toBe(500 - (DEFAULT_GRAPH_NODE_CAP - 1));
    const coMax = buildCochangeGraphElements(
      { symbolId: 1, qualifiedName: "rootFn", path: "src/root.js" },
      partners,
      10_000,
    );
    expect(coMax.renderedNodes).toBe(MAX_GRAPH_NODE_CAP);

    const nodes = Array.from({ length: 300 }, (_, i) => `src/m${i}.js`);
    const edges = Array.from({ length: 299 }, (_, i) => ({
      from: `src/m${i}.js`,
      to: `src/m${i + 1}.js`,
    }));
    const depGraph = buildDependencyGraphElements(nodes, edges);
    expect(depGraph.renderedNodes).toBe(DEFAULT_GRAPH_NODE_CAP);
    expect(depGraph.hasMore).toBe(true);
  });

  it("loads the graph library only when a co-change graph is drawn", async () => {
    const root = { symbolId: 1, qualifiedName: "rootFn", path: "src/root.js" };
    const partners = [
      {
        symbolId: 2,
        path: "src/b.js",
        qualifiedName: "partner",
        kind: "function",
        support: 4,
        confidence: 0.8,
        reverseConfidence: 0.6,
        weight: 3,
      },
    ];
    const render = (/** @type {typeof partners} */ list) =>
      renderToStaticMarkup(
        React.createElement(CochangeGraphPanel, {
          rootSymbol: root,
          partners: list,
        }),
      );
    // Before the library has loaded, the stage says so; the list is there.
    const before = render(partners);
    expect(before).toContain("Loading graph");
    expect(before).toContain("partner");
    // No partners, no graph to wait for.
    expect(render([])).not.toContain("Loading graph");

    const lib = await loadCytoscape();
    expect(typeof lib).toBe("function");
    expect(await loadCytoscape()).toBe(lib);
    expect(render(partners)).not.toContain("Loading graph");
  });

  it("marks a suspect that changed the file but not the symbol", () => {
    /** @param {string} oid @param {number} rank @param {string|null} cls @param {string} kind */
    const suspect = (oid, rank, cls, kind) => ({
      commitOid: oid,
      commitSeq: 10 - rank,
      authorName: "A",
      authoredAt: 1_700_000_000,
      message: `commit ${oid}`,
      changeClass: cls,
      score: 1 / rank,
      rank,
      evidence: [{ kind, weight: 1 / rank, detail: "d" }],
    });
    const html = renderToStaticMarkup(
      React.createElement(EvidencePanel, {
        suspects: [
          suspect("a".repeat(40), 1, "behavior", "behavior_change"),
          suspect("b".repeat(40), 2, null, "same_file_change"),
        ],
      }),
    );
    expect(html).toContain("Same file");
    expect(html).not.toContain("Unclassified");
    expect(html).toContain("This commit changed the file, not this symbol");
    expect(html).toContain("Show this version in the timeline");
    expect(html).toContain("ev-same_file_change");
  });

  it("caps each side of a file's import neighborhood", () => {
    const importers = Array.from({ length: 30 }, (_, i) => ({
      from: `src/user${String(i).padStart(2, "0")}.js`,
      to: "src/core.js",
    }));
    const html = renderToStaticMarkup(
      React.createElement(DependencyExplorerPanel, {
        path: "src/core.js",
        edges: [...importers, { from: "src/core.js", to: "src/util.js" }],
        commit: null,
      }),
    );
    expect(html).toContain("Imported by · 30");
    expect(html).toContain("Imports · 1");
    expect(html).toContain("and 12 more");
    expect(html).toContain("util.js");
    expect(html).not.toContain("user29.js");
  });

  it("computes symbol-only line diffs accurately", () => {
    const diff = computeLineDiff(
      "function ok(x) {\n  return x + 1;\n}",
      "function ok(x) {\n  return x + 2;\n}",
    );
    expect(diff.map((d) => `${d.kind}:${d.text}`)).toEqual([
      "context:function ok(x) {",
      "remove:  return x + 1;",
      "add:  return x + 2;",
      "context:}",
    ]);
  });

  it("lists files with the open one expanded to its symbols, and offers the next page", () => {
    /** @param {Partial<Parameters<typeof FileRail>[0]>} over */
    const render = (over) =>
      renderToStaticMarkup(
        React.createElement(FileRail, {
          files: [
            { path: "src/a.js", symbolCount: 2 },
            { path: "src/b.js", symbolCount: 1 },
          ],
          hasMore: true,
          loadingMore: false,
          filter: "",
          openPath: "src/b.js",
          openSymbols: [
            {
              symbolId: 7,
              qualifiedName: "Beta.prototype.run",
              kind: "function",
              startLine: 3,
            },
          ],
          selectedSymbolId: 7,
          onFilterChange: () => {},
          onOpenFile: () => {},
          onSelectSymbol: () => {},
          onLoadMore: () => {},
          ...over,
        }),
      );
    const html = render({});
    expect(html).toContain("a.js");
    expect(html).toContain("b.js");
    // Only the open file lists its symbols, by their leaf name.
    expect(html.match(/class="rail-item[ "]/g)?.length).toBe(1);
    expect(html).toContain(">run<");
    expect(html).toContain("rail-item selected");
    expect(html).toContain("Load more files");
    expect(render({ hasMore: false })).not.toContain("Load more files");
    expect(render({ files: [], filter: "zzz" })).toContain(
      "No indexed files match.",
    );
  });

  it("says when data is partial and why", () => {
    const okHtml = renderToStaticMarkup(
      React.createElement(StatusBadge, { partial: false, issueCount: 0 }),
    );
    expect(okHtml).toContain("Complete index");

    const partialHtml = renderToStaticMarkup(
      React.createElement(StatusBadge, {
        partial: true,
        issueCount: 3,
        truncated: true,
      }),
    );
    expect(partialHtml).toContain("Partial data");
    expect(partialHtml).toContain("3 index issue(s)");
    expect(partialHtml).toContain("truncated");

    const symbolHtml = renderToStaticMarkup(
      React.createElement(StatusBadge, {
        partial: true,
        issueCount: 2,
        issueKinds: [{ kind: "skipped_commit_stale_state", count: 2 }],
        behind: 40,
        scope: "symbol",
      }),
    );
    expect(symbolHtml).toContain("2 issue(s) in this history");
    expect(symbolHtml).toContain("analysis 40 commit(s) behind");
    expect(symbolHtml).toContain("skipped_commit_stale_state: 2");

    const behindOnly = renderToStaticMarkup(
      React.createElement(StatusBadge, { partial: false, behind: 3 }),
    );
    expect(behindOnly).toContain("Partial data (analysis 3 commit(s) behind)");
    expect(
      renderToStaticMarkup(
        React.createElement(StatusBadge, { partial: false, scope: "symbol" }),
      ),
    ).toContain("Complete history");
  });

  it("collapses side panels to strips that name the panel and its shortcut", () => {
    const strip = renderToStaticMarkup(
      React.createElement(PanelStrip, {
        side: "right",
        label: "Suspects",
        detail: "12",
        alert: true,
        shortcut: "]",
        onOpen: () => {},
      }),
    );
    expect(strip).toContain("Suspects");
    expect(strip).toContain("12");
    expect(strip).toContain("strip-alert");
    expect(strip).toContain('aria-label="Show suspects"');
    expect(strip).toContain("]</kbd>");

    const rail = renderToStaticMarkup(
      React.createElement(FileRail, {
        files: [],
        hasMore: false,
        loadingMore: false,
        filter: "",
        openPath: null,
        openSymbols: [],
        selectedSymbolId: null,
        onFilterChange: () => {},
        onOpenFile: () => {},
        onSelectSymbol: () => {},
        onLoadMore: () => {},
        onCollapse: () => {},
      }),
    );
    expect(rail).toContain('aria-label="Hide files"');
  });

  it("offers replay with speeds once a history has two versions, and lists every shortcut", () => {
    /** @param {number} n @param {boolean} replaying */
    const render = (n, replaying) =>
      renderToStaticMarkup(
        React.createElement(CoreSample, {
          versions: Array.from({ length: n }, (_, i) => ({
            id: i + 1,
            commit_oid: String(i).padStart(40, "0"),
            commit_seq: i + 1,
            path: "a.js",
            qualified_name: "f",
            start_line: 1,
            end_line: 3,
            change_class: i === 0 ? "add" : "behavior",
          })),
          selectedVersionId: 1,
          onSelectVersion: () => {},
          replaying,
          replaySpeed: 2,
          onToggleReplay: () => {},
          onReplaySpeed: () => {},
        }),
      );
    expect(render(1, false)).not.toContain("replay-btn");
    const idle = render(3, false);
    expect(idle).toContain(">Replay<");
    expect(idle).toContain('aria-pressed="true">2×<');
    const playing = render(3, true);
    expect(playing).toContain(">Pause<");
    expect(playing).toContain("replay is-playing");

    const sheet = renderToStaticMarkup(
      React.createElement(ShortcutSheet, { onClose: () => {} }),
    );
    for (const text of [
      "Ctrl",
      "Replay the symbol",
      "Show or hide the files",
      "Esc",
    ]) {
      expect(sheet).toContain(text);
    }
  });

  it("shows the current repository and lists unavailable ones as such", () => {
    const html = renderToStaticMarkup(
      React.createElement(RepoSwitcher, {
        repos: [
          {
            id: "a",
            name: "alpha",
            path: "/w/alpha",
            available: true,
            commitCount: 1200,
          },
          {
            id: "b",
            name: "beta",
            path: "/w/beta",
            available: false,
            error: "Index file not found",
          },
        ],
        currentId: "a",
        onSelect: () => {},
      }),
    );
    expect(html).toContain("alpha");
    expect(html).toContain('aria-expanded="false"');
  });

  it("renders a repository overview, and a symbol's history, diff, evidence and suspects from live API data", async () => {
    const repoDir = makeTempDir("strata-web-repo-");
    const dbDir = makeTempDir("strata-web-db-");
    const dbPath = join(dbDir, "index.db");

    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Web Test"], { cwd: repoDir });
    execFileSync("git", ["config", "user.email", "web@example.com"], {
      cwd: repoDir,
    });

    const t0 = 1_740_000_000;
    commitFiles(
      repoDir,
      {
        "src/calc.js":
          "import { tax } from './tax.js';\nexport function total(x) {\n  return x + 1;\n}\n",
        "src/tax.js": "export function tax(x) {\n  return x * 0.1;\n}\n",
      },
      "feat: init",
      t0,
    );
    commitFiles(
      repoDir,
      {
        "src/calc.js":
          "import { tax } from './tax.js';\nexport function total(x) {\n  return x - 1;\n}\n",
        "src/tax.js": "export function tax(x) {\n  return x * 0.2;\n}\n",
      },
      "feat: introduce bug",
      t0 + 3600,
    );
    const fixOid = commitFiles(
      repoDir,
      {
        "src/calc.js":
          "import { tax } from './tax.js';\nexport function total(x) {\n  return x + 2;\n}\n",
        "src/tax.js": "export function tax(x) {\n  return x * 0.25;\n}\n",
      },
      "fix: restore addition (#5)",
      t0 + 7200,
    );

    const config = parseConfig({ cochange: { minSupport: 2 } });
    const rwDb = openDatabase(dbPath);
    try {
      await indexRepository(rwDb, repoDir, config);
      await indexSymbols(rwDb, repoDir, config);
      buildLineage(rwDb, config);
      await analyzeRepository(rwDb, repoDir, config);
    } finally {
      rwDb.close();
    }

    const handle = await startServer({ dbPath, repoPath: repoDir, port: 0 });
    const baseUrl = `http://127.0.0.1:${handle.port}`;
    /** @param {string} path */
    const get = (path) => fetch(`${baseUrl}${path}`).then((r) => r.json());

    try {
      const [repos, status, overview, symRes] = await Promise.all([
        get("/api/repos"),
        get("/api/status"),
        get("/api/overview"),
        get(`/api/symbol?path=${encodeURIComponent("src/calc.js")}&line=3`),
      ]);
      expect(overview.totals.commits).toBe(3);
      expect(overview.months.length).toBeGreaterThan(0);
      expect(
        overview.hotSymbols.map((/** @type {any} */ s) => s.qualifiedName),
      ).toContain("total");

      const overviewHtml = renderToStaticMarkup(
        React.createElement(Overview, {
          repoName: repos.repos[0].name,
          data: overview,
          onOpenSymbol: () => {},
        }),
      );
      expect(overviewHtml).toContain(repos.repos[0].name);
      expect(overviewHtml).toContain("Most reworked");
      expect(overviewHtml).toContain("sediment-plot");
      expect(overviewHtml).toContain("total");

      const symId = symRes.symbol.symbolId;
      const [history, cochange, suspects, deps] = await Promise.all([
        get(`/api/symbol/${symId}/history`),
        get(`/api/symbol/${symId}/cochange`),
        get(`/api/symbol/${symId}/suspects`),
        get(
          `/api/graph/dependencies?commit=${fixOid}&path=${encodeURIComponent("src/calc.js")}`,
        ),
      ]);
      expect(deps.edges).toEqual([
        expect.objectContaining({ from: "src/calc.js", to: "src/tax.js" }),
      ]);
      const latestVersion = history.versions[history.versions.length - 1];
      const diffData = await get(
        `/api/symbol/${symId}/diff?toVersion=${latestVersion.id}`,
      );

      const html = renderToStaticMarkup(
        React.createElement(App, {
          initialData: {
            repos: repos.repos,
            repoId: repos.defaultRepoId,
            status,
            symbol: symRes.symbol,
            history,
            cochange: cochange.items,
            suspects: suspects.suspects,
            selectedVersionId: latestVersion.id,
            diffData,
          },
        }),
      );

      expect(html).toContain("total");
      expect(html).toContain("Timeline");
      expect(html).toContain("Symbol Timeline (3)");
      expect(html).toContain("Symbol-Only Diff");
      expect(html).toContain("tok-keyword");
      expect(html).toContain("return");
      expect(html).toContain("Suspects");
      expect(html).toContain("Ranked by evidence. Not proof of cause.");
      expect(html).toContain("fix: restore addition (#5)");
      expect(html).toContain("From (A)");
      expect(html).toContain("To (B)");
      // One theme toggle names the theme it switches to.
      expect(html).toMatch(/aria-label="Switch to (light|dark) theme"/);
      for (const label of ["History", "Source", "Co-change", "Imports"]) {
        expect(html).toContain(label);
      }

      const fileRes = await get(
        `/api/file?path=${encodeURIComponent("src/calc.js")}`,
      );
      const fileHtml = renderToStaticMarkup(
        React.createElement(FileViewerPanel, {
          fileData: fileRes,
          selectedSymbolId: symId,
          selectedLine: 3,
          lineNotice: null,
          loading: false,
          onSelectLine: () => {},
        }),
      );
      expect(fileHtml).toContain("src/calc.js");
      expect(fileHtml).toContain("code-line-btn");
      expect(fileHtml).toContain("in-selected-symbol");
      expect(fileHtml).not.toContain("partial data");

      // Text cut by the server's read limit, or not read at all, says so.
      /** @param {object} fileData */
      const fileView = (fileData) =>
        renderToStaticMarkup(
          React.createElement(FileViewerPanel, {
            fileData: { ...fileRes, ...fileData },
            selectedSymbolId: null,
            selectedLine: null,
            lineNotice: null,
            loading: false,
            onSelectLine: () => {},
          }),
        );
      expect(fileView({ content: "a\nb", contentIncomplete: true })).toContain(
        "Showing the first 2 lines",
      );
      expect(fileView({ content: null, contentIncomplete: true })).toContain(
        "could not be read in time",
      );
    } finally {
      await handle.close();
    }
  });
});

describe("command palette search", () => {
  /** @returns {{ promise: Promise<any>, resolve: (v: any) => void, reject: (e: any) => void }} */
  function deferred() {
    /** @type {(v: any) => void} */
    let resolve = () => {};
    /** @type {(e: any) => void} */
    let reject = () => {};
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it("waits for a pause in typing and queries once with the last text", async () => {
    vi.useFakeTimers();
    try {
      /** @type {string[]} */
      const calls = [];
      /** @type {Array<[string, any]>} */
      const results = [];
      const searcher = createLatestSearch({
        search: async (q) => {
          calls.push(q);
          return { items: [q] };
        },
        onResult: (q, r) => results.push([q, r]),
        onError: () => {},
        delayMs: 150,
      });
      searcher.update("p");
      await vi.advanceTimersByTimeAsync(100);
      searcher.update("pa");
      await vi.advanceTimersByTimeAsync(100);
      searcher.update("par");
      expect(calls).toEqual([]);
      await vi.advanceTimersByTimeAsync(150);
      expect(calls).toEqual(["par"]);
      expect(results).toEqual([["par", { items: ["par"] }]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops a response or error that arrives after a newer query", async () => {
    vi.useFakeTimers();
    try {
      /** @type {Map<string, ReturnType<typeof deferred>>} */
      const pending = new Map();
      /** @type {string[]} */
      const shown = [];
      /** @type {unknown[]} */
      const errors = [];
      const searcher = createLatestSearch({
        search: (q) => {
          const d = deferred();
          pending.set(q, d);
          return d.promise;
        },
        onResult: (q) => shown.push(q),
        onError: (err) => errors.push(err),
        delayMs: 10,
      });
      searcher.update("old");
      await vi.advanceTimersByTimeAsync(10);
      searcher.update("new");
      await vi.advanceTimersByTimeAsync(10);
      pending.get("new")?.resolve({});
      await vi.advanceTimersByTimeAsync(0);
      pending.get("old")?.resolve({});
      await vi.advanceTimersByTimeAsync(0);
      expect(shown).toEqual(["new"]);

      searcher.update("failing");
      await vi.advanceTimersByTimeAsync(10);
      searcher.cancel();
      pending.get("failing")?.reject(new Error("late"));
      await vi.advanceTimersByTimeAsync(0);
      expect(errors).toEqual([]);
      expect(shown).toEqual(["new"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("request gate", () => {
  it("keeps only the latest request current, and lets a continuation follow it", () => {
    const gate = createRequestGate();
    const first = gate.next();
    expect(first()).toBe(true);
    // A further page of the same history continues the current request.
    const morePages = gate.peek();
    expect(morePages()).toBe(true);
    // Another symbol opens: the first answer and its pages are stale.
    const second = gate.next();
    expect(first()).toBe(false);
    expect(morePages()).toBe(false);
    expect(second()).toBe(true);
    // Back to the overview: nothing outstanding is current.
    gate.invalidate();
    expect(second()).toBe(false);
    expect(gate.peek()()).toBe(true);
  });
});

describe("command palette rendering", () => {
  it("lists the given symbols for an empty query and renders nothing when closed", () => {
    const symbols = Array.from({ length: 40 }, (_, i) => ({
      symbolId: i + 1,
      path: `src/f${i}.js`,
      qualifiedName: `fn${i}`,
      kind: "function",
      startLine: 1,
      endLine: 2,
    }));
    const search = vi.fn(async () => ({ items: [] }));
    const html = renderToStaticMarkup(
      React.createElement(CommandPalette, {
        open: true,
        onClose: () => {},
        symbols,
        onSelectSymbol: () => {},
        search,
      }),
    );
    expect(html).toContain('class="palette-name">fn0<');
    expect(html).toContain('class="palette-name">fn29<');
    expect(html).toContain("f29.js");
    expect(html).not.toContain('class="palette-name">fn30<');
    expect(search).not.toHaveBeenCalled();

    const closed = renderToStaticMarkup(
      React.createElement(CommandPalette, {
        open: false,
        onClose: () => {},
        symbols,
        onSelectSymbol: () => {},
        search,
      }),
    );
    expect(closed).toBe("");
  });
});
