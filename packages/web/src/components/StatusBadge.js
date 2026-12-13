// @ts-check

import React from "react";

const h = React.createElement;

/**
 * Display index completeness or partial-data warning badge. With `scope`
 * "symbol" the issues are those touching the open symbol's history; otherwise
 * they are the whole index's. `behind` is how many indexed commits the slowest
 * stage has yet to process (an SZZ run stopped by its per-run limits, say).
 * @param {{ partial: boolean, issueCount?: number, issueKinds?: Array<{ kind: string, count: number }>, truncated?: boolean, behind?: number, scope?: "symbol"|"index" }} props
 */
export function StatusBadge({
  partial,
  issueCount = 0,
  issueKinds = [],
  truncated = false,
  behind = 0,
  scope = "index",
}) {
  if (!partial && issueCount === 0 && !truncated && behind === 0) {
    return h(
      "span",
      { className: "status-badge", "data-testid": "status-badge-ok" },
      scope === "symbol" ? "Complete history" : "Complete index",
    );
  }

  const reasons = [];
  if (issueCount > 0) {
    reasons.push(
      scope === "symbol"
        ? `${issueCount} issue(s) in this history`
        : `${issueCount} index issue(s)`,
    );
  }
  if (behind > 0) reasons.push(`analysis ${behind} commit(s) behind`);
  if (truncated) reasons.push("truncated");
  if (partial && reasons.length === 0) reasons.push("query budget reached");

  return h(
    "span",
    {
      className: "status-badge is-partial",
      "data-testid": "partial-data-badge",
      title: [
        reasons.join(", "),
        ...issueKinds.map((k) => `${k.kind}: ${k.count}`),
      ].join("\n"),
    },
    `Partial data (${reasons.join(" · ")})`,
  );
}
