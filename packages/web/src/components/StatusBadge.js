// @ts-check

import React from "react";

const h = React.createElement;

/**
 * Display index completeness or partial-data warning badge.
 * @param {{ partial: boolean, issueCount?: number, truncated?: boolean }} props
 */
export function StatusBadge({ partial, issueCount = 0, truncated = false }) {
  if (!partial && issueCount === 0 && !truncated) {
    return h(
      "span",
      { className: "status-badge", "data-testid": "status-badge-ok" },
      "Complete index",
    );
  }

  const reasons = [];
  if (issueCount > 0) reasons.push(`${issueCount} index issue(s)`);
  if (truncated) reasons.push("truncated");
  if (partial && reasons.length === 0) reasons.push("query budget reached");

  return h(
    "span",
    {
      className: "status-badge is-partial",
      "data-testid": "partial-data-badge",
      title: reasons.join(", "),
    },
    `Partial data (${reasons.join(" · ")})`,
  );
}
