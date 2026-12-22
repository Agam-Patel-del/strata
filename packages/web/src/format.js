// @ts-check

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** @param {number|null|undefined} n */
export function formatCount(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1_000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/** @param {number|null|undefined} n */
export function formatInt(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  return n.toLocaleString("en-US");
}

/**
 * `12 Mar 2024` from unix seconds (UTC, so server-rendered output is stable).
 * @param {number|null|undefined} ts
 */
export function formatDate(ts) {
  if (!ts) return "–";
  const d = new Date(ts * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/**
 * `Mar 2024` from unix seconds (UTC).
 * @param {number|null|undefined} ts
 */
export function formatMonth(ts) {
  if (!ts) return "–";
  const d = new Date(ts * 1000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/**
 * `12 Mar` from unix seconds (UTC).
 * @param {number|null|undefined} ts
 */
export function formatDayMonth(ts) {
  if (!ts) return "–";
  const d = new Date(ts * 1000);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/**
 * `2024` from unix seconds (UTC).
 * @param {number|null|undefined} ts
 */
export function formatYear(ts) {
  if (!ts) return "";
  return String(new Date(ts * 1000).getUTCFullYear());
}

/**
 * `Mar 2024` from `2024-03`.
 * @param {string} ym
 */
export function formatYearMonth(ym) {
  const [y, m] = ym.split("-");
  return `${MONTHS[Number(m) - 1] ?? m} ${y}`;
}

/**
 * Coarse age relative to `now` (unix seconds): `3 days ago`, `2 years ago`.
 * @param {number|null|undefined} ts
 * @param {number} [now]
 */
export function formatAge(ts, now = Date.now() / 1000) {
  if (!ts) return "–";
  const s = Math.max(0, now - ts);
  const units = /** @type {const} */ ([
    ["year", 365 * 86400],
    ["month", 30 * 86400],
    ["week", 7 * 86400],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ]);
  for (const [name, size] of units) {
    const n = Math.floor(s / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? "" : "s"} ago`;
  }
  return "just now";
}

/** @param {string|null|undefined} oid */
export function shortOid(oid) {
  return oid ? oid.slice(0, 8) : "–";
}

/**
 * First line of a commit message.
 * @param {string|null|undefined} message
 */
export function subjectOf(message) {
  if (!message) return "";
  const nl = message.indexOf("\n");
  return (nl === -1 ? message : message.slice(0, nl)).trim();
}

/**
 * Split a path into directory and base name.
 * @param {string} path
 */
export function splitPath(path) {
  const i = path.lastIndexOf("/");
  return i === -1
    ? { dir: "", base: path }
    : { dir: path.slice(0, i + 1), base: path.slice(i + 1) };
}

/**
 * The last segment of a qualified name, for compact labels. Only dots outside
 * brackets and quotes separate segments, so an anonymous function's name
 * (`<anon@parse.cb:1>`) stays whole. `Foo.prototype.bar` becomes `bar`, and
 * `make("x").run` becomes `run`; a call-named last segment keeps the whole
 * name, so `describe("x").it("y")` reads as the test it is.
 * @param {string} name
 */
export function leafName(name) {
  let depth = 0;
  /** @type {string|null} */
  let quote = null;
  let cut = -1;
  for (let i = 0; i < name.length; i += 1) {
    const ch = name[i];
    if (quote) {
      if (ch === "\\") i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(" || ch === "<" || ch === "[") depth += 1;
    else if ((ch === ")" || ch === ">" || ch === "]") && depth > 0) depth -= 1;
    else if (ch === "." && depth === 0) cut = i;
  }
  if (cut === -1) return name;
  const leaf = name.slice(cut + 1);
  return leaf.includes("(") ? name : leaf;
}

/**
 * The label of the shortcut modifier key: `⌘` on Apple platforms, else `Ctrl`.
 * @returns {string}
 */
export function modKeyLabel() {
  if (typeof navigator === "undefined") return "Ctrl";
  const platform =
    /** @type {any} */ (navigator).userAgentData?.platform ??
    navigator.platform ??
    "";
  return /mac|iphone|ipad/i.test(platform) ? "⌘" : "Ctrl";
}
