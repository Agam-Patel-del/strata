// @ts-check

import React, { useMemo, useState } from "react";
import { classInfo } from "../classes.js";
import { computeLineDiff } from "../diff.js";
import { formatDate, shortOid, subjectOf } from "../format.js";
import { tokenizeCodeLine } from "../highlight.js";
import { Icon } from "./Icon.js";
import { TypingView } from "./TypingView.js";

const h = React.createElement;

/** Unchanged runs longer than this fold to a "N unchanged lines" row. */
const FOLD_AFTER = 8;
/** Context lines kept on each side of a fold. */
const FOLD_CONTEXT = 3;

/**
 * Five blocks in proportion of added to removed lines, as code hosts show.
 * @param {number} added
 * @param {number} removed
 * @returns {Array<'add'|'del'|'none'>}
 */
function statBlocks(added, removed) {
  const total = added + removed;
  if (total === 0) return ["none", "none", "none", "none", "none"];
  let a = Math.round((added / total) * 5);
  if (added > 0 && a === 0) a = 1;
  if (removed > 0 && a === 5) a = 4;
  return Array.from({ length: 5 }, (_, i) => (i < a ? "add" : "del"));
}

/**
 * One line of code with syntax colors.
 * @param {{ text: string }} props
 */
export function CodeText({ text }) {
  const tokens = tokenizeCodeLine(text);
  if (tokens.length === 0) return h("span", null, text || " ");
  return h(
    React.Fragment,
    null,
    tokens.map((t, i) =>
      t.type === "plain"
        ? t.text
        : h("span", { key: i, className: `tok-${t.type}` }, t.text),
    ),
  );
}

/**
 * @typedef {{ id: number, commit_oid: string, commit_seq: number, change_class: string|null, authored_at?: number, author_name?: string|null, message?: string|null }} DiffVersion
 */

/**
 * The symbol's source between two versions (A, B), as a unified diff with the
 * file's line numbers. Long unchanged runs fold; whitespace-only differences
 * can be hidden.
 * @param {{
 *   versions: DiffVersion[],
 *   compareFromId: number|null,
 *   compareToId: number|null,
 *   onChangeCompare: (fromId: number|null, toId: number) => void,
 *   diffData: any,
 *   loading?: boolean,
 *   animate?: boolean,
 *   mode?: 'diff'|'typing',
 *   onMode?: (mode: 'diff'|'typing') => void,
 *   speed?: number,
 *   onTypingDone?: (toVersionId: number|null) => void,
 * }} props
 */
