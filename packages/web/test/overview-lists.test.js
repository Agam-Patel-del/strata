import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { leafName } from "../src/format.js";
import { createLens, passesFilters } from "../src/lens.js";
import { isTestPath, withoutTests } from "../src/paths.js";
import { groupRecent } from "../src/recent.js";
import { monthAxis } from "../src/timeaxis.js";

describe("leafName", () => {
  it("takes the last segment outside brackets and quotes", () => {
    expect(leafName("Foo.prototype.bar")).toBe("bar");
    expect(leafName('$ZodType.core.$constructor("$ZodType").runChecks')).toBe(
      "runChecks",
    );
    expect(leafName("plain")).toBe("plain");
  });

  it("keeps anonymous and call-named symbols whole", () => {
    expect(leafName("<anon@pushUnionIssues.buckets:2>")).toBe(
      "<anon@pushUnionIssues.buckets:2>",
    );
    expect(leafName("<anon@<anon@DATA:1>:1>")).toBe("<anon@<anon@DATA:1>:1>");
    expect(leafName('describe("x").it("y")')).toBe('describe("x").it("y")');
    expect(leafName('describe("a.b")')).toBe('describe("a.b")');
  });

  it("returns a suffix of the name", () => {
    fc.assert(
      fc.property(fc.string(), (name) => {
        expect(name.endsWith(leafName(name))).toBe(true);
      }),
    );
  });
});

describe("isTestPath and withoutTests", () => {
  it("recognizes test files and folders", () => {
    for (const p of [
      "src/a.test.ts",
      "src/a.spec.jsx",
      "packages/x/__tests__/a.js",
      "test/a.js",
      "packages/zod/src/v4/classic/tests/x.ts",
      "e2e/login.js",
      "fixtures/a.js",
    ]) {
      expect(isTestPath(p), p).toBe(true);
    }
    for (const p of [
      "src/types.ts",
      "src/testing-library.ts",
      "src/contest/a.js",
      "latest.js",
    ]) {
      expect(isTestPath(p), p).toBe(false);
    }
  });

  it("leaves out test rows and counts them", () => {
    const rows = [
      { path: "a.test.js" },
      { path: "src/a.js" },
      { path: "tests/b.js" },
      { path: "src/b.js" },
    ];
    expect(withoutTests(rows, false, 1)).toEqual({
      rows: [{ path: "src/a.js" }],
      hidden: 2,
    });
    expect(withoutTests(rows, true, 2).rows).toHaveLength(2);
  });

  it("keeps the rows when all of them are tests", () => {
    const rows = [{ path: "a.test.js" }];
    expect(withoutTests(rows, false, 5)).toEqual({ rows, hidden: 0 });
  });
});

describe("groupRecent", () => {
  /** @param {Partial<import("../src/recent.js").RecentRow>} r */
  const row = (r) => ({
    symbolId: 1,
    qualifiedName: "f",
    path: "src/a.js",
    startLine: 1,
    changeClass: "behavior",
    commitOid: "c1",
    ...r,
  });
  const info = {
    c1: { authoredAt: 100, authorName: "Ada", message: "Fix" },
    c2: { authoredAt: 90, authorName: "Bo", message: "Add", total: 40 },
  };

  it("makes one entry per commit and merges repeated names", () => {
    const groups = groupRecent(
      [
        row({ symbolId: 1, qualifiedName: "flags.enable", path: "a.js" }),
        row({ symbolId: 2, qualifiedName: "other.enable", path: "b.js" }),
        row({ symbolId: 3, qualifiedName: "<anon@x:1>" }),
        row({ symbolId: 4, qualifiedName: "run" }),
        row({ symbolId: 5, commitOid: "c2", qualifiedName: "g" }),
      ],
      info,
      5,
      5,
    );
    expect(groups.map((g) => g.commitOid)).toEqual(["c1", "c2"]);
    expect(groups[0]).toMatchObject({ message: "Fix", authorName: "Ada" });
    expect(groups[0].total).toBe(4);
    // The server's count wins when it sent only some of a commit's rows.
    expect(groups[1].total).toBe(40);
    expect(groups[1].more).toBe(39);
    expect(groups[0].symbols.map((s) => [s.name, s.count])).toEqual([
      ["enable", 2],
      ["run", 1],
      ["<anon@x:1>", 1],
    ]);
    // The first symbol of a merged name is the one opened.
    expect(groups[0].symbols[0].path).toBe("a.js");
  });

  it("keeps a different change to the same name apart", () => {
    const [g] = groupRecent(
      [row({ changeClass: "add" }), row({ changeClass: "behavior" })],
      info,
      5,
      5,
    );
    expect(g.symbols).toHaveLength(2);
  });

  it("caps commits and names, and counts what it left out", () => {
    const rows = [];
    for (let c = 0; c < 4; c += 1) {
      for (let s = 0; s < 9; s += 1) {
        rows.push(row({ commitOid: `c${c}`, qualifiedName: `f${s}` }));
      }
    }
    const groups = groupRecent(rows, {}, 3, 6);
    expect(groups).toHaveLength(3);
    for (const g of groups) {
      expect(g.symbols).toHaveLength(6);
      expect(g.more).toBe(3);
      expect(g.total).toBe(9);
    }
  });
});

