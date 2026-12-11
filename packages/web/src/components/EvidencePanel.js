// @ts-check

import React from "react";
import { ChangeBadge } from "./ChangeBadge.js";

const h = React.createElement;

/**
 * Right-hand inspector showing suspects (with score meter + receipt rows),
 * lineage edge reasons/scores, and refactor attributions.
 * @param {{
 *   edges: Array<{ from_version: number|null, to_version: number, type: string, score: number, reason: string }>,
 *   refactors: Array<{ commitOid: string, impactScore: number, linesMoved: number, symbolsTouched: number, evidence: Array<{ kind: string, detail: string }> }>,
 *   suspects: Array<{ commitOid: string, rank: number, score: number, label: string, message: string|null, evidence: Array<{ kind: string, weight: number, detail: string }> }>,
 * }} props
 */
export function EvidencePanel({ edges, refactors, suspects }) {
  return h(
    "aside",
    { className: "inspector", "data-testid": "evidence-panel" },
    h("h2", { className: "panel-heading" }, "Suspects"),
    h(
      "p",
      { className: "muted", style: { marginTop: 0 } },
      "Ranked by evidence. Not proof of cause.",
    ),
    suspects.length === 0
      ? h("p", { className: "muted" }, "No regression suspects ranked.")
      : suspects.map((s) =>
          h(
            "div",
            { key: s.commitOid, className: "evidence-block" },
            h(
              "div",
              {
                style: {
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                },
              },
              h(
                "span",
                null,
                h(
                  "span",
                  { className: "mono", style: { fontWeight: 600 } },
                  `#${s.rank} ${s.commitOid.slice(0, 7)}`,
                ),
                " ",
                h(
                  "span",
                  { className: "status-badge is-partial" },
                  s.label || "suspect",
                ),
              ),
              h("span", { className: "mono tabular" }, s.score.toFixed(3)),
            ),
            h(
              "div",
              { className: "score-row" },
              h(
                "div",
                { className: "score-meter" },
                h("div", {
                  className: "score-meter-fill",
                  style: {
                    width: `${Math.min(100, Math.round(s.score * 100))}%`,
                  },
                }),
              ),
            ),
            h(
              "ul",
              { className: "receipt-list" },
              s.evidence.map((ev, idx) =>
                h(
                  "li",
                  { key: idx, className: "receipt-row" },
                  h("span", { className: "receipt-key" }, ev.kind),
                  h("span", { className: "receipt-val" }, ev.detail),
                ),
              ),
            ),
          ),
        ),
    h("h3", { className: "eyebrow" }, `Lineage Edges (${edges.length})`),
    edges.length === 0
      ? h("p", { className: "muted" }, "No lineage edges.")
      : h(
          "ul",
          { className: "receipt-list" },
          edges.slice(0, 25).map((e, idx) =>
            h(
              "li",
              { key: idx, className: "receipt-row" },
              h(ChangeBadge, {
                changeClass:
                  e.type === "merged" || e.type === "split"
                    ? "refactor"
                    : e.type === "renamed"
                      ? "rename"
                      : e.type === "moved"
                        ? "move"
                        : "behavior",
              }),
              h(
                "span",
                { className: "receipt-val" },
                `${e.score.toFixed(2)} · ${e.reason}`,
              ),
            ),
          ),
        ),
    h(
      "h3",
      { className: "eyebrow" },
      `Refactor Attribution (${refactors.length})`,
    ),
    refactors.length === 0
      ? h("p", { className: "muted" }, "No refactor commits recorded.")
      : h(
          "ul",
          { className: "receipt-list" },
          refactors.map((r) =>
            h(
              "li",
              { key: r.commitOid, className: "receipt-row" },
              h("span", { className: "mono" }, r.commitOid.slice(0, 7)),
              h(
                "span",
                { className: "receipt-val" },
                `impact ${r.impactScore} · ${r.linesMoved} lines`,
              ),
            ),
          ),
        ),
  );
}
