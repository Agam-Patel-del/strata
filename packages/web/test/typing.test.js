import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  commonEnds,
  planEdits,
  splitLines,
  typingFrames,
} from "../src/typing.js";

/**
 * Run every frame, checking that the cursor and selection always point inside
 * the text; return the frames.
 * @param {string|null} before
 * @param {string|null} after
 * @param {object} [options]
 */
function play(before, after, options) {
  const frames = [...typingFrames(before, after, options)];
  for (const f of frames) {
    if (f.caret === null) {
      expect(f.lines).toEqual([]);
    } else {
      expect(f.caret.line).toBeGreaterThanOrEqual(0);
      expect(f.caret.line).toBeLessThan(f.lines.length);
      expect(f.caret.col).toBeGreaterThanOrEqual(0);
      expect(f.caret.col).toBeLessThanOrEqual(f.lines[f.caret.line].length);
    }
    if (f.sel) {
      for (const p of [f.sel.from, f.sel.to]) {
        expect(p.line).toBeGreaterThanOrEqual(0);
        expect(p.line).toBeLessThan(f.lines.length);
        expect(p.col).toBeLessThanOrEqual(f.lines[p.line].length);
      }
      const ordered =
        f.sel.from.line < f.sel.to.line ||
        (f.sel.from.line === f.sel.to.line && f.sel.from.col <= f.sel.to.col);
      expect(ordered).toBe(true);
    }
    expect(f.delay).toBeGreaterThanOrEqual(0);
  }
  return frames;
}

describe("typing playback", () => {
  it("ends exactly on the new version for any pair of texts", () => {
    // Lines from a small alphabet, so texts share lines and prefixes often.
    const line = fc.stringMatching(/^[\t ]{0,3}[ab(){};=x ]{0,10}$/);
    const text = fc.oneof(
      fc.constant(""),
      fc.array(line, { maxLength: 14 }).map((ls) => ls.join("\n")),
    );
    fc.assert(
      fc.property(text, text, fc.boolean(), (before, after, crlf) => {
        const b = crlf ? before.replace(/\n/g, "\r\n") : before;
        const frames = play(b, after);
        expect(frames[0].lines).toEqual(splitLines(b));
        expect(frames.at(-1)?.action).toBe("done");
        expect(frames.at(-1)?.lines).toEqual(splitLines(after));
      }),
      { numRuns: 3000 },
    );
  });

  it("types only the part of a changed line that differs", () => {
    const frames = play(
      "function f(a) {\n  return a + 1;\n}",
      "function f(a) {\n  return a + 42;\n}",
    );
    const typed = frames.filter((f) => f.action === "type");
    // "1" selected and deleted, then "4", "2" typed after "  return a + ".
    expect(frames.some((f) => f.action === "select")).toBe(true);
    expect(typed.map((f) => f.lines[1])).toEqual([
      "  return a + 4;",
      "  return a + 42;",
    ]);
    expect(typed[0].caret).toEqual({ line: 1, col: 14 });
    expect(frames.at(-1)?.lines.join("\n")).toBe(
      "function f(a) {\n  return a + 42;\n}",
    );
  });

  it("opens new lines with their indentation and deletes old ones as a block", () => {
    const frames = play(
      "if (x) {\n  a();\n  b();\n  c();\n  d();\n}",
      "if (x) {\n  a();\n  log(x);\n}",
    );
    const ops = planEdits(
      "if (x) {\n  a();\n  b();\n  c();\n  d();\n}",
      "if (x) {\n  a();\n  log(x);\n}",
    );
    expect(ops.map((o) => o.kind)).toEqual(["modify", "deleteLines"]);
    const selectBlock = frames.filter(
      (f) =>
        f.action === "select" && f.sel && f.sel.from.line !== f.sel.to.line,
    );
    expect(selectBlock.length).toBeGreaterThan(0);
    expect(ops[1]).toEqual({ kind: "deleteLines", line: 3, count: 2 });
    expect(frames.at(-1)?.lines).toEqual([
      "if (x) {",
      "  a();",
      "  log(x);",
      "}",
    ]);

    const added = play("a();", "a();\n  b();\nc();");
    const enters = added.filter((f) => f.action === "enter");
    expect(enters.map((f) => f.lines[f.caret?.line ?? 0])).toEqual(["  ", ""]);
    expect(added.at(-1)?.lines).toEqual(["a();", "  b();", "c();"]);
  });

  it("handles an empty side, a line inserted at the top, and a large rewrite within budget", () => {
    expect(play(null, "a\nb").at(-1)?.lines).toEqual(["a", "b"]);
    expect(play("a\nb", "").at(-1)?.lines).toEqual([]);
    expect(play("", "").at(-1)?.lines).toEqual([]);
    expect(play("b", "a\nb").at(-1)?.lines).toEqual(["a", "b"]);

    const big = Array.from(
      { length: 400 },
      (_, i) => `  line ${i} = ${i * 3};`,
    );
    const bigAfter = big.map((l, i) => (i % 3 === 0 ? `${l} // changed` : l));
    const frames = play(big.join("\n"), bigAfter.join("\n"));
    expect(frames.at(-1)?.lines).toEqual(bigAfter);
    const total = frames.reduce((s, f) => s + f.delay, 0);
    // 134 changed lines still play in seconds, not minutes.
    expect(total).toBeLessThan(25_000);
  });

  it("splits common ends without overlap", () => {
    expect(commonEnds("abc", "abc")).toEqual({ pre: 3, suf: 0 });
    expect(commonEnds("aXa", "aa")).toEqual({ pre: 1, suf: 1 });
    expect(commonEnds("", "abc")).toEqual({ pre: 0, suf: 0 });
    expect(commonEnds("ab", "b")).toEqual({ pre: 0, suf: 1 });
  });
});
