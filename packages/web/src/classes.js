// @ts-check

/**
 * Change classes in the order the UI lists them, with the plain-language
 * meaning shown in legends and tooltips. Colors live in CSS (`--cls-<name>`).
 * @type {ReadonlyArray<{ id: string, label: string, meaning: string }>}
 */
export const CHANGE_CLASSES = [
  {
    id: "behavior",
    label: "Behavior",
    meaning: "Code changed in a way that can change what it does",
  },
  {
    id: "signature",
    label: "Signature",
    meaning: "Only parameters or the return type changed",
  },
  { id: "add", label: "Born", meaning: "The symbol first appears" },
  {
    id: "refactor",
    label: "Refactor",
    meaning: "Restructured: split, merged, or locals renamed",
  },
  { id: "rename", label: "Rename", meaning: "Same code under a new name" },
  { id: "move", label: "Move", meaning: "Same code in another file" },
  {
    id: "format",
    label: "Format",
    meaning: "Whitespace, comments or formatting only",
  },
  { id: "delete", label: "Delete", meaning: "The symbol was removed" },
];

/** @param {string|null|undefined} id */
export function classInfo(id) {
  return (
    CHANGE_CLASSES.find((c) => c.id === id) ?? {
      id: "unknown",
      label: "Unclassified",
      meaning: "Not classified yet",
    }
  );
}

/** Evidence kinds of a suspect, in plain words. */
export const EVIDENCE_LABELS = /** @type {Record<string, string>} */ ({
  recent_change: "Recency",
  behavior_change: "Behavior change",
  signature_change: "Signature change",
  symbol_added: "Born here",
  refactor_change: "Refactor",
  szz_link: "Blamed by a fix",
  fix_proximity: "Close to a fix",
  author_churn: "Author churn",
  cochange_spike: "Co-change spike",
  same_file_change: "Same file",
});
