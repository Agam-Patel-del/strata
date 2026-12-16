// @ts-check

import React from "react";
import { applyTheme, systemTheme, writeStoredTheme } from "../styles/themes.js";
import { Icon } from "./Icon.js";

const h = React.createElement;

/** @returns {boolean} */
function reducedMotion() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * One button that flips between the light and dark themes. The new theme
 * spreads out from the button as a circle (View Transitions), or cross-fades
 * where those are not supported. Choosing the theme the system already uses
 * goes back to following the system.
 * @param {{
 *   choice: 'system'|'light'|'dark',
 *   resolved: 'light'|'dark',
 *   onChange: (choice: 'system'|'light'|'dark') => void,
 * }} props
 */
export function ThemeToggle({ choice, resolved, onChange }) {
  const next = resolved === "dark" ? "light" : "dark";
  const label = `Switch to ${next} theme`;
  const follows = choice === "system";

  const toggle = (/** @type {React.MouseEvent<HTMLButtonElement>} */ e) => {
    const nextChoice = next === systemTheme() ? "system" : next;
    const commit = () => {
      applyTheme(nextChoice);
      writeStoredTheme(nextChoice);
      onChange(nextChoice);
    };
    const doc = /** @type {any} */ (document);
    if (reducedMotion()) {
      commit();
      return;
    }
    if (typeof doc.startViewTransition !== "function") {
      const root = document.documentElement;
      root.classList.add("theme-fade");
      setTimeout(() => root.classList.remove("theme-fade"), 450);
      commit();
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const r = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    );
    document.documentElement.classList.add("theme-reveal");
    const vt = doc.startViewTransition(commit);
    vt.ready
      .then(() =>
        document.documentElement.animate(
          {
            clipPath: [
              `circle(0px at ${x}px ${y}px)`,
              `circle(${r}px at ${x}px ${y}px)`,
            ],
          },
          {
            duration: 560,
            easing: "cubic-bezier(0.22, 1, 0.36, 1)",
            pseudoElement: "::view-transition-new(root)",
          },
        ),
      )
      .catch(() => {});
    vt.finished.finally(() =>
      document.documentElement.classList.remove("theme-reveal"),
    );
  };

  return h(
    "button",
    {
      type: "button",
      className: `icon-btn theme-toggle is-${resolved}`,
      onClick: toggle,
      title: `${label}${follows ? " (now following the system)" : ""}`,
      "aria-label": label,
    },
    h(
      "span",
      { className: "theme-icons", "aria-hidden": "true" },
      h(Icon, { name: "sun", className: "theme-sun" }),
      h(Icon, { name: "moon", className: "theme-moon" }),
    ),
  );
}
