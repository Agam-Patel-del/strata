import fc from "fast-check";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LifeChart } from "../src/components/LifeChart.js";
import {
  lifePoints,
  lineageEvent,
  linesLabel,
  nearestIndex,
  niceMax,
  spreadBadges,
  stepLayers,
  timeDomain,
  zoomWindow,
} from "../src/life.js";
import { timeTicks } from "../src/timeaxis.js";

const DAY = 86_400;
const utc = (/** @type {number} */ y, /** @type {number} */ m, d = 1) =>
  Date.UTC(y, m - 1, d) / 1000;

/** @param {Partial<any>} v */
const version = (v) => ({
  id: 1,
  authored_at: utc(2024, 1),
  start_line: 10,
  end_line: 19,
  change_class: "behavior",
  commit_oid: "a".repeat(40),
  message: "Change",
  ...v,
});

describe("lifePoints", () => {
  it("measures each version and keeps plotted time moving forward", () => {
    const points = lifePoints([
      version({ id: 1, authored_at: utc(2024, 3), change_class: "add" }),
      // Rebased: authored before its parent version.
      version({ id: 2, authored_at: utc(2024, 1), end_line: 40 }),
      version({ id: 3, authored_at: utc(2024, 6), change_class: null }),
    ]);
    expect(points.map((p) => p.lines)).toEqual([10, 31, 10]);
    expect(points[1].t).toBe(utc(2024, 3));
    expect(points[1].authoredAt).toBe(utc(2024, 1));
    expect(points[2].cls).toBe("unknown");
  });

  it("counts a version without a span as one line", () => {
    const [p] = lifePoints([version({ start_line: null, end_line: null })]);
    expect(p.lines).toBe(1);
  });
});

describe("timeDomain", () => {
  it("runs from the first version to the repository's last commit", () => {
    const points = lifePoints([version({ authored_at: utc(2020, 1) })]);
    expect(timeDomain(points, utc(2024, 1))).toEqual({
      t0: utc(2020, 1),
      t1: utc(2024, 1),
    });
  });

  it("gives a single moment a day of room", () => {
    const points = lifePoints([version({ authored_at: utc(2020, 1) })]);
    const { t0, t1 } = timeDomain(points, null);
    expect(t1 - t0).toBe(DAY);
    expect(t0).toBeLessThan(utc(2020, 1));
  });
});

describe("niceMax", () => {
  it("rounds up to a number someone would pick", () => {
    expect(niceMax(1)).toBe(2);
    expect(niceMax(9)).toBe(10);
    expect(niceMax(309)).toBe(400);
    expect(niceMax(1_870)).toBe(2_500);
    expect(niceMax(0)).toBe(10);
  });

  it("always clears the tallest layer", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), (n) => {
        expect(niceMax(n)).toBeGreaterThan(n);
      }),
    );
  });
});

describe("timeTicks", () => {
  it("marks years across a long life", () => {
    const ticks = timeTicks(utc(2019, 6), utc(2025, 3));
    expect(ticks.map((t) => t.label)).toEqual([
      "2020",
      "2021",
      "2022",
      "2023",
      "2024",
      "2025",
    ]);
    expect(ticks.every((t) => t.major)).toBe(true);
  });

  it("uses months for a short life and names the new year", () => {
    const labels = timeTicks(utc(2023, 11, 15), utc(2024, 3, 20)).map(
      (t) => t.label,
    );
    expect(labels).toEqual(["Dec", "2024", "Feb", "Mar"]);
  });

  it("thins ticks to the limit and keeps them inside the domain", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: utc(1995, 1), max: utc(2030, 1) }),
        fc.integer({ min: 2 * DAY, max: 30 * 365 * DAY }),
        fc.integer({ min: 2, max: 12 }),
        (t0, span, max) => {
          const ticks = timeTicks(t0, t0 + span, max);
          expect(ticks.length).toBeLessThanOrEqual(max);
          for (const tick of ticks) {
            expect(tick.t).toBeGreaterThanOrEqual(t0);
            expect(tick.t).toBeLessThanOrEqual(t0 + span);
          }
        },
      ),
    );
  });

  it("returns nothing for an empty domain", () => {
    expect(timeTicks(10, 10)).toEqual([]);
  });
});

describe("nearestIndex", () => {
  it("finds the closest x", () => {
    expect(nearestIndex([0, 10, 20], 4)).toBe(0);
    expect(nearestIndex([0, 10, 20], 6)).toBe(1);
    expect(nearestIndex([0, 10, 20], 99)).toBe(2);
    expect(nearestIndex([0, 10, 20], -5)).toBe(0);
    expect(nearestIndex([], 3)).toBe(-1);
  });

  it("prefers the later of versions at the same x", () => {
    expect(nearestIndex([0, 10, 10, 10, 20], 9)).toBe(3);
  });

  it("agrees with a linear scan", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 500 }), { minLength: 1 }),
        fc.integer({ min: -50, max: 550 }),
        (raw, x) => {
          const xs = [...raw].sort((a, b) => a - b);
          const best = Math.min(...xs.map((v) => Math.abs(v - x)));
          const i = nearestIndex(xs, x);
          expect(Math.abs(xs[i] - x)).toBe(best);
        },
      ),
    );
  });
});

describe("stepLayers", () => {
  it("holds each version until the next and the last until the end", () => {
    const points = lifePoints([
      version({ id: 1, authored_at: 0, end_line: 19 }),
      version({ id: 2, authored_at: 10, end_line: 29 }),
    ]);
    const { layers, outline } = stepLayers(
      points,
      (t) => t,
      (n) => 100 - n,
      50,
    );
    expect(layers).toEqual([
      { id: 1, cls: "behavior", x: 0, w: 10, y: 90 },
      { id: 2, cls: "behavior", x: 10, w: 40, y: 80 },
    ]);
    expect(outline).toBe("M0 90L10 90L10 80L50 80");
  });
});

