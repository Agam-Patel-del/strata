// @ts-check

import React from "react";
import { classInfo } from "../classes.js";
import { formatAge, formatDate, shortOid } from "../format.js";

const h = React.createElement;

/**
 * The selected layer: which commit, who, when, why (message), and the lineage
 * evidence that links this version to its predecessor.
 * @param {{
 *   version: { id: number, commit_oid: string, commit_seq: number, path: string, qualified_name: string, start_line: number, end_line: number, change_class: string|null, author_name?: string|null, authored_at?: number, message?: string|null }|null,
 *   edges: Array<{ from_version: number|null, to_version: number, type: string, score: number, reason: string }>,
 *   suspectRank?: number|null,
 *   onCopy?: (text: string) => void,
 * }} props
 */
export function LayerDetail({ version, edges, suspectRank = null, onCopy }) {
  if (!version) {
    return h(
      "section",
      { className: "layer-detail is-empty" },
      h("p", null, "Pick a layer in the core sample."),
    );
  }
  const info = classInfo(version.change_class);
  const message = version.message ?? "";
  const nl = message.indexOf("\n");
  const subject = (nl === -1 ? message : message.slice(0, nl)).trim();
  const body = nl === -1 ? "" : message.slice(nl + 1).trim();
  const incoming = edges.filter((e) => e.to_version === version.id);

  return h(
    "section",
    { className: "layer-detail", "aria-label": "Selected version" },
    h(
      "div",
      { className: "ld-top" },
      h(
        "span",
        { className: `ld-class cls-${info.id}`, title: info.meaning },
        h("span", { className: "chip-swatch", "aria-hidden": "true" }),
        info.label,
      ),
      suspectRank
        ? h("span", { className: "ld-suspect" }, `Suspect #${suspectRank}`)
        : null,
      h(
        "button",
        {
          type: "button",
          className: "ld-oid mono",
          title: "Copy full commit hash",
          onClick: () => {
            void navigator.clipboard?.writeText(version.commit_oid);
            onCopy?.(version.commit_oid);
          },
        },
        shortOid(version.commit_oid),
      ),
      h(
        "span",
        { className: "ld-when" },
        `${formatDate(version.authored_at)} · ${formatAge(version.authored_at)}`,
      ),
    ),
    h("h3", { className: "ld-subject" }, subject || "(no message)"),
    body
      ? h(
          "p",
          { className: "ld-body" },
          body.length > 600 ? `${body.slice(0, 600)}…` : body,
        )
      : null,
    h(
      "div",
      { className: "ld-meta" },
      h("span", null, version.author_name ?? "unknown author"),
      h(
        "span",
        { className: "mono" },
        `${version.path}:${version.start_line}–${version.end_line}`,
      ),
      h(
        "span",
        { className: "mono" },
        `${version.end_line - version.start_line + 1} lines`,
      ),
    ),
    incoming.length > 0
      ? h(
          "div",
          { className: "ld-lineage" },
          incoming.map((e, i) =>
            h(
              "div",
              { key: i, className: "ld-edge" },
              h("span", { className: `ld-edge-type tag-${e.type}` }, e.type),
              h(
                "span",
                { className: "ld-edge-score mono", title: "Match score" },
                e.score.toFixed(2),
              ),
              h("span", { className: "ld-edge-reason" }, e.reason),
            ),
          ),
        )
      : version.change_class === "add"
        ? h(
            "div",
            { className: "ld-lineage" },
            h(
              "div",
              { className: "ld-edge" },
              h("span", { className: "ld-edge-type tag-born" }, "born"),
              h(
                "span",
                { className: "ld-edge-reason" },
                "No predecessor: this is where the symbol first appears.",
              ),
            ),
          )
        : null,
  );
}
