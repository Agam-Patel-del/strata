// @ts-check

import React from "react";

const h = React.createElement;

/**
 * Display a partial-data / index-issues warning badge when data is incomplete.
 * @param {{ partial: boolean, issueCount?: number, truncated?: boolean }} props
 */
export function StatusBadge({ partial, issueCount = 0, truncated = false }) {
  if (!partial && issueCount === 0 && !truncated) {
    return h(
      "span",
      { className: "badge badge-ok", "data-testid": "status-badge-ok" },
      "Complete index",
    );
  }

  const reasons = [];
  if (issueCount > 0) reasons.push(`${issueCount} index issue(s)`);
  if (truncated) reasons.push("response truncated");
  if (partial && reasons.length === 0) reasons.push("query budget reached");

  return h(
    "span",
    {
      className: "badge badge-partial",
      "data-testid": "partial-data-badge",
      title: reasons.join(", "),
    },
    `Partial data (${reasons.join(" · ")})`,
  );
}
