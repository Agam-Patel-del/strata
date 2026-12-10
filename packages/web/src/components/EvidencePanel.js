// @ts-check

import React from "react";

const h = React.createElement;

/**
 * Evidence panel displaying lineage edge reasons/scores, refactor attributions,
 * and ranked regression suspects (explicitly labeled as suspects, never causes).
 * @param {{
 *   edges: Array<{ from_version: number|null, to_version: number, type: string, score: number, reason: string }>,
 *   refactors: Array<{ commitOid: string, impactScore: number, linesMoved: number, symbolsTouched: number, evidence: Array<{ kind: string, detail: string }> }>,
 *   suspects: Array<{ commitOid: string, rank: number, score: number, label: string, message: string|null, evidence: Array<{ kind: string, weight: number, detail: string }> }>,
 * }} props
 */
export function EvidencePanel({ edges, refactors, suspects }) {
  return h(
    "section",
    { className: "panel", "data-testid": "evidence-panel" },
    h(
      "div",
      { className: "panel-header" },
      h("h2", null, "Evidence & Suspects"),
      h(
        "span",
        { className: "muted" },
        "Correlation is not causation — use bisect to confirm failure introduction.",
      ),
    ),
    h("h3", null, `Regression Suspects (${suspects.length})`),
    suspects.length === 0
      ? h("p", { className: "muted" }, "No regression suspects ranked.")
      : h(
          "ul",
          { className: "evidence-list" },
          suspects.map((s) =>
            h(
              "li",
              { key: s.commitOid, className: "evidence-item" },
              h(
                "div",
                { className: "evidence-title" },
                h("span", { className: "suspect-tag" }, s.label || "suspect"),
                h("strong", null, ` #${s.rank} ${s.commitOid.slice(0, 8)}`),
                h(
                  "span",
                  { className: "muted" },
                  ` score ${s.score.toFixed(3)}`,
                ),
              ),
              h(
                "ul",
                { className: "sub-evidence" },
                s.evidence.map((ev, idx) =>
                  h("li", { key: idx }, `${ev.kind}: ${ev.detail}`),
                ),
              ),
            ),
          ),
        ),
    h("h3", null, `Lineage Edge Evidence (${edges.length})`),
    edges.length === 0
      ? h("p", { className: "muted" }, "No lineage edges.")
      : h(
          "ul",
          { className: "evidence-list" },
          edges
            .slice(0, 25)
            .map((e, idx) =>
              h(
                "li",
                { key: idx, className: "evidence-item" },
                h(
                  "span",
                  { className: "class-pill" },
                  `${e.type} (${e.score.toFixed(2)})`,
                ),
                " ",
                e.reason,
              ),
            ),
        ),
    h("h3", null, `Refactor Attribution (${refactors.length})`),
    refactors.length === 0
      ? h("p", { className: "muted" }, "No refactor commits recorded.")
      : h(
          "ul",
          { className: "evidence-list" },
          refactors.map((r) =>
            h(
              "li",
              { key: r.commitOid, className: "evidence-item" },
              h("strong", null, r.commitOid.slice(0, 8)),
              ` · impact ${r.impactScore} · ${r.evidence.map((ev) => ev.detail).join("; ")}`,
            ),
          ),
        ),
  );
}
