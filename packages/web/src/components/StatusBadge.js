// @ts-check

import React from "react";

const h = React.createElement;

/**
 * Data completeness for what is on screen: the open symbol's history, or the
 * whole index when no symbol is open. Partial data is never hidden: the badge
 * says what is missing and why.
 * @param {{ partial: boolean, issueCount?: number, issueKinds?: Array<{ kind: string, count: number }>, truncated?: boolean, behind?: number, scope?: 'symbol'|'index', onClick?: () => void }} props
 */
export function StatusBadge({
  partial,
  issueCount = 0,
  issueKinds = [],
  truncated = false,
  behind = 0,
  scope = "index",
  onClick,
}) {
  const reasons = [];
  if (issueCount > 0) {
    reasons.push(
      scope === "symbol"
        ? `${issueCount} issue(s) in this history`
        : `${issueCount} index issue(s)`,
    );
  }
  if (truncated) reasons.push("response truncated");
  if (behind > 0) reasons.push(`analysis ${behind} commit(s) behind`);
  const isPartial = partial || reasons.length > 0;
  const label = isPartial
    ? `Partial data${reasons.length > 0 ? ` (${reasons.join(", ")})` : ""}`
    : scope === "symbol"
      ? "Complete history"
      : "Complete index";
  const kinds = issueKinds.map((k) => `${k.kind}: ${k.count}`).join(", ");

  return h(
    "button",
    {
      type: "button",
      className: `health${isPartial ? " is-partial" : " is-ok"}`,
      title: `${kinds ? `${label}. ${kinds}` : label}. Open index health.`,
      onClick,
    },
    h("span", { className: "health-dot", "aria-hidden": "true" }),
    h(
      "span",
      { className: "health-text" },
      isPartial
        ? "Partial data"
        : scope === "symbol"
          ? "Complete history"
          : "Index complete",
    ),
    h(
      "span",
      { className: "visually-hidden" },
      `${label}${kinds ? `. ${kinds}` : ""}`,
    ),
  );
}
