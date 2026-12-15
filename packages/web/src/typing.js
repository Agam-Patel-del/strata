// @ts-check

import { computeLineDiff } from "./diff.js";

/**
 * Typing playback: turn the change between two versions of a symbol into the
 * keystrokes an editor would show (cursor moves, selections, deletions, typed
 * characters), as a sequence of frames. Pure and deterministic: the last frame's
 * lines are exactly the new version's lines.
 *
 * Each block of the line diff (removed and added lines between two unchanged
 * lines) is edited in place:
 * - a removed line paired with an added one is a changed line: the cursor goes
 *   to the first character that differs, selects only the old middle part (the
 *   shared start and end stay), deletes it and types the new middle;
 * - removed lines left over are selected line by line and deleted together;
 * - added lines left over are opened with Enter, get their indentation at once
 *   (as an editor's auto-indent would) and the rest is typed.
 */

/**
 * @typedef {{ line: number, col: number }} Pos
 * @typedef {{ from: Pos, to: Pos }} Selection
 * @typedef {object} Frame
 * @property {string[]} lines the text at this moment
 * @property {Pos|null} caret null only when there is no text at all
 * @property {Selection|null} sel
 * @property {number} activeLine the line being edited (for scrolling and highlight)
 * @property {'move'|'select'|'delete'|'type'|'enter'|'done'|'start'} action
 * @property {number} delay ms to hold this frame at 1x speed
 */

/**
 * @typedef {{ kind: 'modify', line: number, from: string, to: string }
 *   | { kind: 'deleteLines', line: number, count: number }
 *   | { kind: 'insertLines', line: number, texts: string[] }} EditOp
 */

/** @param {string|null|undefined} text */
export function splitLines(text) {
  return text ? text.split(/\r?\n/) : [];
}

/**
 * Edits that turn `before` into `after`, with line positions in the buffer as
 * it is when each edit runs.
 * @param {string|null|undefined} before
 * @param {string|null|undefined} after
 * @returns {EditOp[]}
 */
export function planEdits(before, after) {
  const diff = computeLineDiff(before ?? null, after ?? null);
  /** @type {EditOp[]} */
  const ops = [];
  let pos = 0; // index in the buffer being edited
  let i = 0;
  while (i < diff.length) {
    if (diff[i].kind === "context") {
      pos += 1;
      i += 1;
      continue;
    }
    /** @type {string[]} */
    const removed = [];
    /** @type {string[]} */
    const added = [];
    while (i < diff.length && diff[i].kind !== "context") {
      if (diff[i].kind === "remove") removed.push(diff[i].text);
      else added.push(diff[i].text);
      i += 1;
    }
    const paired = Math.min(removed.length, added.length);
    for (let k = 0; k < paired; k += 1) {
      if (removed[k] !== added[k]) {
        ops.push({
          kind: "modify",
          line: pos + k,
          from: removed[k],
          to: added[k],
        });
      }
    }
    if (removed.length > paired) {
      ops.push({
        kind: "deleteLines",
        line: pos + paired,
        count: removed.length - paired,
      });
    }
    if (added.length > paired) {
      ops.push({
        kind: "insertLines",
        line: pos + paired,
        texts: added.slice(paired),
      });
    }
    pos += added.length;
  }
  return ops;
}

/**
 * Lengths of the longest common prefix and suffix of `a` and `b` that do not
 * overlap in either string.
 * @param {string} a
 * @param {string} b
 */
export function commonEnds(a, b) {
  const max = Math.min(a.length, b.length);
  let pre = 0;
  while (pre < max && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < max - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf])
    suf += 1;
  return { pre, suf };
}

/** @param {string} s */
function indentOf(s) {
  const m = /^[\t ]*/.exec(s);
  return m ? m[0] : "";
}

/**
 * A small deterministic wobble so typing does not tick like a metronome.
 * @param {number} n
 */
function jitter(n) {
  return ((n * 7919) % 13) - 6;
}

/**
 * Frames of the edit from `before` to `after`. The total length stays near
 * `budgetMs` at 1x however large the change: characters are typed in larger
 * steps and cursor moves are shortened when there is a lot to do.
 * @param {string|null|undefined} before
 * @param {string|null|undefined} after
 * @param {{ charMs?: number, budgetMs?: number }} [options]
 * @returns {Generator<Frame, void, void>}
 */
