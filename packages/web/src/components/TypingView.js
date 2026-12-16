// @ts-check

import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { tokenizeCodeLine } from "../highlight.js";
import { splitLines, typingFrames } from "../typing.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/** @typedef {import("../typing.js").Frame} Frame */

/** What the caret is doing, for the status line. */
const ACTION_LABEL = /** @type {Record<Frame["action"], string>} */ ({
  start: "reading",
  move: "moving",
  select: "selecting",
  delete: "deleting",
  type: "typing",
  enter: "new line",
  done: "done",
});

/** @param {string} s */
function leadLength(s) {
  const m = /^[\t ]*/.exec(s);
  return m ? m[0].length : 0;
}

/**
 * One line of the editor: syntax colors, the selected range, the caret.
 * @param {{ num: number, text: string, caretCol: number|null, selFrom: number|null, selTo: number|null, selEol: boolean, active: boolean, typing: boolean }} props
 */
function EditorLineImpl({
  num,
  text,
  caretCol,
  selFrom,
  selTo,
  selEol,
  active,
  typing,
}) {
  // Cut the token stream at the caret and the selection ends.
  /** @type {Array<{ text: string, type: string, start: number }>} */
  const pieces = [];
  // Each position once: the caret usually sits on the selection's end, and
  // cutting there twice made an empty piece and drew a second caret.
  const cuts = [
    ...new Set(
      /** @type {number[]} */ (
        [caretCol, selFrom, selTo].filter(
          (c) => c !== null && c > 0 && c < text.length,
        )
      ),
    ),
  ];
  let offset = 0;
  for (const tok of tokenizeCodeLine(text)) {
    let start = offset;
    const end = offset + tok.text.length;
    const inner = /** @type {number[]} */ (
      cuts.filter((c) => c !== null && c > start && c < end)
    ).sort((a, b) => a - b);
    for (const c of [...inner, end]) {
      pieces.push({ text: text.slice(start, c), type: tok.type, start });
      start = c;
    }
    offset = end;
  }
  const inSel = (/** @type {number} */ at) =>
    selFrom !== null && selTo !== null && at >= selFrom && at < selTo;
  const caret = h("span", {
    key: "caret",
    className: `caret${typing ? " is-typing" : ""}`,
    "aria-hidden": "true",
  });

  let caretPlaced = false;
  /** @type {React.ReactNode[]} */
  const out = [];
  for (let i = 0; i < pieces.length; i += 1) {
    const p = pieces[i];
    if (!caretPlaced && caretCol === p.start) {
      out.push(caret);
      caretPlaced = true;
    }
    const span = h(
      "span",
      { key: i, className: p.type === "plain" ? undefined : `tok-${p.type}` },
      p.text,
    );
    out.push(
      inSel(p.start)
        ? h("mark", { key: `m${i}`, className: "sel" }, span)
        : span,
    );
  }
  if (!caretPlaced && caretCol !== null && caretCol >= text.length) {
    out.push(caret);
    caretPlaced = true;
  }
  if (selEol)
    out.push(h("mark", { key: "eol", className: "sel sel-eol" }, " "));

  return h(
    "div",
    { className: `type-line${active ? " is-active" : ""}` },
    h("span", { className: "diff-num mono" }, String(num)),
    h("code", { className: "type-code" }, out.length > 0 ? out : "​"),
  );
}
const EditorLine = memo(EditorLineImpl);
/** The unmemoized line renderer, exported for tests. */
export const EditorLineView = EditorLineImpl;

/**
 * The change between two versions played as editing: the cursor moves to each
 * change, selects and deletes what went away, and types what came in. The last
 * frame is the new version exactly (checked, and corrected if it ever were not).
 * @param {{
 *   before: string|null,
 *   after: string|null,
 *   startLine: number,
 *   speed?: number,
 *   onDone?: () => void,
 * }} props
 */
