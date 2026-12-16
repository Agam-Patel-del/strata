// @ts-check

import React from "react";
import { formatInt, shortOid } from "../format.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/** What each stage does, for the "behind" list. */
const STAGE_LABELS = /** @type {Record<string, string>} */ ({
  symbols: "Symbols",
  lineage: "Lineage",
  classification: "Change classes",
  cochange: "Co-change",
  imports: "Imports",
  szz: "SZZ (bug-fix blame)",
  suspects: "Suspects",
});

/**
 * Index health: how far the index is from the repository, which stages are
 * behind, and every kind of recorded issue. Shown in a drawer.
 * @param {{
 *   status: {
 *     headOid: string|null,
 *     lastIndexedOid: string|null,
 *     commitCount: number,
 *     issueCount: number,
 *     stagesBehind?: Record<string, number>,
 *     issuesByStage?: Array<{ stage: string, kind: string, count: number }>,
 *   }|null,
 *   onClose?: () => void,
 * }} props
 */
export function StatusPanel({ status, onClose }) {
  const issues = status?.issuesByStage ?? [];
  const behind = Object.entries(status?.stagesBehind ?? {}).filter(
    ([, n]) => n > 0,
  );
  const upToDate = status && status.headOid === status.lastIndexedOid;
  const maxIssue = Math.max(1, ...issues.map((i) => i.count));

  return h(
    "div",
    { className: "drawer", role: "dialog", "aria-label": "Index status" },
    h(
      "header",
      { className: "drawer-head" },
      h(
        "div",
        { className: "drawer-title" },
        h(
          "span",
          {
            className: `drawer-icon${status && status.issueCount > 0 ? " is-warn" : ""}`,
          },
          h(Icon, {
            name: status && status.issueCount > 0 ? "alert" : "shield",
            size: 18,
          }),
        ),
        h("h2", null, "Index health"),
      ),
      onClose
        ? h(
            "button",
            {
              type: "button",
              className: "icon-btn drawer-close",
              onClick: onClose,
              "aria-label": "Close",
            },
            h(Icon, { name: "x" }),
          )
        : null,
    ),
    !status
      ? h(
          "p",
          { className: "drawer-empty" },
          "No index status loaded yet. Run strata index . in a repository, then reload.",
        )
      : h(
          React.Fragment,
          null,
          h(
            "dl",
            { className: "drawer-facts" },
            h(
              "div",
              null,
              h("dt", null, "indexed commits"),
              h("dd", { className: "mono" }, formatInt(status.commitCount)),
            ),
            h(
              "div",
              null,
              h("dt", null, "indexed HEAD"),
              h("dd", { className: "mono" }, shortOid(status.lastIndexedOid)),
            ),
            h(
              "div",
              null,
              h("dt", null, "repository HEAD"),
              h(
                "dd",
                { className: "mono" },
                shortOid(status.headOid),
                upToDate
                  ? h("span", { className: "pill is-ok" }, "up to date")
                  : h(
                      "span",
                      { className: "pill is-warn" },
                      "run strata index",
                    ),
              ),
            ),
          ),
          h("h3", null, "Stages"),
          behind.length === 0
            ? h(
                "p",
                { className: "drawer-ok" },
                "Every stage has caught up with the indexed history.",
              )
            : h(
                "ul",
                { className: "drawer-behind" },
                behind.map(([stage, n]) =>
                  h(
                    "li",
                    { key: stage },
                    h("span", null, STAGE_LABELS[stage] ?? stage),
                    h(
                      "span",
                      { className: "mono warn" },
                      `${n} commits behind`,
                    ),
                  ),
                ),
              ),
          h("h3", null, `Recorded issues · ${formatInt(status.issueCount)}`),
          h(
            "p",
            { className: "drawer-note" },
            "Inputs Strata skipped or could only partly read. They are expected on real repositories and are never silently dropped: histories they touch are marked partial.",
          ),
          issues.length === 0
            ? h("p", { className: "drawer-ok" }, "None.")
            : h(
                "ul",
                { className: "drawer-issues" },
                issues.map((i) =>
                  h(
                    "li",
                    { key: `${i.stage}/${i.kind}` },
                    h("span", { className: "issue-kind mono" }, i.kind),
                    h("span", { className: "issue-stage" }, i.stage),
                    h("span", {
                      className: "issue-bar",
                      style: { width: `${(i.count / maxIssue) * 100}%` },
                    }),
                    h(
                      "span",
                      { className: "issue-n mono" },
                      formatInt(i.count),
                    ),
                  ),
                ),
              ),
        ),
  );
}