export function DiffPanel({
  versions,
  compareFromId,
  compareToId,
  onChangeCompare,
  diffData,
  loading = false,
  animate = false,
  mode = "diff",
  onMode,
  speed = 1,
  onTypingDone,
}) {
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [unfolded, setUnfolded] = useState(
    /** @type {Set<number>} */ (new Set()),
  );

  const before = diffData?.beforeSource ?? "";
  const after = diffData?.afterSource ?? "";
  const lines = useMemo(() => {
    if (!ignoreWhitespace) return computeLineDiff(before, after);
    const norm = (/** @type {string} */ s) =>
      s
        .split(/\r?\n/)
        .map((l) => l.trim().replace(/\s+/g, " "))
        .join("\n");
    // Diff the normalized text, then show each line as it is in B (or A).
    const a = before.split(/\r?\n/);
    const b = after.split(/\r?\n/);
    return computeLineDiff(norm(before), norm(after)).map((d) => ({
      ...d,
      text:
        d.kind === "remove"
          ? (a[(d.oldLine ?? 1) - 1] ?? d.text)
          : (b[(d.newLine ?? 1) - 1] ?? d.text),
    }));
  }, [before, after, ignoreWhitespace]);

  const added = lines.filter((l) => l.kind === "add").length;
  const removed = lines.filter((l) => l.kind === "remove").length;
  const whitespaceOnly =
    before !== after &&
    before.replace(/\s+/g, "") === after.replace(/\s+/g, "");

  const fromStart = diffData?.fromVersion?.start_line ?? 1;
  const toStart = diffData?.toVersion?.start_line ?? 1;

  // Fold long runs of context.
  /** @type {Array<{ type: 'line', line: import("../diff.js").DiffLine } | { type: 'fold', id: number, count: number, lines: import("../diff.js").DiffLine[] }>} */
  const blocks = [];
  for (let i = 0; i < lines.length;) {
    if (lines[i].kind !== "context") {
      blocks.push({ type: "line", line: lines[i] });
      i += 1;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].kind === "context") j += 1;
    const run = lines.slice(i, j);
    const atStart = i === 0;
    const atEnd = j === lines.length;
    const keepHead = atStart ? 0 : FOLD_CONTEXT;
    const keepTail = atEnd ? 0 : FOLD_CONTEXT;
    if (
      run.length > FOLD_AFTER + keepHead + keepTail &&
      !unfolded.has(i) &&
      lines.length > 1
    ) {
      for (const l of run.slice(0, keepHead))
        blocks.push({ type: "line", line: l });
      const hidden = run.slice(keepHead, run.length - keepTail);
      blocks.push({ type: "fold", id: i, count: hidden.length, lines: hidden });
      for (const l of run.slice(run.length - keepTail))
        blocks.push({ type: "line", line: l });
    } else {
      for (const l of run) blocks.push({ type: "line", line: l });
    }
    i = j;
  }

  // Indentation every visible non-empty line shares (method bodies sit two or
  // three levels deep); dropped so the code starts near the left edge.
  let commonIndent = Infinity;
  for (const b of blocks) {
    if (b.type !== "line" || !b.line.text.trim()) continue;
    commonIndent = Math.min(
      commonIndent,
      b.line.text.length - b.line.text.trimStart().length,
    );
  }
  if (!Number.isFinite(commonIndent)) commonIndent = 0;

  const newestFirst = [...versions].reverse();
  const versionLabel = (/** @type {DiffVersion} */ v) =>
    `${shortOid(v.commit_oid).slice(0, 7)} · ${formatDate(v.authored_at)} · ${classInfo(v.change_class).label} — ${subjectOf(v.message).slice(0, 48)}`;

  const renderLine = (
    /** @type {import("../diff.js").DiffLine} */ l,
    /** @type {string|number} */ key,
  ) =>
    h(
      "div",
      { key, className: `diff-line is-${l.kind}` },
      h(
        "span",
        { className: "diff-num mono" },
        l.oldLine !== null ? String(fromStart + l.oldLine - 1) : "",
      ),
      h(
        "span",
        { className: "diff-num mono" },
        l.newLine !== null ? String(toStart + l.newLine - 1) : "",
      ),
      h(
        "span",
        { className: "diff-sign mono", "aria-hidden": "true" },
        l.kind === "add" ? "+" : l.kind === "remove" ? "−" : " ",
      ),
      h(
        "code",
        { className: "diff-code" },
        h(CodeText, {
          text: l.text.slice(
            Math.min(commonIndent, l.text.length - l.text.trimStart().length),
          ),
        }),
      ),
    );

  return h(
    "section",
    { className: "diff", "aria-label": "Symbol-Only Diff" },
    h(
      "header",
      { className: "diff-head" },
      h(
        "div",
        { className: "diff-title" },
        h("h3", null, "Symbol-Only Diff"),
        h(
          "span",
          { className: "diff-stat mono" },
          h("span", { className: "stat-add" }, `+${added}`),
          h("span", { className: "stat-del" }, `−${removed}`),
          h(
            "span",
            { className: "stat-blocks", "aria-hidden": "true" },
            statBlocks(added, removed).map((k, i) =>
              h("span", { key: i, className: `stat-block is-${k}` }),
            ),
          ),
        ),
        whitespaceOnly
          ? h("span", { className: "pill diff-note" }, "whitespace only")
          : null,
        onMode
          ? h(
              "span",
              {
                className: "segmented diff-mode",
                role: "group",
                "aria-label": "Show the change as",
              },
              [
                ["diff", "Diff", "diff"],
                ["typing", "Typing", "type"],
              ].map(([id, label, icon]) =>
                h(
                  "button",
                  {
                    key: id,
                    type: "button",
                    "aria-pressed": mode === id ? "true" : "false",
                    onClick: () => onMode(/** @type {'diff'|'typing'} */ (id)),
                    title:
                      id === "typing"
                        ? "Watch the change being typed"
                        : "Changed lines, marked",
                  },
                  h(Icon, { name: icon, size: 13 }),
                  label,
                ),
              ),
            )
          : null,
      ),
      h(
        "div",
        { className: "diff-pickers" },
        h(
          "label",
          { className: "picker" },
          h("span", { className: "picker-label" }, "From (A)"),
          h(
            "span",
            { className: "select" },
            h(
              "select",
              {
                value: compareFromId === null ? "" : String(compareFromId),
                onChange: (/** @type {any} */ e) =>
                  compareToId !== null &&
                  onChangeCompare(
                    e.target.value === "" ? 0 : Number(e.target.value),
                    compareToId,
                  ),
              },
              h("option", { value: "0" }, "∅ nothing (before it existed)"),
              newestFirst.map((v) =>
                h(
                  "option",
                  { key: v.id, value: String(v.id) },
                  versionLabel(v),
                ),
              ),
            ),
            h(Icon, {
              name: "chevronDown",
              size: 12,
              className: "select-caret",
            }),
          ),
        ),
        h(Icon, { name: "arrowRight", size: 14, className: "picker-arrow" }),
        h(
          "label",
          { className: "picker" },
          h("span", { className: "picker-label" }, "To (B)"),
          h(
            "span",
            { className: "select" },
            h(
              "select",
              {
                value: compareToId === null ? "" : String(compareToId),
                onChange: (/** @type {any} */ e) =>
                  onChangeCompare(compareFromId, Number(e.target.value)),
              },
              newestFirst.map((v) =>
                h(
                  "option",
                  { key: v.id, value: String(v.id) },
                  versionLabel(v),
                ),
              ),
            ),
            h(Icon, {
              name: "chevronDown",
              size: 12,
              className: "select-caret",
            }),
          ),
        ),
      ),
    ),
    h(
      "div",
      { className: "diff-frame" },
      !(mode === "typing" && diffData && lines.length > 0)
        ? h(
            "div",
            { className: "diff-frame-head" },
            h(
              "span",
              { className: "diff-frame-path mono" },
              h(Icon, { name: "file", size: 13 }),
              diffData?.toVersion?.path ?? "",
              diffData?.toVersion
                ? h(
                    "span",
                    { className: "dim" },
                    `:${diffData.toVersion.start_line}–${diffData.toVersion.end_line}`,
                  )
                : null,
            ),
            h(
              "label",
              { className: "switch" },
              h("input", {
                type: "checkbox",
                role: "switch",
                checked: ignoreWhitespace,
                onChange: (/** @type {any} */ e) =>
                  setIgnoreWhitespace(e.target.checked),
              }),
              h("span", { className: "switch-track", "aria-hidden": "true" }),
              h("span", null, "Ignore whitespace"),
            ),
          )
        : null,
      mode === "typing" && diffData && lines.length > 0
        ? h(
            "div",
            { className: "diff-body is-typing-host" },
            h(TypingView, {
              // A new pair of versions starts a new playback.
              key: `${diffData.fromVersion?.id ?? 0}-${diffData.toVersion?.id ?? 0}`,
              before: diffData.beforeSource ?? null,
              after: diffData.afterSource ?? null,
              startLine: diffData.toVersion?.start_line ?? 1,
              speed,
              onDone: () => onTypingDone?.(diffData.toVersion?.id ?? null),
            }),
          )
        : h(
            "div",
            {
              // Remounted per version, so changed lines play their entrance again.
              key: diffData?.toVersion?.id ?? "none",
              className: `diff-body${loading ? " is-loading" : ""}${animate ? " is-replay" : ""}`,
              "aria-busy": loading ? "true" : "false",
            },
            !diffData && !loading
              ? h(
                  "p",
                  { className: "diff-empty" },
                  "Select a version to see what changed.",
                )
              : lines.length === 0
                ? h(
                    "p",
                    { className: "diff-empty" },
                    loading ? "Loading…" : "No source for these versions.",
                  )
                : blocks.map((b, i) =>
                    b.type === "line"
                      ? renderLine(b.line, i)
                      : h(
                          "button",
                          {
                            key: `fold-${b.id}`,
                            type: "button",
                            className: "diff-fold mono",
                            onClick: () =>
                              setUnfolded((prev) => new Set(prev).add(b.id)),
                          },
                          h(Icon, { name: "chevronsUpDown", size: 12 }),
                          `${b.count} unchanged ${b.count === 1 ? "line" : "lines"}`,
                        ),
                  ),
            diffData?.partial
              ? h(
                  "p",
                  { className: "diff-partial" },
                  "Source unavailable for part of this range (partial data).",
                )
              : null,
          ),
    ),
  );
}
