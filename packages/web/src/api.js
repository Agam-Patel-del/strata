// @ts-check

/**
 * The repository the UI is looking at. Requests go to `/api/r/<id>/...`; with no
 * repository chosen they go to `/api/...`, which the server answers for its
 * default repository.
 * @type {string|null}
 */
let currentRepoId = null;

/** @param {string|null} repoId */
export function setApiRepo(repoId) {
  currentRepoId = repoId;
}

/** @returns {string|null} */
export function getApiRepo() {
  return currentRepoId;
}

/** @param {string} path a path under `/api`, starting with `/` */
function apiUrl(path) {
  return currentRepoId
    ? `/api/r/${encodeURIComponent(currentRepoId)}${path}`
    : `/api${path}`;
}

/**
 * Fetch JSON and throw the server's error message on non-OK responses.
 * @template T
 * @param {string} url
 * @returns {Promise<T>}
 */
async function fetchJson(url) {
  const res = await fetch(url);
  /** @type {any} */
  let body = null;
  try {
    body = await res.json();
  } catch {
    // not JSON
  }
  if (!res.ok) {
    throw new Error(body?.error ?? `Request failed with status ${res.status}`);
  }
  return /** @type {T} */ (body);
}

/** Every repository the server knows, with the default one marked. */
export function fetchRepos() {
  return fetchJson("/api/repos");
}

/** The repository's landing page: totals, monthly activity, hot symbols. */
export function fetchOverview() {
  return fetchJson(apiUrl("/overview"));
}

/**
 * @param {string} path
 * @param {number} line
 * @param {string} [commit]
 */
export function resolveSymbol(path, line, commit) {
  const params = new URLSearchParams({ path, line: String(line) });
  if (commit) params.set("commit", commit);
  return fetchJson(apiUrl(`/symbol?${params.toString()}`));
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
  return fetchJson(apiUrl(`/symbol/${symbolId}/history?${params.toString()}`));
}

/**
 * @param {number} symbolId
 * @param {number} toVersion
 * @param {number|null} [fromVersion]
 */
export function fetchSymbolDiff(symbolId, toVersion, fromVersion = null) {
  const params = new URLSearchParams({ toVersion: String(toVersion) });
  if (fromVersion !== null) params.set("fromVersion", String(fromVersion));
  return fetchJson(apiUrl(`/symbol/${symbolId}/diff?${params.toString()}`));
}

/**
 * @param {number} symbolId
 * @param {number} [limit]
 */
export function fetchCochange(symbolId, limit = 150) {
  return fetchJson(
    apiUrl(`/symbol/${symbolId}/cochange?cursor=0&limit=${limit}`),
  );
}

/**
 * @param {number} symbolId
 * @param {number} [limit]
 */
export function fetchSuspects(symbolId, limit = 50) {
  return fetchJson(
    apiUrl(`/symbol/${symbolId}/suspects?cursor=0&limit=${limit}`),
  );
}

/** @param {string} oid */
export function fetchCommit(oid) {
  return fetchJson(apiUrl(`/commit/${encodeURIComponent(oid)}`));
}

/**
 * The import graph at a commit (the latest indexed one when omitted). With
 * `path`, only the edges into and out of that file.
 * @param {string} [commitOid]
 * @param {number} [limit]
 * @param {string} [path]
 */
export function fetchDependencies(commitOid, limit = 150, path) {
  const params = new URLSearchParams({ cursor: "0", limit: String(limit) });
  if (commitOid) params.set("commit", commitOid);
  if (path) params.set("path", path);
  return fetchJson(apiUrl(`/graph/dependencies?${params.toString()}`));
}

/**
 * @param {number|string} [cursor]
 * @param {number} [limit]
 */
export function fetchCommits(cursor = 0, limit = 200) {
  return fetchJson(apiUrl(`/commits?cursor=${cursor}&limit=${limit}`));
}

export function fetchStatus() {
  return fetchJson(apiUrl("/status"));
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
  return fetchJson(apiUrl(`/symbols?${params.toString()}`));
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
  return fetchJson(apiUrl(`/files?${params.toString()}`));
}

/**
 * @param {string} path
 * @param {string} [commit]
 */
export function fetchFileContent(path, commit) {
  const params = new URLSearchParams({ path });
  if (commit) params.set("commit", commit);
  return fetchJson(apiUrl(`/file?${params.toString()}`));
}
