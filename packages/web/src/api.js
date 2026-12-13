// @ts-check

/**
 * Fetch JSON from the Strata API and throw structured errors on non-OK responses.
 * @template T
 * @param {string} url
 * @returns {Promise<T>}
 */
async function fetchJson(url) {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) {
    throw new Error(body?.error ?? `Request failed with status ${res.status}`);
  }
  return /** @type {T} */ (body);
}

/**
 * @param {string} path
 * @param {number} line
 * @param {string} [commit]
 */
export function resolveSymbol(path, line, commit) {
  const params = new URLSearchParams({ path, line: String(line) });
  if (commit) params.set("commit", commit);
  return fetchJson(`/api/symbol?${params.toString()}`);
}

/**
 * One page of a symbol's history. Pages are keyset-paginated: pass the previous
 * page's `nextCursor` to continue. `order: "desc"` starts from the newest version.
 * @param {number} symbolId
 * @param {{ cursor?: string|null, limit?: number, order?: "asc"|"desc" }} [options]
 */
export function fetchSymbolHistory(symbolId, options = {}) {
  const params = new URLSearchParams({
    limit: String(options.limit ?? 200),
    order: options.order ?? "asc",
  });
  if (options.cursor) params.set("cursor", options.cursor);
  return fetchJson(`/api/symbol/${symbolId}/history?${params.toString()}`);
}

/**
 * @param {number} symbolId
 * @param {number} toVersion
 * @param {number|null} [fromVersion]
 */
export function fetchSymbolDiff(symbolId, toVersion, fromVersion = null) {
  const params = new URLSearchParams({ toVersion: String(toVersion) });
  if (fromVersion !== null) params.set("fromVersion", String(fromVersion));
  return fetchJson(`/api/symbol/${symbolId}/diff?${params.toString()}`);
}

/**
 * @param {number} symbolId
 * @param {number} [limit]
 */
export function fetchCochange(symbolId, limit = 150) {
  return fetchJson(`/api/symbol/${symbolId}/cochange?cursor=0&limit=${limit}`);
}

/**
 * @param {number} symbolId
 * @param {number} [limit]
 */
export function fetchSuspects(symbolId, limit = 50) {
  return fetchJson(`/api/symbol/${symbolId}/suspects?cursor=0&limit=${limit}`);
}

/**
 * @param {string} [commitOid]
 * @param {number} [limit]
 */
export function fetchDependencies(commitOid, limit = 150) {
  const params = new URLSearchParams({ cursor: "0", limit: String(limit) });
  if (commitOid) params.set("commit", commitOid);
  return fetchJson(`/api/graph/dependencies?${params.toString()}`);
}

/**
 * @param {number} [cursor]
 * @param {number} [limit]
 */
export function fetchCommits(cursor = 0, limit = 200) {
  return fetchJson(`/api/commits?cursor=${cursor}&limit=${limit}`);
}

export function fetchStatus() {
  return fetchJson("/api/status");
}

/**
 * @param {string} [q]
 * @param {string|number} [cursor] a previous page's nextCursor (0 = first page)
 * @param {number} [limit]
 */
export function fetchSymbols(q = "", cursor = 0, limit = 200) {
  const params = new URLSearchParams({
    cursor: String(cursor),
    limit: String(limit),
  });
  if (q.trim()) params.set("q", q.trim());
  return fetchJson(`/api/symbols?${params.toString()}`);
}

/**
 * @param {string} [q]
 * @param {string|number} [cursor] a previous page's nextCursor (0 = first page)
 * @param {number} [limit]
 */
export function fetchFiles(q = "", cursor = 0, limit = 200) {
  const params = new URLSearchParams({
    cursor: String(cursor),
    limit: String(limit),
  });
  if (q.trim()) params.set("q", q.trim());
  return fetchJson(`/api/files?${params.toString()}`);
}

/**
 * @param {string} path
 * @param {string} [commit]
 */
export function fetchFileContent(path, commit) {
  const params = new URLSearchParams({ path });
  if (commit) params.set("commit", commit);
  return fetchJson(`/api/file?${params.toString()}`);
}
