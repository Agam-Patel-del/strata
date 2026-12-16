// @ts-check

const STORAGE_KEY = "strata.theme";

/** @typedef {'system'|'light'|'dark'} ThemeChoice */

/**
 * Safely read the stored theme choice (`system`, `light`, or `dark`).
 * @returns {ThemeChoice}
 */
export function readStoredTheme() {
  try {
    const val = window.localStorage.getItem(STORAGE_KEY);
    if (val === "light" || val === "dark" || val === "system") return val;
  } catch {
    // storage unavailable
  }
  return "system";
}

/**
 * Safely persist the user's theme choice.
 * @param {ThemeChoice} choice
 */
export function writeStoredTheme(choice) {
  try {
    window.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // storage unavailable
  }
}

/**
 * The theme the operating system asks for.
 * @returns {'light'|'dark'}
 */
export function systemTheme() {
  return resolveTheme("system");
}

/**
 * Resolve `system` to `light` or `dark` using `prefers-color-scheme`.
 * @param {ThemeChoice} choice
 * @returns {'light'|'dark'}
 */
export function resolveTheme(choice) {
  if (choice === "light" || choice === "dark") return choice;
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

/**
 * Apply the resolved theme to `<html data-theme="...">`.
 * @param {ThemeChoice} choice
 * @returns {'light'|'dark'}
 */
export function applyTheme(choice) {
  const resolved = resolveTheme(choice);
  if (typeof document !== "undefined") {
    document.documentElement.setAttribute("data-theme", resolved);
  }
  return resolved;
}

/**
 * Subscribe to OS color-scheme changes while in `system` mode.
 * @param {(resolved: 'light'|'dark') => void} onChange
 * @returns {() => void}
 */
export function subscribeSystemTheme(onChange) {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {};
  }
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const handler = () => {
    if (readStoredTheme() === "system") {
      const resolved = applyTheme("system");
      onChange(resolved);
    }
  };
  mq.addEventListener("change", handler);
  return () => mq.removeEventListener("change", handler);
}
