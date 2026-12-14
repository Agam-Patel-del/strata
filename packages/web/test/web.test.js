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
import { TimelinePanel } from "../src/components/TimelinePanel.js";
import { StatusBadge } from "../src/components/StatusBadge.js";
import { FileRail } from "../src/components/FileRail.js";
import { CommandPalette } from "../src/components/CommandPalette.js";
import { createLatestSearch } from "../src/search.js";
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
  it("virtualizes 10,000-commit histories cleanly in constant window size", () => {
    // Virtualization is asserted by the row counts below; the clock limits only catch
    // gross regressions (e.g. rendering every row), after a warm-up, with headroom for
    // slow CI runners.
    computeVisibleWindow(10_000, 280_000, 360, 56, 6);
    const t0 = performance.now();
    const win = computeVisibleWindow(10_000, 280_000, 360, 56, 6);
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(50);
    expect(win.totalHeight).toBe(560_000);
    expect(win.endIndex - win.startIndex).toBeLessThanOrEqual(20);

    const versions = Array.from({ length: 10_000 }, (_, i) => ({
      id: i + 1,
      commit_oid: `${String(i).padStart(40, "0")}`,
      commit_seq: i + 1,
      path: "src/app.js",
      qualified_name: "run",
      start_line: 1,
      end_line: 5,
      change_class: i === 0 ? "add" : "behavior",
      author_name: "Dev",
      authored_at: 1_700_000_000 + i,
      message: `commit ${i + 1}`,
    }));

    const timeline = React.createElement(TimelinePanel, {
      versions,
      selectedVersionId: 1,
      onSelectVersion: () => {},
    });
    renderToStaticMarkup(timeline);
    const renderStart = performance.now();
    const html = renderToStaticMarkup(
      React.createElement(TimelinePanel, {
        versions,
        selectedVersionId: 1,
        onSelectVersion: () => {},
      }),
    );
    const renderElapsed = performance.now() - renderStart;

    expect(renderElapsed).toBeLessThan(1_000);
    expect(html).toContain("Symbol Timeline (10000)");
    const renderedButtons = html.match(/class="timeline-row/g) ?? [];
    expect(renderedButtons.length).toBeLessThanOrEqual(20);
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
              qualifiedName: "beta",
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
    expect(html).toContain("src/a.js");
    expect(html).toContain("src/b.js");
    // Only the open file lists its symbols.
    expect(html.match(/rail-item /g)?.length).toBe(1);
    expect(html).toContain("beta");
    expect(html).toContain("rail-item selected");
    expect(html).toContain("Load more files");
    expect(render({ hasMore: false })).not.toContain("Load more files");
    expect(render({ files: [], filter: "zzz" })).toContain(
      "No indexed files match.",
    );
  });

  it("renders partial-data badge when partial or index issues are present", () => {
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

  it("renders end-to-end symbol history, diff, evidence, suspects, and graphs from live API data", async () => {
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
        "src/calc.js": "export function total(x) {\n  return x + 1;\n}\n",
        "src/tax.js": "export function tax(x) {\n  return x * 0.1;\n}\n",
      },
      "feat: init",
      t0,
    );
    commitFiles(
      repoDir,
      {
        "src/calc.js": "export function total(x) {\n  return x - 1;\n}\n",
        "src/tax.js": "export function tax(x) {\n  return x * 0.2;\n}\n",
      },
      "feat: introduce bug",
      t0 + 3600,
    );
    const fixOid = commitFiles(
      repoDir,
      {
        "src/calc.js": "export function total(x) {\n  return x + 2;\n}\n",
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

    try {
      const [status, symRes, commitsRes, symsRes] = await Promise.all([
        fetch(`${baseUrl}/api/status`).then((r) => r.json()),
        fetch(
          `${baseUrl}/api/symbol?path=${encodeURIComponent("src/calc.js")}&line=1`,
        ).then((r) => r.json()),
        fetch(`${baseUrl}/api/commits`).then((r) => r.json()),
        fetch(`${baseUrl}/api/symbols`).then((r) => r.json()),
      ]);
      const symId = symRes.symbol.symbolId;
      const [history, cochange, suspects, deps] = await Promise.all([
        fetch(`${baseUrl}/api/symbol/${symId}/history`).then((r) => r.json()),
        fetch(`${baseUrl}/api/symbol/${symId}/cochange`).then((r) => r.json()),
        fetch(`${baseUrl}/api/symbol/${symId}/suspects`).then((r) => r.json()),
        fetch(`${baseUrl}/api/graph/dependencies?commit=${fixOid}`).then((r) =>
          r.json(),
        ),
      ]);
      const latestVersion = history.versions[history.versions.length - 1];
      const diffData = await fetch(
        `${baseUrl}/api/symbol/${symId}/diff?toVersion=${latestVersion.id}`,
      ).then((r) => r.json());

      const html = renderToStaticMarkup(
        React.createElement(App, {
          initialData: {
            pathInput: "src/calc.js",
            lineInput: 1,
            indexedSymbols: symsRes.items,
            status,
            symbol: symRes.symbol,
            history,
            cochange: cochange.items,
            suspects: suspects.suspects,
            selectedVersionId: latestVersion.id,
            diffData,
            commits: commitsRes.commits,
            depGraph: deps,
          },
        }),
      );

      expect(html).toContain("total");
      expect(html).toContain("Symbol Timeline (3)");
      expect(html).toContain("Symbol-Only Diff");
      expect(html).toContain("tok-keyword");
      expect(html).toContain("return");
      expect(html).toContain("Suspects");
      expect(html).toContain("Ranked by evidence. Not proof of cause.");
      expect(html).toContain("suspect");
      expect(html).toContain("System");
      expect(html).toContain("Light");
      expect(html).toContain("Dark");
      expect(html).toContain("Browse file");
      expect(html).toContain("From (A)");
      expect(html).toContain("To (B)");

      // FileViewerPanel renders clickable lines and symbol chips
      const fileRes = await fetch(
        `${baseUrl}/api/file?path=${encodeURIComponent("src/calc.js")}`,
      ).then((r) => r.json());
      const fileHtml = renderToStaticMarkup(
        React.createElement(FileViewerPanel, {
          fileData: fileRes,
          selectedSymbolId: symId,
          selectedLine: 2,
          lineNotice: null,
          loading: false,
          onSelectLine: () => {},
        }),
      );
      expect(fileHtml).toContain("src/calc.js");
      expect(fileHtml).toContain("code-line-btn");
      expect(fileHtml).toContain("in-selected-symbol");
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
    expect(html).toContain("fn0 · src/f0.js");
    expect(html).toContain("fn29 · src/f29.js");
    expect(html).not.toContain("fn30 · ");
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
