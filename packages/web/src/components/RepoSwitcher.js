// @ts-check

import React, { useEffect, useRef, useState } from "react";
import { formatAge, formatCount } from "../format.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/**
 * @typedef {{ id: string, name: string, path: string, available: boolean, error?: string, commitCount?: number, liveSymbols?: number, lastCommitAt?: number|null, isDefault?: boolean }} RepoSummary
 */

/**
 * The current repository, and a list to switch to any other indexed one.
 * @param {{ repos: RepoSummary[], currentId: string|null, onSelect: (id: string) => void }} props
 */
export function RepoSwitcher({ repos, currentId, onSelect }) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef(/** @type {HTMLDivElement|null} */ (null));
  const current = repos.find((r) => r.id === currentId) ?? null;

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (/** @type {MouseEvent} */ e) => {
      if (
        rootRef.current &&
        !rootRef.current.contains(/** @type {Node} */ (e.target))
      ) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);

  const choose = (/** @type {RepoSummary} */ repo) => {
    if (!repo.available) return;
    setOpen(false);
    if (repo.id !== currentId) onSelect(repo.id);
  };

  const onKeyDown = (/** @type {React.KeyboardEvent} */ e) => {
    if (!open) {
      if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setOpen(true);
        setActive(
          Math.max(
            0,
            repos.findIndex((r) => r.id === currentId),
          ),
        );
      }
      return;
    }
    if (e.key === "Escape") {
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => Math.min(repos.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const repo = repos[active];
      if (repo) choose(repo);
    }
  };

  return h(
    "div",
    { className: "repo-switcher", ref: rootRef, onKeyDown },
    h(
      "button",
      {
        type: "button",
        className: `repo-current${open ? " is-open" : ""}`,
        "aria-haspopup": "listbox",
        "aria-expanded": open ? "true" : "false",
        onClick: () => {
          setOpen((v) => !v);
          setActive(
            Math.max(
              0,
              repos.findIndex((r) => r.id === currentId),
            ),
          );
        },
      },
      h(
        "span",
        { className: "repo-avatar", "aria-hidden": "true" },
        (current?.name ?? "?").slice(0, 1).toUpperCase(),
      ),
      h(
        "span",
        { className: "repo-current-name" },
        current?.name ?? "No repository",
      ),
      h(Icon, { name: "chevronsUpDown", size: 14, className: "repo-caret" }),
    ),
    open
      ? h(
          "div",
          {
            className: "repo-menu",
            role: "listbox",
            "aria-label": "Indexed repositories",
          },
          h(
            "div",
            { className: "repo-menu-head" },
            h(
              "span",
              { className: "repo-menu-title" },
              `${repos.length} indexed ${repos.length === 1 ? "repository" : "repositories"}`,
            ),
            h(
              "span",
              { className: "repo-menu-hint" },
              "Add one with ",
              h("code", null, "strata index <repo>"),
            ),
          ),
          repos.map((repo, i) =>
            h(
              "div",
              {
                key: repo.id,
                role: "option",
                "aria-selected": repo.id === currentId ? "true" : "false",
                "aria-disabled": repo.available ? undefined : "true",
                className: [
                  "repo-option",
                  i === active ? "is-active" : "",
                  repo.id === currentId ? "is-current" : "",
                  repo.available ? "" : "is-unavailable",
                ].join(" "),
                onMouseEnter: () => setActive(i),
                onClick: () => choose(repo),
              },
              h(
                "span",
                { className: "repo-avatar", "aria-hidden": "true" },
                repo.name.slice(0, 1).toUpperCase(),
              ),
              repo.id === currentId
                ? h(Icon, { name: "check", size: 14, className: "repo-check" })
                : null,
              h(
                "div",
                { className: "repo-option-main" },
                h("span", { className: "repo-option-name" }, repo.name),
                h("span", { className: "repo-option-path mono" }, repo.path),
              ),
              repo.available
                ? h(
                    "div",
                    { className: "repo-option-stats mono" },
                    h("span", null, `${formatCount(repo.commitCount)} commits`),
                    h("span", null, `${formatCount(repo.liveSymbols)} symbols`),
                    h(
                      "span",
                      null,
                      repo.lastCommitAt
                        ? `last ${formatAge(repo.lastCommitAt)}`
                        : "",
                    ),
                  )
                : h(
                    "div",
                    { className: "repo-option-error" },
                    repo.error ?? "Unavailable",
                  ),
            ),
          ),
        )
      : null,
  );
}