export function TypingView({ before, after, startLine, speed = 1, onDone }) {
  const expected = useMemo(() => splitLines(after), [after]);
  const [frame, setFrame] = useState(
    () => /** @type {Frame} */ (typingFrames(before, after).next().value),
  );
  const [run, setRun] = useState(0);
  const skipRef = useRef(false);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const bodyRef = useRef(/** @type {HTMLDivElement|null} */ (null));

  // Indentation every line shares, hidden (as the diff view does).
  const strip = useMemo(() => {
    let min = Infinity;
    for (const l of [...splitLines(before), ...expected]) {
      if (l.trim()) min = Math.min(min, leadLength(l));
    }
    return Number.isFinite(min) ? min : 0;
  }, [before, expected]);

  useEffect(() => {
    skipRef.current = false;
    const gen = typingFrames(before, after);
    let timer = /** @type {ReturnType<typeof setTimeout>|null} */ (null);
    let cancelled = false;

    /** @param {Frame} f */
    const finish = (f) => {
      // The plan is proven to end on `after`; if it ever did not, show the truth.
      const ok =
        f.lines.length === expected.length &&
        f.lines.every((l, i) => l === expected[i]);
      if (!ok)
        console.warn(
          "strata: typing playback did not end on the new version; showing it directly",
        );
      setFrame(
        ok ? f : { ...f, lines: expected.slice(), caret: null, sel: null },
      );
      onDoneRef.current?.();
    };
    /** @param {Frame} f */
    const schedule = (f) => {
      timer = setTimeout(
        () => {
          if (cancelled) return;
          if (skipRef.current) {
            let last = f;
            for (const next of gen) last = next;
            finish(last);
            return;
          }
          const r = gen.next();
          if (r.done) return;
          if (r.value.action === "done") {
            finish(r.value);
            return;
          }
          setFrame(r.value);
          schedule(r.value);
        },
        f.delay / Math.max(0.25, speedRef.current),
      );
    };
    const first = gen.next();
    if (!first.done) {
      setFrame(first.value);
      if (first.value.action === "done") finish(first.value);
      else schedule(first.value);
    }
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [before, after, run]);

  // Keep the caret on screen: scroll the page only when it leaves a comfortable band.
  useEffect(() => {
    const body = bodyRef.current;
    const stage =
      typeof document !== "undefined" ? document.getElementById("stage") : null;
    const caretEl =
      body?.querySelector(".caret") ??
      body?.querySelector(".type-line.is-active");
    if (!stage || !caretEl) return;
    const c = caretEl.getBoundingClientRect();
    const s = stage.getBoundingClientRect();
    const topBand = s.top + 140;
    const bottomBand = s.bottom - 120;
    if (c.top < topBand || c.bottom > bottomBand) {
      stage.scrollBy({
        top: c.top - (s.top + s.height * 0.45),
        behavior: "smooth",
      });
    }
  }, [frame.activeLine, frame.caret?.line]);

  const done = frame.action === "done";
  // One caret, and only while it is editing: not before the first edit (it has
  // not reached a change yet) nor after the last.
  const caretShown = frame.action !== "start" && frame.action !== "done";
  const sel = frame.sel;
  return h(
    "div",
    { className: "typing" },
    h(
      "div",
      { className: "typing-bar mono" },
      h(
        "span",
        { className: `typing-state is-${frame.action}` },
        h("span", { className: "typing-dot", "aria-hidden": "true" }),
        ACTION_LABEL[frame.action],
      ),
      caretShown && frame.caret
        ? h(
            "span",
            { className: "typing-pos" },
            `Ln ${startLine + frame.caret.line}, Col ${frame.caret.col + 1}`,
          )
        : null,
      h("span", { className: "typing-spacer" }),
      h(
        "button",
        {
          type: "button",
          onClick: () => setRun((r) => r + 1),
          title: "Play this change again",
        },
        h(Icon, { name: "rotate", size: 12 }),
        "Again",
      ),
      h(
        "button",
        {
          type: "button",
          disabled: done,
          onClick: () => (skipRef.current = true),
          title: "Jump to the result",
        },
        "Skip",
      ),
    ),
    h(
      "div",
      {
        className: "typing-body",
        ref: bodyRef,
        role: "img",
        "aria-label": "The change being typed",
      },
      frame.lines.length === 0
        ? h(
            "div",
            { className: "type-line is-active" },
            h("span", { className: "diff-num mono" }, ""),
            h(
              "code",
              { className: "type-code" },
              caretShown
                ? h("span", { className: "caret", "aria-hidden": "true" })
                : "\u200b",
            ),
          )
        : frame.lines.map((text, i) => {
            const s = Math.min(strip, leadLength(text));
            const shown = text.slice(s);
            let selFrom = /** @type {number|null} */ (null);
            let selTo = /** @type {number|null} */ (null);
            let selEol = false;
            if (sel && i >= sel.from.line && i <= sel.to.line) {
              const a = i === sel.from.line ? sel.from.col : 0;
              const b = i === sel.to.line ? sel.to.col : text.length;
              selFrom = Math.max(0, a - s);
              selTo = Math.max(0, b - s);
              selEol = i < sel.to.line;
            }
            return h(EditorLine, {
              key: i,
              num: startLine + i,
              text: shown,
              caretCol:
                caretShown && frame.caret && frame.caret.line === i
                  ? Math.max(0, frame.caret.col - s)
                  : null,
              selFrom,
              selTo,
              selEol,
              active: i === frame.activeLine && !done,
              typing: frame.action === "type" || frame.action === "enter",
            });
          }),
    ),
  );
}
