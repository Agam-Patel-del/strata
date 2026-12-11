// @ts-check

import React, { useEffect, useMemo, useState } from "react";
import { computeLineDiff } from "../diff.js";
import { tokenizeCodeLine } from "../highlight.js";
import { ChangeBadge } from "./ChangeBadge.js";

const h = React.createElement;

/**
 * Symbol-only diff viewer with arbitrary two-version comparison (Version A -> Version B),
 * header strip, copy-hash button, formatting-only filter, and layout-matching skeleton state.
 * @param {{
 *   versions?: Array<{ id: number, commit_oid: string, commit_seq: number, change_class: string|null, message: string|null }>,
 *   compareFromId?: number|null,
 *   compareToId?: number|null,
 *   onChangeCompare?: (fromId: number|null, toId: number) => void,
 *   diffData: {
 *     fromVersion: { id?: number, commit_oid: string, path: string, start_line: number, end_line: number }|null,
 *     toVersion: { id?: number, commit_oid: string, path: string, start_line: number, end_line: number, change_class: string|null },
 *     beforeSource: string|null,
 *     afterSource: string|null,
 *   }|null,
 *   edgeReason?: string|null,
 *   loading: boolean,
 * }} props
 */
export function DiffPanel({
  versions = [],
  compareFromId = null,
  compareToId = null,
  onChangeCompare,
  diffData,
  edgeReason = null,
  loading,
}) {
  const [hideWhitespace, setHideWhitespace] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const isFormat = diffData?.toVersion?.change_class === "format";
    setHideWhitespace(isFormat);
    setCopied(false);
  }, [diffData?.toVersion?.commit_oid, diffData?.toVersion?.change_class]);

  const diffLines = useMemo(() => {
    if (!diffData) return [];
    const before =
      hideWhitespace && diffData.beforeSource
        ? diffData.beforeSource
            .split(/\r?\n/)
            .map((l) => l.trim())
            .join("\n")
        : diffData.beforeSource;
    const after =
      hideWhitespace && diffData.afterSource
        ? diffData.afterSource
            .split(/\r?\n/)
            .map((l) => l.trim())
            .join("\n")
        : diffData.afterSource;
    return computeLineDiff(before, after);
  }, [diffData, hideWhitespace]);

  const handleCopyHash = async () => {
    if (!diffData) return;
    try {
      await navigator.clipboard.writeText(diffData.toVersion.commit_oid);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  return h(
    "section",
    { "data-testid": "diff-panel" },
    h(
      "div",
      { className: "section-head" },
      h("h2", { className: "section-title" }, "Symbol-Only Diff"),
      h(
        "div",
        {
          style: {
            display: "flex",
            flexWrap: "wrap",
            gap: "12px",
            alignItems: "center",
          },
        },
        versions.length >= 2 && onChangeCompare
          ? h(
              "div",
              { style: { display: "flex", gap: "8px", alignItems: "center" } },
              h(
                "label",
                { className: "field-label", htmlFor: "diff-from-select" },
                "From (A)",
              ),
              h(
                "select",
                {
                  id: "diff-from-select",
                  className: "input mono",
                  value: String(
                    compareFromId ?? diffData?.fromVersion?.id ?? "",
                  ),
                  onChange: (/** @type {any} */ e) => {
                    const nextFrom = e.target.value
                      ? Number.parseInt(e.target.value, 10)
                      : 0;
                    const targetTo =
                      compareToId ??
                      diffData?.toVersion?.id ??
                      versions[versions.length - 1].id;
                    onChangeCompare(nextFrom, targetTo);
                  },
                },
                h("option", { value: "0" }, "(empty)"),
                versions.map((v) =>
                  h(
                    "option",
                    { key: v.id, value: String(v.id) },
                    `#${v.commit_seq} ${v.commit_oid.slice(0, 7)} (${v.change_class ?? "unknown"})`,
                  ),
                ),
              ),
              h(
                "label",
                { className: "field-label", htmlFor: "diff-to-select" },
                "To (B)",
              ),
              h(
                "select",
                {
                  id: "diff-to-select",
                  className: "input mono",
                  value: String(compareToId ?? diffData?.toVersion?.id ?? ""),
                  onChange: (/** @type {any} */ e) => {
                    const nextTo = Number.parseInt(e.target.value, 10);
                    onChangeCompare(
                      compareFromId ?? diffData?.fromVersion?.id ?? null,
                      nextTo,
                    );
                  },
                },
                versions.map((v) =>
                  h(
                    "option",
                    { key: v.id, value: String(v.id) },
                    `#${v.commit_seq} ${v.commit_oid.slice(0, 7)} (${v.change_class ?? "unknown"})`,
                  ),
                ),
              ),
            )
          : null,
        diffData
          ? h(
              "label",
              {
                className: "muted",
                style: {
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                },
              },
              h("input", {
                type: "checkbox",
                checked: hideWhitespace,
                onChange: (/** @type {any} */ e) =>
                  setHideWhitespace(e.target.checked),
              }),
              "Hide whitespace and formatting changes",
            )
          : null,
      ),
    ),
    loading
      ? h(
          "div",
          null,
          h("div", { className: "skeleton-line", style: { width: "45%" } }),
          h("div", {
            className: "skeleton-line",
            style: { width: "100%", height: "140px" },
          }),
        )
      : !diffData
        ? h(
            "p",
            { className: "empty-prose" },
            "Select a commit on the timeline to inspect the symbol-only diff.",
          )
        : h(
            "div",
            null,
            h(
              "div",
              { className: "diff-header" },
              h(
                "div",
                {
                  style: { display: "flex", alignItems: "center", gap: "8px" },
                },
                h(ChangeBadge, {
                  changeClass: diffData.toVersion.change_class ?? "unknown",
                }),
                h(
                  "span",
                  { className: "mono" },
                  `${diffData.fromVersion ? diffData.fromVersion.commit_oid.slice(0, 7) : "root"} -> ${diffData.toVersion.commit_oid.slice(0, 7)}`,
                ),
                h(
                  "span",
                  { className: "mono muted" },
                  `${diffData.toVersion.path}:${diffData.toVersion.start_line}-${diffData.toVersion.end_line}`,
                ),
              ),
              h(
                "div",
                {
                  style: { display: "flex", alignItems: "center", gap: "8px" },
                },
                edgeReason
                  ? h("span", { className: "mono muted" }, edgeReason)
                  : null,
                h(
                  "button",
                  {
                    type: "button",
                    className: "btn-secondary btn-compact",
                    onClick: () => void handleCopyHash(),
                  },
                  copied ? "Copied" : "Copy hash",
                ),
              ),
            ),
            diffLines.length === 0
              ? h(
                  "p",
                  { className: "empty-prose" },
                  "Source unavailable. Serve with a repository path to stream git blob slices.",
                )
              : h(
                  "div",
                  { className: "diff-view" },
                  diffLines.map((line, idx) =>
                    h(
                      "div",
                      { key: idx, className: `diff-line diff-${line.kind}` },
                      h("span", { className: "diff-ln" }, line.oldLine ?? ""),
                      h("span", { className: "diff-ln" }, line.newLine ?? ""),
                      h(
                        "span",
                        null,
                        line.kind === "add"
                          ? "+"
                          : line.kind === "remove"
                            ? "-"
                            : " ",
                      ),
                      h(
                        "code",
                        null,
                        tokenizeCodeLine(line.text).map((tok, tIdx) =>
                          tok.type === "plain"
                            ? tok.text
                            : h(
                                "span",
                                { key: tIdx, className: `tok-${tok.type}` },
                                tok.text,
                              ),
                        ),
                      ),
                    ),
                  ),
                ),
          ),
  );
}
