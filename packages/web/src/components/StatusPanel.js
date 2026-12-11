// @ts-check

import React from "react";

const h = React.createElement;

/**
 * Plain table view of index status and recorded issues grouped by stage/kind.
 * @param {{
 *   status: {
 *     headOid: string|null,
 *     lastIndexedOid: string|null,
 *     commitCount: number,
 *     issueCount: number,
 *     issuesByStage?: Array<{ stage: string, kind: string, count: number }>,
 *   }|null,
 * }} props
 */
export function StatusPanel({ status }) {
  if (!status) {
    return h(
      "p",
      { className: "empty-prose" },
      "No index status loaded yet. Run strata index . in a repository, then reload.",
    );
  }

  const issues = status.issuesByStage ?? [];

  return h(
    "section",
    { "data-testid": "status-panel" },
    h("h2", { className: "section-title" }, "Index Status"),
    h(
      "table",
      { className: "data-table", style: { marginTop: "12px" } },
      h(
        "thead",
        null,
        h(
          "tr",
          null,
          h("th", null, "Metric"),
          h("th", { className: "num" }, "Value"),
        ),
      ),
      h(
        "tbody",
        null,
        h(
          "tr",
          null,
          h("td", null, "HEAD commit"),
          h(
            "td",
            { className: "num mono" },
            status.headOid ? status.headOid.slice(0, 7) : "(none)",
          ),
        ),
        h(
          "tr",
          null,
          h("td", null, "Last indexed commit"),
          h(
            "td",
            { className: "num mono" },
            status.lastIndexedOid
              ? status.lastIndexedOid.slice(0, 7)
              : "(none)",
          ),
        ),
        h(
          "tr",
          null,
          h("td", null, "Indexed commits"),
          h("td", { className: "num tabular" }, status.commitCount),
        ),
        h(
          "tr",
          null,
          h("td", null, "Recorded index issues"),
          h("td", { className: "num tabular" }, status.issueCount),
        ),
      ),
    ),
    h("h3", { className: "eyebrow" }, "Issues by stage and kind"),
    issues.length === 0
      ? h("p", { className: "muted" }, "No index issues recorded.")
      : h(
          "table",
          { className: "data-table" },
          h(
            "thead",
            null,
            h(
              "tr",
              null,
              h("th", null, "Stage"),
              h("th", null, "Kind"),
              h("th", { className: "num" }, "Count"),
            ),
          ),
          h(
            "tbody",
            null,
            issues.map((row, idx) =>
              h(
                "tr",
                { key: idx },
                h("td", { className: "mono" }, row.stage),
                h("td", { className: "mono" }, row.kind),
                h("td", { className: "num tabular" }, row.count),
              ),
            ),
          ),
        ),
  );
}