export function* typingFrames(before, after, options = {}) {
  const charMs = options.charMs ?? 32;
  const budgetMs = options.budgetMs ?? 5200;
  const ops = planEdits(before, after);
  /** @type {string[]} */
  const buf = splitLines(before);

  // Work to animate: characters typed or selected, lines opened or selected.
  let units = 0;
  for (const op of ops) {
    if (op.kind === "modify") {
      const { pre, suf } = commonEnds(op.from, op.to);
      units += op.from.length - pre - suf + (op.to.length - pre - suf);
    } else if (op.kind === "deleteLines") {
      units += op.count * 4;
    } else {
      for (const t of op.texts) units += t.length - indentOf(t).length + 4;
    }
  }
  const moves = ops.length * 2 + 1;
  const moveMs = Math.max(16, Math.min(260, (budgetMs * 0.3) / moves));
  const typeBudget = budgetMs * 0.7;
  // Characters per step: one at a time while it fits the budget.
  const step = Math.max(1, Math.ceil((units * charMs) / typeBudget));
  const tickMs = Math.max(
    14,
    Math.min(charMs, typeBudget / Math.max(1, units / step)),
  );

  /** @type {Pos|null} */
  let caret = buf.length > 0 ? { line: 0, col: 0 } : null;
  /** @type {Selection|null} */
  let sel = null;
  let active = 0;
  let n = 0;

  /**
   * @param {Frame["action"]} action
   * @param {number} delay
   * @returns {Frame}
   */
  const frame = (action, delay) => ({
    lines: buf.slice(),
    caret: caret ? { ...caret } : null,
    sel: sel ? { from: { ...sel.from }, to: { ...sel.to } } : null,
    activeLine: active,
    action,
    delay: Math.max(0, Math.round(delay)),
  });

  yield frame("start", moveMs * 1.5);

  for (const op of ops) {
    if (op.kind === "modify") {
      const L = op.line;
      const { pre, suf } = commonEnds(op.from, op.to);
      const oldMid = op.from.slice(pre, op.from.length - suf);
      const newMid = op.to.slice(pre, op.to.length - suf);
      const head = op.from.slice(0, pre);
      const tail = op.from.slice(op.from.length - suf);
      active = L;
      caret = { line: L, col: pre };
      sel = null;
      yield frame("move", moveMs);
      if (oldMid.length > 0) {
        for (let c = step; c < oldMid.length + step; c += step) {
          const end = pre + Math.min(c, oldMid.length);
          sel = { from: { line: L, col: pre }, to: { line: L, col: end } };
          caret = { line: L, col: end };
          yield frame("select", tickMs * 0.6);
        }
        buf[L] = head + tail;
        sel = null;
        caret = { line: L, col: pre };
        yield frame("delete", moveMs * 0.8);
      }
      for (let c = step; c < newMid.length + step; c += step) {
        const typed = newMid.slice(0, Math.min(c, newMid.length));
        buf[L] = head + typed + tail;
        caret = { line: L, col: pre + typed.length };
        n += 1;
        yield frame("type", tickMs + jitter(n));
      }
      buf[L] = op.to;
    } else if (op.kind === "deleteLines") {
      const L = op.line;
      const last = L + op.count - 1;
      active = L;
      caret = { line: L, col: 0 };
      sel = null;
      yield frame("move", moveMs);
      for (let r = L; r <= last; r += Math.max(1, Math.ceil(step / 4))) {
        const upTo = Math.min(last, r);
        sel = {
          from: { line: L, col: 0 },
          to: { line: upTo, col: buf[upTo].length },
        };
        caret = { line: upTo, col: buf[upTo].length };
        yield frame("select", tickMs * 3);
      }
      sel = {
        from: { line: L, col: 0 },
        to: { line: last, col: buf[last].length },
      };
      caret = { line: last, col: buf[last].length };
      yield frame("select", moveMs * 0.6);
      buf.splice(L, op.count);
      sel = null;
      if (buf.length === 0) caret = null;
      else if (L < buf.length) caret = { line: L, col: 0 };
      else caret = { line: buf.length - 1, col: buf[buf.length - 1].length };
      active = Math.min(L, Math.max(0, buf.length - 1));
      yield frame("delete", moveMs);
    } else {
      for (let k = 0; k < op.texts.length; k += 1) {
        const at = op.line + k;
        const text = op.texts[k];
        const indent = indentOf(text);
        const body = text.slice(indent.length);
        if (k === 0) {
          // Put the cursor where Enter will open the line: the end of the line
          // above, or the start of the first line when inserting at the top.
          caret =
            at > 0
              ? { line: at - 1, col: buf[at - 1].length }
              : buf.length > 0
                ? { line: 0, col: 0 }
                : null;
          sel = null;
          active = Math.max(0, at - 1);
          yield frame("move", moveMs);
        }
        buf.splice(at, 0, indent);
        caret = { line: at, col: indent.length };
        active = at;
        yield frame("enter", tickMs * 3);
        for (let c = step; c < body.length + step; c += step) {
          const typed = body.slice(0, Math.min(c, body.length));
          buf[at] = indent + typed;
          caret = { line: at, col: indent.length + typed.length };
          n += 1;
          yield frame("type", tickMs + jitter(n));
        }
        buf[at] = text;
      }
    }
  }

  sel = null;
  yield frame("done", 0);
}