describe("monthAxis", () => {
  /** @param {number} y @param {number} m0 @param {number} n */
  const months = (y, m0, n) =>
    Array.from({ length: n }, (_, i) => {
      const d = new Date(Date.UTC(y, m0 - 1 + i, 1));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    });
  /** @param {ReturnType<typeof monthAxis>} axis */
  const shown = (axis) =>
    axis
      .map((l, i) => (l.month || l.year ? [i, l.month, l.year] : null))
      .filter(Boolean);

  it("names every month of a short history", () => {
    const axis = monthAxis(months(2023, 11, 4));
    expect(axis).toEqual([
      { month: "Nov", year: "2023" },
      { month: "Dec", year: null },
      { month: "Jan", year: "2024" },
      { month: "Feb", year: null },
    ]);
  });

  it("marks every year of a long history, starting from a March", () => {
    // The old axis showed only "Mar 2020" for this zod-like range.
    const axis = monthAxis(months(2020, 3, 82));
    expect(shown(axis)).toEqual([
      [0, "Mar", "2020"],
      [10, null, "2021"],
      [22, null, "2022"],
      [34, null, "2023"],
      [46, null, "2024"],
      [58, null, "2025"],
      [70, null, "2026"],
    ]);
  });

  it("uses quarters for two years", () => {
    const labels = shown(monthAxis(months(2023, 1, 24)));
    expect(labels.slice(0, 5)).toEqual([
      [0, null, "2023"],
      [3, "Apr", null],
      [6, "Jul", null],
      [9, "Oct", null],
      [12, null, "2024"],
    ]);
  });

  it("stays within the label budget", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1990, max: 2030 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 400 }),
        (y, m, n) => {
          const axis = monthAxis(months(y, m, n), 14);
          expect(axis).toHaveLength(n);
          if (n > 18) expect(shown(axis).length).toBeLessThanOrEqual(16);
        },
      ),
    );
  });
});

describe("lens", () => {
  it("notifies on change only", () => {
    const lens = createLens();
    const fn = vi.fn();
    const off = lens.subscribe(fn);
    lens.set({ hoverId: 3, hoverFrom: "chart" });
    lens.set({ hoverId: 3, hoverFrom: "chart" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(lens.get().hoverId).toBe(3);
    off();
    lens.set({ hoverId: 4 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("filters by class and author", () => {
    const state = { hidden: new Set(["format"]), author: "Ada" };
    expect(
      passesFilters(state, { change_class: "behavior", author_name: "Ada" }),
    ).toBe(true);
    expect(
      passesFilters(state, { change_class: "format", author_name: "Ada" }),
    ).toBe(false);
    expect(
      passesFilters(state, { change_class: "behavior", author_name: "Bo" }),
    ).toBe(false);
    expect(
      passesFilters({ hidden: new Set(["unknown"]), author: "" }, {}),
    ).toBe(false);
  });
});
