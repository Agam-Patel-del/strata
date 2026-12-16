// @ts-check

import { describe, expect, it } from "vitest";
import {
  ancestorDirs,
  buildFileTree,
  flattenFileTree,
} from "../src/fileTree.js";
import { PANE_BOUNDS, clampPane } from "../src/layout.js";

const files = [
  { path: "src/app/routes/index.jsx", symbolCount: 1 },
  { path: "src/app/routes/paths.js", symbolCount: 4 },
  { path: "src/app/App.jsx", symbolCount: 2 },
  { path: "src/lib/util.js", symbolCount: 3 },
  { path: "README.md", symbolCount: 0 },
  { path: "packages/core/src/deep/x.js", symbolCount: 5 },
];

/** @param {import("../src/fileTree.js").TreeRow[]} rows */
const show = (rows) =>
  rows.map(
    (r) => `${"  ".repeat(r.depth)}${r.type === "dir" ? `${r.name}/` : r.name}`,
  );

describe("file tree", () => {
  it("lists folders first, then files, each by name, with collapsed folders closed", () => {
    const rows = flattenFileTree(buildFileTree(files), new Set());
    expect(show(rows)).toEqual([
      "packages/core/src/deep/",
      "src/",
      "README.md",
    ]);
    const src = rows.find((r) => r.path === "src");
    expect(src?.type === "dir" && src.fileCount).toBe(4);
  });

  it("opens folders on demand and compacts single-folder chains", () => {
    const rows = flattenFileTree(
      buildFileTree(files),
      new Set(["src", "src/app", "packages/core/src/deep"]),
    );
    expect(show(rows)).toEqual([
      "packages/core/src/deep/",
      "  x.js",
      "src/",
      "  app/",
      "    routes/",
      "    App.jsx",
      "  lib/",
      "README.md",
    ]);
    const x = rows.find((r) => r.path.endsWith("x.js"));
    expect(x?.parent).toBe("packages/core/src/deep");
  });

  it("opens everything while filtering and ignores duplicate paths", () => {
    const rows = flattenFileTree(
      buildFileTree([...files, files[0]]),
      new Set(),
      true,
    );
    expect(rows.filter((r) => r.type === "file")).toHaveLength(files.length);
  });

  it("names every folder above a file, so it can be revealed", () => {
    expect(ancestorDirs("a/b/c.js")).toEqual(["a", "a/b"]);
    expect(ancestorDirs("c.js")).toEqual([]);
  });
});

describe("pane sizes", () => {
  it("clamps widths to the pane's bounds and to the room left", () => {
    expect(clampPane("rail", 50)).toBe(PANE_BOUNDS.rail.min);
    expect(clampPane("rail", 5000)).toBe(PANE_BOUNDS.rail.max);
    expect(clampPane("rail", 400, 320)).toBe(320);
    // The minimum wins when there is no room at all.
    expect(clampPane("side", 400, 10)).toBe(PANE_BOUNDS.side.min);
    expect(clampPane("timeline", Number.NaN)).toBe(PANE_BOUNDS.timeline.min);
  });
});
