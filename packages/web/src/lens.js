// @ts-check

import { useSyncExternalStore } from "react";

/**
 * What the timeline and the Life chart look through together: the version
 * under the pointer (and which of the two put it there) and the timeline's
 * class and author filters. A small store instead of App state, so moving the
 * pointer re-renders these two views and not the diff.
 * @typedef {{ hoverId: number|null, hoverFrom: 'chart'|'timeline'|null, hidden: ReadonlySet<string>, author: string }} LensState
 * @typedef {{ get: () => LensState, set: (patch: Partial<LensState>) => void, subscribe: (fn: () => void) => () => void }} Lens
 */

/** @returns {Lens} */
export function createLens() {
  /** @type {LensState} */
  let state = { hoverId: null, hoverFrom: null, hidden: new Set(), author: "" };
  /** @type {Set<() => void>} */
  const listeners = new Set();
  return {
    get: () => state,
    set(patch) {
      const keys = /** @type {Array<keyof LensState>} */ (Object.keys(patch));
      if (keys.every((k) => Object.is(state[k], patch[k]))) return;
      state = { ...state, ...patch };
      for (const fn of listeners) fn();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * One value from the lens; the component re-renders when it changes.
 * @template T
 * @param {Lens} lens
 * @param {(state: LensState) => T} pick
 * @returns {T}
 */
export function useLens(lens, pick) {
  return useSyncExternalStore(
    lens.subscribe,
    () => pick(lens.get()),
    () => pick(lens.get()),
  );
}

/**
 * Whether a version passes the timeline's filters.
 * @param {Pick<LensState, "hidden" | "author">} state
 * @param {{ change_class?: string|null, author_name?: string|null }} v
 */
export function passesFilters(state, v) {
  return (
    !state.hidden.has(v.change_class ?? "unknown") &&
    (!state.author || (v.author_name ?? "unknown") === state.author)
  );
}