describe("spreadBadges", () => {
  it("lays nearby badges side by side and keeps lone ones in place", () => {
    const placed = spreadBadges(
      [
        { x: 100, y: 0 },
        { x: 104, y: 0 },
        { x: 300, y: 0 },
      ],
      20,
      0,
      1000,
    );
    expect(placed.map((b) => b.bx)).toEqual([92, 112, 300]);
  });

  it("never overlaps badges or leaves the plot", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 400 }), { maxLength: 5 }),
        (xs) => {
          const placed = spreadBadges(
            xs.map((x) => ({ x, y: 0 })),
            19,
            8,
            392,
          );
          expect(placed).toHaveLength(xs.length);
          for (let i = 1; i < placed.length; i += 1) {
            expect(placed[i].bx - placed[i - 1].bx).toBeGreaterThanOrEqual(
              19 - 1e-9,
            );
          }
          for (const b of placed) expect(b.bx).toBeGreaterThanOrEqual(8);
        },
      ),
    );
  });
});

describe("LifeChart", () => {
  const versions = [
    version({ id: 1, authored_at: utc(2022, 1), change_class: "add" }),
    version({
      id: 2,
      authored_at: utc(2023, 1),
      end_line: 49,
      commit_oid: "b".repeat(40),
      message: "Grow\n\nbody",
    }),
  ];
  /** @param {Partial<any>} props */
  const render = (props = {}) =>
    renderToStaticMarkup(
      React.createElement(LifeChart, {
        versions,
        selectedVersionId: 2,
        compareFromId: 1,
        compareToId: 2,
        suspectRanks: new Map([["b".repeat(40), 1]]),
        hasOlder: false,
        endTs: utc(2024, 1),
        onSelect: () => {},
        onRange: () => {},
        ...props,
      }),
    );

  it("draws a layer per version, the suspect badge and a readout", () => {
    const html = render();
    expect(html.match(/class="life-layer /g)).toHaveLength(2);
    expect(html).toContain("life-suspect is-top");
    expect(html).toContain("Suspect #1");
    expect(html).toContain("40 lines");
    expect(html).toContain("Grow");
    expect(html).toContain('aria-valuenow="2"');
    // Adjacent versions are the default comparison: no band for them.
    expect(html).not.toContain("life-band");
  });

  it("marks unloaded history and wider comparisons", () => {
    const three = [
      ...versions,
      version({ id: 3, authored_at: utc(2023, 6), end_line: 59 }),
    ];
    const html = render({ versions: three, hasOlder: true, compareToId: 3 });
    expect(html).toContain("life-older");
    expect(html).toContain("life-band");
    expect(html).toContain("loaded versions");
  });

  it("renders nothing without versions", () => {
    expect(render({ versions: [] })).toBe("");
  });

  it("names a single line in the singular", () => {
    expect(linesLabel(1)).toBe("1 line");
    expect(linesLabel(2_000)).toBe("2,000 lines");
  });
});

describe("lineageEvent", () => {
  const points = lifePoints([
    version({ id: 1, path: "src/a.ts", qualified_name: "Foo.parse" }),
    version({ id: 2, path: "src/b.ts", qualified_name: "Foo.parse" }),
    version({ id: 3, path: "src/b.ts", qualified_name: "Foo.parseAsync" }),
  ]);

  it("names moves and renames from the previous version", () => {
    expect(lineageEvent(points, 1, { type: "moved" })).toBe(
      "Moved from src/a.ts",
    );
    expect(lineageEvent(points, 2, { type: "renamed" })).toBe(
      "Renamed from parse",
    );
    expect(lineageEvent(points, 2, { type: "split" })).toBe(
      "Split from a larger symbol",
    );
  });

  it("says nothing for an ordinary edit", () => {
    expect(lineageEvent(points, 1, { type: "modified" })).toBeNull();
    expect(lineageEvent(points, 1, null)).toBeNull();
  });

  it("falls back to the type when the previous version says no more", () => {
    expect(lineageEvent(points, 0, { type: "moved" })).toBe("Moved");
  });
});

describe("zoomWindow", () => {
  const full = { t0: 0, t1: 1000 * DAY };

  it("pads the period and stays inside the life", () => {
    const w = zoomWindow(100 * DAY, 200 * DAY, full);
    expect(w.t0).toBeLessThan(100 * DAY);
    expect(w.t1).toBeGreaterThan(200 * DAY);
    const edge = zoomWindow(0, 50 * DAY, full);
    expect(edge.t0).toBe(0);
  });

  it("is at least two weeks wide", () => {
    const w = zoomWindow(500 * DAY, 500 * DAY, full);
    expect(w.t1 - w.t0).toBeGreaterThanOrEqual(14 * DAY);
  });

  it("always contains the period and never leaves the life", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1000 * DAY }),
        fc.integer({ min: 0, max: 1000 * DAY }),
        (a, b) => {
          const w = zoomWindow(a, b, full);
          expect(w.t0).toBeGreaterThanOrEqual(full.t0);
          expect(w.t1).toBeLessThanOrEqual(full.t1);
          expect(w.t0).toBeLessThanOrEqual(Math.min(a, b));
          expect(w.t1).toBeGreaterThanOrEqual(Math.max(a, b));
        },
      ),
    );
  });
});
