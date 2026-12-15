// @ts-check

import React, { useState } from "react";
import { EVIDENCE_LABELS, classInfo } from "../classes.js";
import { formatDate, shortOid, subjectOf } from "../format.js";
import { CollapseButton } from "./PanelStrip.js";

const h = React.createElement;

/**
 * @typedef {{ commitOid: string, commitSeq: number, authorName: string|null, authoredAt: number, message: string|null, changeClass: string|null, score: number, rank: number, evidence: Array<{ kind: string, weight: number, detail: string }> }} Suspect
 * @typedef {{ commitOid: string, commitSeq: number, authorName: string|null, authoredAt: number, message: string|null, impactScore: number, linesMoved: number, symbolsTouched: number, filesTouched: number, edgeTypes: string[], evidence: Array<{ kind: string, detail: string }> }} Refactor
 */

/**
 * Right column: ranked regression suspects with the evidence behind each score,
 * and the structural events (renames, moves, splits, merges) in the history.
 * @param {{
 *   suspects: Suspect[],
 *   refactors?: Refactor[],
 *   edges?: unknown[],
 *   selectedOid?: string|null,
 *   onSelectCommit?: (oid: string) => void,
 *   onCollapse?: () => void,
 * }} props
 */
export function EvidencePanel({
  suspects,
  refactors = [],
  selectedOid = null,
  onSelectCommit,
  onCollapse,
}) {
  const [expanded, setExpanded] = useState(/** @type {string|null} */ (null));
  const [showAll, setShowAll] = useState(false);
  const maxScore = Math.max(0.0001, ...suspects.map((s) => s.score));
  const list = showAll ? suspects : suspects.slice(0, 12);

  return h(
    "aside",
    { className: "side", "aria-label": "Evidence" },
    h(
      "section",
      { className: "side-block" },
      h(
        "header",
        { className: "side-head" },
        h("h2", null, "Suspects"),
        h("span", { className: "side-count mono" }, String(suspects.length)),
        onCollapse
          ? h(CollapseButton, {
              side: "right",
              label: "suspects",
              shortcut: "]",
              onClick: onCollapse,
            })
          : null,
      ),
      h(
        "p",
        { className: "side-honesty" },
        "Ranked by evidence. Not proof of cause.",
        h("span", null, " Confirm with "),
        h("code", null, "strata bisect"),
        ".",
      ),
      suspects.length === 0
        ? h(
            "p",
            { className: "side-empty" },
            "No suspects: no change to this symbol carries regression evidence.",
          )
        : h(
            "ol",
            { className: "suspects" },
            list.map((s, idx) => {
              const open = expanded === s.commitOid;
              const info = classInfo(s.changeClass);
              return h(
                "li",
                {
                  key: s.commitOid,
                  className: `suspect${s.commitOid === selectedOid ? " is-selected" : ""}${open ? " is-open" : ""}`,
                  style: { "--i": String(Math.min(idx, 12)) },
                },
                h(
                  "button",
                  {
                    type: "button",
                    className: "suspect-main",
                    onClick: () => onSelectCommit?.(s.commitOid),
                    title: "Show this layer",
                  },
                  h("span", { className: "suspect-rank" }, String(s.rank)),
                  h(
                    "span",
                    { className: "suspect-body" },
                    h(
                      "span",
                      { className: "suspect-subject" },
                      subjectOf(s.message) || shortOid(s.commitOid),
                    ),
                    h(
                      "span",
                      { className: "suspect-meta mono" },
                      h(
                        "span",
                        { className: `suspect-cls cls-${info.id}` },
                        info.label.toLowerCase(),
                      ),
                      ` ${shortOid(s.commitOid)} · ${formatDate(s.authoredAt)} · ${s.authorName ?? ""}`,
                    ),
                    h(
                      "span",
                      {
                        className: "evbar",
                        style: { width: `${(s.score / maxScore) * 100}%` },
                        "aria-hidden": "true",
                      },
                      s.evidence.map((e, i) =>
                        h("span", {
                          key: i,
                          className: `evbar-seg ev-${e.kind}`,
                          style: { flexGrow: Math.max(0.0001, e.weight) },
                        }),
                      ),
                    ),
                  ),
                  h(
                    "span",
                    { className: "suspect-score mono" },
                    s.score.toFixed(2),
                  ),
                ),
                h(
                  "button",
                  {
                    type: "button",
                    className: "suspect-why",
                    "aria-expanded": open ? "true" : "false",
                    onClick: () => setExpanded(open ? null : s.commitOid),
                  },
                  open
                    ? "Hide evidence"
                    : `Why? · ${s.evidence.length} signals`,
                ),
                open
                  ? h(
                      "ul",
                      { className: "evidence" },
                      s.evidence.map((e, i) =>
                        h(
                          "li",
                          { key: i },
                          h("span", {
                            className: `ev-dot ev-${e.kind}`,
                            "aria-hidden": "true",
                          }),
                          h(
                            "span",
                            { className: "ev-kind" },
                            EVIDENCE_LABELS[e.kind] ?? e.kind,
                          ),
                          h(
                            "span",
                            { className: "ev-weight mono" },
                            `+${e.weight.toFixed(2)}`,
                          ),
                          h("span", { className: "ev-detail" }, e.detail),
                        ),
                      ),
                    )
                  : null,
              );
            }),
          ),
      suspects.length > 12 && !showAll
        ? h(
            "button",
            {
              type: "button",
              className: "side-more",
              onClick: () => setShowAll(true),
            },
            `Show all ${suspects.length}`,
          )
        : null,
    ),
    refactors.length > 0
      ? h(
          "section",
          { className: "side-block" },
          h(
            "header",
            { className: "side-head" },
            h("h2", null, "Structural events"),
            h(
              "span",
              { className: "side-count mono" },
              String(refactors.length),
            ),
          ),
          h(
            "ul",
            { className: "refactors" },
            refactors.slice(0, 10).map((r) =>
              h(
                "li",
                { key: r.commitOid },
                h(
                  "button",
                  {
                    type: "button",
                    className: "refactor",
                    onClick: () => onSelectCommit?.(r.commitOid),
                  },
                  h(
                    "span",
                    { className: "refactor-types" },
                    r.edgeTypes.map((t) =>
                      h("span", { key: t, className: `layer-tag tag-${t}` }, t),
                    ),
                  ),
                  h(
                    "span",
                    { className: "refactor-subject" },
                    subjectOf(r.message) || shortOid(r.commitOid),
                  ),
                  h(
                    "span",
                    { className: "refactor-meta mono" },
                    `${shortOid(r.commitOid)} · ${formatDate(r.authoredAt)} · ${r.symbolsTouched} symbols in ${r.filesTouched} files`,
                  ),
                ),
              ),
            ),
          ),
        )
      : null,
  );
}
