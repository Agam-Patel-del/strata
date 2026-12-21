// @ts-check

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import http from "node:http";
import { basename, dirname, resolve } from "node:path";
import express from "express";
import { z } from "zod";
import {
  collectWithBudget,
  createQueryBudget,
  getIndexStatus,
  openReadOnlyDatabase,
  repoIdForPath,
  resolveCommit,
} from "@strata/core";
import {
  getSymbolHistoryPage,
  getSymbolIssueSummary,
  getSymbolsAtCommit,
  resolveSymbolAtLocation,
} from "@strata/lineage";
import {
  getCochangeForSymbol,
  getCommitChangeSummary,
  getRefactorAttribution,
  getSuspectsForSymbol,
  importEdgesAtSeq,
  importEdgesOfPathAtSeq,
} from "@strata/analysis";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
const DEFAULT_QUERY_BUDGET_MS = 2_000;
const DEFAULT_MAX_RESPONSE_BYTES = 1_048_576;

const symbolIdSchema = z.coerce.number().int().positive();
const paginationSchema = z.object({
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
});
const historyQuerySchema = z.object({
  cursor: z
    .string()
    .regex(/^(0|\d+:\d+)$/, "cursor must be a nextCursor value")
    .optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  order: z.enum(["asc", "desc"]).default("asc"),
});
const resolveSymbolQuerySchema = z.object({
  path: z.string().min(1),
  line: z.coerce.number().int().positive(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/i, "commit must be a 40-character hex OID")
    .optional(),
});
const suspectsQuerySchema = paginationSchema.extend({
  since: z.string().min(1).optional(),
});
const commitOidSchema = z
  .string()
  .regex(/^[0-9a-f]{40}$/i, "oid must be a 40-character hex OID");
const dependenciesQuerySchema = z.object({
  // "0" or the opaque nextCursor of the previous page.
  cursor: z.string().max(4096).default("0"),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  unresolved: z.enum(["0", "1"]).default("0"),
  // Only the edges into and out of this file (one page, no cursor).
  path: z.string().min(1).max(4096).optional(),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/i, "commit must be a 40-character hex OID")
    .optional(),
});
const diffQuerySchema = z.object({
  fromVersion: z.coerce.number().int().min(0).optional(),
  toVersion: z.coerce.number().int().positive(),
});
/** Keyset cursor: an opaque nextCursor value; absent or "0" is the first page. */
const keysetQuerySchema = z.object({
  cursor: z.string().max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
});
const symbolsListQuerySchema = keysetQuerySchema.extend({
  q: z.string().max(200).optional(),
});
/** Commits are paged after a `seq`; seqs start at 1, so cursor 0 is the first page. */
const commitsQuerySchema = z.object({
  cursor: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
});

/**
 * Encode the sort key of the last row of a page as an opaque cursor.
 * @param {unknown[]} key
 */
export function encodeKeysetCursor(key) {
  return Buffer.from(JSON.stringify(key), "utf8").toString("base64url");
}

/**
 * Decode a cursor made by `encodeKeysetCursor`; null for the first page. Throws on a
 * cursor that is not one, or whose key does not match `shape` ("s" string, "n" integer).
 * @param {string|undefined} cursor
 * @param {Array<"s"|"n">} shape
 * @returns {Array<string|number>|null}
 */
export function decodeKeysetCursor(cursor, shape) {
  if (cursor === undefined || cursor === "" || cursor === "0") return null;
  let key;
  try {
    key = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    throw new Error("cursor must be a nextCursor value");
  }
  const ok =
    Array.isArray(key) &&
    key.length === shape.length &&
    key.every((v, i) =>
      shape[i] === "s" ? typeof v === "string" : Number.isSafeInteger(v),
    );
  if (!ok) throw new Error("cursor must be a nextCursor value");
  return key;
}

/**
 * A `LIKE` pattern matching `text` as a literal substring (with `ESCAPE '\\'`).
 * @param {string} text
 */
export function likeSubstring(text) {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}
const fileQuerySchema = z.object({
  path: z.string().min(1).max(500),
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/i, "commit must be a 40-character hex OID")
    .optional(),
});

/**
 * Read a bounded slice of lines for a symbol version from Git using `spawn` (never `exec`).
 * @param {string} repoPath
 * @param {string} commitOid
 * @param {string} filePath
 * @param {number} startLine
 * @param {number} endLine
 * @returns {Promise<string|null>}
 */
function readSymbolSliceFromGit(
  repoPath,
  commitOid,
  filePath,
  startLine,
  endLine,
) {
  return new Promise((resolve) => {
    const child = spawn("git", ["show", `${commitOid}:${filePath}`], {
      cwd: repoPath,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks = /** @type {Buffer[]} */ ([]);
    let totalBytes = 0;
    const maxBytes = 1_048_576;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(null);
    }, 3_000);

    child.stdout.on("data", (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (totalBytes < maxBytes) {
        const remaining = maxBytes - totalBytes;
        chunks.push(buf.length <= remaining ? buf : buf.subarray(0, remaining));
        totalBytes += Math.min(buf.length, remaining);
      }
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        resolve(null);
        return;
      }
      const text = Buffer.concat(chunks).toString("utf8");
      const lines = text.split(/\r?\n/);
      const from = Math.max(0, startLine - 1);
      const to = Math.min(lines.length, endLine);
      resolve(lines.slice(from, to).join("\n"));
    });
  });
}

/**
 * Send a JSON response enforcing a hard byte cap: when the payload is too large,
 * keeps the longest prefix of `listKey` that fits (found by binary search, so
 * O(log n) serializations) and sets `partial: true, truncated: true`.
 * @param {import("express").Response} res
 * @param {Record<string, unknown>} payload
 * @param {string|null} listKey
 * @param {number} maxBytes
 */
function sendBoundedJson(res, payload, listKey, maxBytes) {
  const json = JSON.stringify(payload);
  const arr = listKey ? payload[listKey] : null;
  if (Buffer.byteLength(json, "utf8") <= maxBytes || !Array.isArray(arr)) {
    res.type("application/json").send(json);
    return;
  }

  /** @param {number} n */
  const withPrefix = (n) =>
    JSON.stringify({
      ...payload,
      [/** @type {string} */ (listKey)]: arr.slice(0, n),
      partial: true,
      truncated: true,
    });
  // Largest n in [0, arr.length) whose response fits; 0 if none does.
  let lo = 0;
  let hi = arr.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(withPrefix(mid), "utf8") <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  res.type("application/json").send(withPrefix(lo));
}

/**
 * Create the Express query API app backed by a read-only SQLite database.
 * @param {{ db: import("better-sqlite3").Database, repoPath?: string, queryBudgetMs?: number, maxResponseBytes?: number, staticDir?: string }} options
 * @returns {import("express").Express}
 */
export function createApp(options) {
  const { db, repoPath } = options;
  const queryBudgetMs = options.queryBudgetMs ?? DEFAULT_QUERY_BUDGET_MS;
  const maxResponseBytes =
    options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  const app = express();
  app.disable("x-powered-by");

  // GET /api/status
  app.get("/api/status", (_req, res) => {
    const status = getIndexStatus(db);
    const issuesByStage = db
      .prepare(
        `
        SELECT stage, kind, COUNT(*) AS count
        FROM index_issues
        GROUP BY stage, kind
        ORDER BY count DESC, stage ASC, kind ASC
        LIMIT 50
      `,
      )
      .all();

    const partial = status.issueCount > 0;
    sendBoundedJson(
      res,
      {
        ...status,
        issuesByStage,
        partial,
      },
      "issuesByStage",
      maxResponseBytes,
    );
  });

  // GET /api/overview: a repository at a glance (the UI's landing page). Every
  // query is bounded (LIMIT, or one row per month); the result depends only on
  // the indexed history, so it is computed once per indexed HEAD.
  /** @type {{ key: string, body: unknown }|null} */
  let overviewCache = null;
  app.get("/api/overview", (_req, res) => {
    const head = /** @type {{ seq: number|null, oid: string|null }} */ (
      db
        .prepare(
          "SELECT MAX(seq) AS seq, (SELECT oid FROM commits ORDER BY seq DESC LIMIT 1) AS oid FROM commits",
        )
        .get()
    );
    const key = `${head.seq}:${head.oid}`;
    if (overviewCache?.key === key) {
      res.json(overviewCache.body);
      return;
    }
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS commits, MIN(authored_at) AS firstAt,
                MAX(authored_at) AS lastAt,
                COUNT(DISTINCT COALESCE(author_email, author_name)) AS authors
         FROM commits`,
      )
      .get();
    const liveSymbols = /** @type {{ n: number }} */ (
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM symbols WHERE last_commit_seq IS NULL",
        )
        .get()
    ).n;
    const files = /** @type {{ n: number }} */ (
      db.prepare("SELECT COUNT(DISTINCT path) AS n FROM lineage_state").get()
    ).n;
    const commitsByMonth = db
      .prepare(
        `SELECT strftime('%Y-%m', authored_at, 'unixepoch') AS month,
                COUNT(*) AS commits
         FROM commits GROUP BY month ORDER BY month`,
      )
      .all();
    // Symbol changes per month and class: grouped by commit first (one row per
    // commit and class), then by month.
    const changesByMonth = db
      .prepare(
        `SELECT strftime('%Y-%m', c.authored_at, 'unixepoch') AS month,
                v.change_class AS cls, SUM(v.n) AS n
         FROM (SELECT commit_seq, change_class, COUNT(*) AS n
               FROM symbol_versions GROUP BY commit_seq, change_class) v
         JOIN commits c ON c.seq = v.commit_seq
         GROUP BY month, cls ORDER BY month`,
      )
      .all();
    /** @type {Map<string, { month: string, commits: number, changes: Record<string, number> }>} */
    const months = new Map();
    for (const row of /** @type {Array<{ month: string, commits: number }>} */ (
      commitsByMonth
    )) {
      months.set(row.month, {
        month: row.month,
        commits: row.commits,
        changes: {},
      });
    }
    for (const row of /** @type {Array<{ month: string, cls: string|null, n: number }>} */ (
      changesByMonth
    )) {
      const m = months.get(row.month);
      if (m) m.changes[row.cls ?? "unclassified"] = row.n;
    }
    const hotSymbols = db
      .prepare(
        `SELECT s.id AS symbolId, s.kind, hot.versions,
                sv.path, sv.qualified_name AS qualifiedName,
                sv.start_line AS startLine, sv.end_line AS endLine,
                (SELECT COUNT(DISTINCT c.author_email)
                 FROM symbol_versions x JOIN commits c ON c.oid = x.commit_oid
                 WHERE x.symbol_id = s.id) AS authors
         FROM (SELECT symbol_id, COUNT(*) AS versions FROM symbol_versions
               GROUP BY symbol_id ORDER BY versions DESC LIMIT 60) hot
         JOIN symbols s ON s.id = hot.symbol_id AND s.last_commit_seq IS NULL
         JOIN lineage_state sv ON sv.symbol_id = s.id
         ORDER BY hot.versions DESC, s.id ASC
         LIMIT 12`,
      )
      .all();
    const recentChanges = db
      .prepare(
        `SELECT v.symbol_id AS symbolId, v.qualified_name AS qualifiedName,
                v.kind, v.path, v.start_line AS startLine,
                v.change_class AS changeClass, v.commit_oid AS commitOid,
                c.authored_at AS authoredAt, c.author_name AS authorName,
                c.message
         FROM symbol_versions v JOIN commits c ON c.oid = v.commit_oid
         JOIN symbols s ON s.id = v.symbol_id AND s.last_commit_seq IS NULL
         WHERE v.change_class IN ('behavior', 'signature', 'add', 'refactor')
         ORDER BY v.commit_seq DESC, v.id DESC
         LIMIT 14`,
      )
      .all();
    const topAuthors = db
      .prepare(
        `SELECT author_name AS name, COUNT(*) AS commits FROM commits
         GROUP BY COALESCE(author_email, author_name)
         ORDER BY commits DESC, name ASC LIMIT 8`,
      )
      .all();
    const body = {
      totals: { .../** @type {object} */ (totals), liveSymbols, files },
      months: [...months.values()],
      hotSymbols,
      recentChanges,
      topAuthors,
    };
    overviewCache = { key, body };
    res.json(body);
  });

  // GET /api/symbols?q=&cursor=&limit=
  app.get("/api/symbols", (req, res) => {
    const parsed = symbolsListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid symbols query parameters",
        details: parsed.error.flatten(),
      });
      return;
    }

    const { cursor, limit, q } = parsed.data;
    let after;
    try {
      after = decodeKeysetCursor(cursor, ["s", "n", "n"]);
    } catch (err) {
      res.status(400).json({ error: /** @type {Error} */ (err).message });
      return;
    }
    const term = q?.trim() ? likeSubstring(q.trim()) : null;
    // Keyset on (path, start_line, symbol_id): every page seeks to its start on
    // idx_lineage_state_path. A substring search cannot use an index; step it under
    // the time budget.
    const scan =
      /** @type {{ rows: Array<{ symbol_id: number, path: string, qualified_name: string, kind: string, start_line: number, end_line: number }>, partial: boolean }} */ (
        collectWithBudget(
          db.prepare(
            `
            SELECT symbol_id, path, qualified_name, kind, start_line, end_line
            FROM lineage_state
            WHERE path >= ? AND (path, start_line, symbol_id) > (?, ?, ?)
              AND (? IS NULL OR path LIKE ? ESCAPE '\\' OR qualified_name LIKE ? ESCAPE '\\')
            ORDER BY path ASC, start_line ASC, symbol_id ASC
            LIMIT ?
          `,
          ),
          [
            after?.[0] ?? "",
            after?.[0] ?? "",
            after?.[1] ?? -1,
            after?.[2] ?? -1,
            term,
            term,
            term,
            limit + 1,
          ],
          { maxRows: limit + 1, budget: createQueryBudget(queryBudgetMs) },
        )
      );
    const rows = scan.rows;

    const hasMore = rows.length > limit || scan.partial;
    const items = (hasMore ? rows.slice(0, limit) : rows).map((r) => ({
      symbolId: r.symbol_id,
      path: r.path,
      qualifiedName: r.qualified_name,
      kind: r.kind,
      startLine: r.start_line,
      endLine: r.end_line,
    }));
    const last = items.at(-1);
    // A budget stop may return no rows; continue from where the scan got to.
    const nextCursor = hasMore
      ? last
        ? encodeKeysetCursor([last.path, last.startLine, last.symbolId])
        : (cursor ?? "0")
      : null;
    const partial = scan.partial;

    sendBoundedJson(
      res,
      {
        items,
        cursor: cursor ?? "0",
        nextCursor,
        hasMore,
        partial,
      },
      "items",
      maxResponseBytes,
    );
  });

  // GET /api/files?q=&cursor=&limit=
  app.get("/api/files", (req, res) => {
    const parsed = symbolsListQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid files query parameters",
        details: parsed.error.flatten(),
      });
      return;
    }

    const { cursor, limit, q } = parsed.data;
    let after;
    try {
      after = decodeKeysetCursor(cursor, ["s"]);
    } catch (err) {
      res.status(400).json({ error: /** @type {Error} */ (err).message });
      return;
    }
    const term = q?.trim() ? likeSubstring(q.trim()) : null;
    // Keyset on path. Grouped in path order straight off idx_lineage_state_path, so rows stream
    // and the scan can stop at the budget.
    const scan =
      /** @type {{ rows: Array<{ path: string, symbol_count: number }>, partial: boolean }} */ (
        collectWithBudget(
          db.prepare(
            `
          SELECT path, COUNT(*) AS symbol_count
          FROM lineage_state
          WHERE path > ? AND (? IS NULL OR path LIKE ? ESCAPE '\\')
          GROUP BY path
          ORDER BY path ASC
          LIMIT ?
        `,
          ),
          [after?.[0] ?? "", term, term, limit + 1],
          { maxRows: limit + 1, budget: createQueryBudget(queryBudgetMs) },
        )
      );
    const rows = scan.rows;

    const hasMore = rows.length > limit || scan.partial;
    const items = (hasMore ? rows.slice(0, limit) : rows).map((r) => ({
      path: r.path,
      symbolCount: r.symbol_count,
    }));
    const lastFile = items.at(-1);
    const nextCursor = hasMore
      ? lastFile
        ? encodeKeysetCursor([lastFile.path])
        : (cursor ?? "0")
      : null;
    const partial = scan.partial;

    sendBoundedJson(
      res,
      {
        items,
        cursor: cursor ?? "0",
        nextCursor,
        hasMore,
        partial,
      },
      "items",
      maxResponseBytes,
    );
  });

  // GET /api/file?path=&commit=
  app.get("/api/file", async (req, res) => {
    const start = Date.now();
    const parsed = fileQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid file query parameters",
        details: parsed.error.flatten(),
      });
      return;
    }

    const { path: filePath, commit } = parsed.data;
    const targetOid = commit ?? getIndexStatus(db).headOid ?? "HEAD";
    const content = repoPath
      ? await readSymbolSliceFromGit(repoPath, targetOid, filePath, 1, 50_000)
      : null;

    const budget = createQueryBudget(queryBudgetMs - (Date.now() - start));
    // At an explicit commit, ranges must match that commit's file content, not HEAD.
    const atCommit = commit ? getSymbolsAtCommit(db, filePath, commit) : null;
    if (commit && !atCommit) {
      res.status(404).json({ error: `Commit ${commit} not found in index` });
      return;
    }
    const symbols = atCommit
      ? atCommit.symbols.map((sym) => ({
          symbolId: sym.symbolId,
          qualifiedName: sym.qualifiedName,
          kind: sym.kind,
          startLine: sym.startLine,
          endLine: sym.endLine,
          positionSource: sym.positionSource,
        }))
      : /** @type {{ rows: Array<{ symbol_id: number, qualified_name: string, kind: string, start_line: number, end_line: number }>, partial: boolean }} */ (
          collectWithBudget(
            db.prepare(
              `
            SELECT symbol_id, qualified_name, kind, start_line, end_line
            FROM lineage_state
            WHERE path = ?
            ORDER BY start_line ASC, symbol_id ASC
          `,
            ),
            [filePath],
            { maxRows: Number.MAX_SAFE_INTEGER, budget },
          )
        ).rows.map((r) => ({
          symbolId: r.symbol_id,
          qualifiedName: r.qualified_name,
          kind: r.kind,
          startLine: r.start_line,
          endLine: r.end_line,
          positionSource: "state",
        }));

    // An empty answer is "not found" only if the lookup was not cut short.
    if (content === null && symbols.length === 0 && !budget.exceeded) {
      res.status(404).json({ error: `File ${filePath} not found in index` });
      return;
    }

    const partial = budget.exceeded;
    sendBoundedJson(
      res,
      {
        path: filePath,
        commitOid: targetOid,
        content,
        symbols,
        partial,
      },
      "symbols",
      maxResponseBytes,
    );
  });

  // GET /api/symbol?path=&line=&commit=
  app.get("/api/symbol", (req, res) => {
    const parsed = resolveSymbolQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid query parameters",
        details: parsed.error.flatten(),
      });
      return;
    }

    const result = resolveSymbolAtLocation(db, {
      path: parsed.data.path,
      line: parsed.data.line,
      commitOid: parsed.data.commit,
    });
    if (!result.symbol) {
      res.status(404).json({ error: "No symbol found at the given location" });
      return;
    }

    // One indexed lookup: the answer is complete.
    const partial = false;
    sendBoundedJson(
      res,
      {
        symbol: result.symbol,
        matches: result.matches,
        partial,
      },
      "matches",
      maxResponseBytes,
    );
  });

  // GET /api/symbol/:id/history?cursor=&limit=
  app.get("/api/symbol/:id/history", (req, res) => {
    const idParsed = symbolIdSchema.safeParse(req.params.id);
    const pageParsed = historyQuerySchema.safeParse(req.query);
    if (!idParsed.success || !pageParsed.success) {
      res.status(400).json({
        error: "Invalid symbol history parameters",
        details: {
          id: idParsed.success ? undefined : idParsed.error.flatten(),
          query: pageParsed.success ? undefined : pageParsed.error.flatten(),
        },
      });
      return;
    }

    const symbolId = idParsed.data;
    const { cursor, limit, order } = pageParsed.data;
    const page = getSymbolHistoryPage(db, symbolId, {
      cursor: cursor ?? null,
      limit,
      order,
      budgetMs: queryBudgetMs,
    });
    if (!page) {
      res.status(404).json({ error: `Symbol ${symbolId} not found` });
      return;
    }

    const issues = getSymbolIssueSummary(db, page.symbol);
    const issueCount = issues.count;

    const refactors = getRefactorAttribution(db, symbolId, { limit: 10 });
    const partial = page.partial || issueCount > 0;

    sendBoundedJson(
      res,
      {
        symbol: page.symbol,
        versions: page.versions,
        edges: page.edges,
        refactors,
        totalVersions: page.totalVersions,
        order: page.order,
        cursor: cursor ?? "0",
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
        issueCount,
        issueKinds: issues.kinds,
        partial,
      },
      "versions",
      maxResponseBytes,
    );
  });

  // GET /api/symbol/:id/cochange?cursor=&limit=
  app.get("/api/symbol/:id/cochange", (req, res) => {
    const start = Date.now();
    const idParsed = symbolIdSchema.safeParse(req.params.id);
    const pageParsed = paginationSchema.safeParse(req.query);
    if (!idParsed.success || !pageParsed.success) {
      res.status(400).json({
        error: "Invalid co-change parameters",
        details: {
          id: idParsed.success ? undefined : idParsed.error.flatten(),
          query: pageParsed.success ? undefined : pageParsed.error.flatten(),
        },
      });
      return;
    }

    const symbolId = idParsed.data;
    const exists = db
      .prepare("SELECT id FROM symbols WHERE id = ?")
      .get(symbolId);
    if (!exists) {
      res.status(404).json({ error: `Symbol ${symbolId} not found` });
      return;
    }

    const { cursor, limit } = pageParsed.data;
    const budget = createQueryBudget(queryBudgetMs - (Date.now() - start));
    const allPartners = getCochangeForSymbol(db, symbolId, {
      limit: MAX_LIMIT,
      budget,
    });
    const slice = allPartners.slice(cursor, cursor + limit);
    const hasMore = cursor + slice.length < allPartners.length;
    const nextCursor = hasMore ? String(cursor + slice.length) : null;
    // True only when the budget stopped the scan: the list may then be incomplete.
    const partial = budget.exceeded;

    sendBoundedJson(
      res,
      {
        symbolId,
        items: slice,
        total: allPartners.length,
        cursor: String(cursor),
        nextCursor,
        hasMore,
        partial,
      },
      "items",
      maxResponseBytes,
    );
  });

  // GET /api/symbol/:id/suspects?since=&cursor=&limit=
  app.get("/api/symbol/:id/suspects", async (req, res) => {
    const start = Date.now();
    const idParsed = symbolIdSchema.safeParse(req.params.id);
    const queryParsed = suspectsQuerySchema.safeParse(req.query);
    if (!idParsed.success || !queryParsed.success) {
      res.status(400).json({
        error: "Invalid suspects parameters",
        details: {
          id: idParsed.success ? undefined : idParsed.error.flatten(),
          query: queryParsed.success ? undefined : queryParsed.error.flatten(),
        },
      });
      return;
    }

    const symbolId = idParsed.data;
    const exists = db
      .prepare("SELECT id FROM symbols WHERE id = ?")
      .get(symbolId);
    if (!exists) {
      res.status(404).json({ error: `Symbol ${symbolId} not found` });
      return;
    }

    const { cursor, limit, since } = queryParsed.data;
    // `since` is any revision git can resolve; without a repository, a full OID.
    /** @type {string|undefined} */
    let sinceOid;
    if (since !== undefined) {
      sinceOid = repoPath
        ? ((await resolveCommit(repoPath, since)) ?? undefined)
        : /^[0-9a-f]{40}$/i.test(since)
          ? since.toLowerCase()
          : undefined;
      if (!sinceOid) {
        res
          .status(400)
          .json({ error: `since=${since} does not name a commit` });
        return;
      }
    }
    const budget = createQueryBudget(queryBudgetMs - (Date.now() - start));
    let result;
    try {
      result = getSuspectsForSymbol(db, symbolId, {
        sinceOid,
        limit: 100,
        budget,
      });
    } catch (err) {
      if (/** @type {{ code?: string }} */ (err).code !== "SINCE_NOT_INDEXED")
        throw err;
      res.status(404).json({ error: /** @type {Error} */ (err).message });
      return;
    }
    const slice = result.suspects.slice(cursor, cursor + limit);
    const hasMore = cursor + slice.length < result.suspects.length;
    const nextCursor = hasMore ? String(cursor + slice.length) : null;
    const partial = budget.exceeded;

    sendBoundedJson(
      res,
      {
        symbolId,
        label: "suspect",
        suspects: slice,
        total: result.suspects.length,
        cursor: String(cursor),
        nextCursor,
        hasMore,
        partial,
      },
      "suspects",
      maxResponseBytes,
    );
  });

  // GET /api/commit/:oid
  app.get("/api/commit/:oid", (req, res) => {
    const start = Date.now();
    const oidParsed = commitOidSchema.safeParse(req.params.oid);
    if (!oidParsed.success) {
      res.status(400).json({
        error: "Invalid commit OID",
        details: oidParsed.error.flatten(),
      });
      return;
    }

    const oid = oidParsed.data;
    const commit = db
      .prepare(
        `
        SELECT oid, seq, author_name, author_email, authored_at, committed_at,
               message, is_merge, file_count, skipped_reason
        FROM commits
        WHERE oid = ?
      `,
      )
      .get(oid);
    if (!commit) {
      res.status(404).json({ error: `Commit ${oid} not found` });
      return;
    }

    const budget = createQueryBudget(queryBudgetMs - (Date.now() - start));
    const fileChanges = collectWithBudget(
      db.prepare(
        `
        SELECT path, old_path, status, similarity
        FROM file_changes
        WHERE commit_oid = ?
        ORDER BY path ASC
        LIMIT ?
      `,
      ),
      [oid, MAX_LIMIT],
      { maxRows: MAX_LIMIT, budget },
    ).rows;
    // Lists are capped (`changeSummary.truncated`, `fileChangesTruncated`);
    // `partial` means the time budget cut them.
    const summary = getCommitChangeSummary(db, oid, { budget });
    const partial = budget.exceeded;

    sendBoundedJson(
      res,
      {
        commit,
        fileChanges,
        fileChangesTruncated:
          fileChanges.length <
          /** @type {{ file_count: number }} */ (commit).file_count,
        changeSummary: summary,
        partial,
      },
      "fileChanges",
      maxResponseBytes,
    );
  });

  // GET /api/graph/dependencies?commit=&cursor=&limit=
  app.get("/api/graph/dependencies", (req, res) => {
    const start = Date.now();
    const parsed = dependenciesQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid dependency graph parameters",
        details: parsed.error.flatten(),
      });
      return;
    }

    const { commit, cursor, limit, unresolved } = parsed.data;
    /** @type {{ from: string, to: string }|null} */
    let after = null;
    if (cursor !== "0") {
      try {
        const decoded = JSON.parse(
          Buffer.from(cursor, "base64url").toString("utf8"),
        );
        if (
          !Array.isArray(decoded) ||
          decoded.length !== 2 ||
          typeof decoded[0] !== "string" ||
          typeof decoded[1] !== "string"
        ) {
          throw new Error("bad cursor");
        }
        after = { from: decoded[0], to: decoded[1] };
      } catch {
        res.status(400).json({ error: "Invalid dependencies cursor" });
        return;
      }
    }
    const graphSeq = Number(
      /** @type {{ value: string }|undefined} */ (
        db
          .prepare("SELECT value FROM meta WHERE key = 'imports_last_seq'")
          .get()
      )?.value ?? "0",
    );
    let targetSeq = graphSeq;
    if (commit) {
      const row = /** @type {{ seq: number }|undefined} */ (
        db.prepare("SELECT seq FROM commits WHERE oid = ?").get(commit)
      );
      if (!row) {
        res.status(404).json({ error: `Commit ${commit} not found` });
        return;
      }
      targetSeq = row.seq;
    }

    const budget = createQueryBudget(queryBudgetMs - (Date.now() - start));
    if (parsed.data.path) {
      const fileRows = importEdgesOfPathAtSeq(db, targetSeq, parsed.data.path, {
        limit: limit + 1,
        budget,
      });
      const more = fileRows.length > limit || budget.exceeded;
      const fileEdges = fileRows.slice(0, limit);
      sendBoundedJson(
        res,
        {
          commitSeq: targetSeq,
          graphSeq,
          path: parsed.data.path,
          nodes: Array.from(
            new Set([
              parsed.data.path,
              ...fileEdges.flatMap((e) => [e.from_path, e.to_path]),
            ]),
          ).sort(),
          edges: fileEdges.map((e) => ({
            from: e.from_path,
            to: e.to_path,
            resolved: e.resolved === 1,
            sinceSeq: e.added_seq,
          })),
          cursor: "0",
          nextCursor: null,
          hasMore: more,
          partial: budget.exceeded || targetSeq > graphSeq,
        },
        "edges",
        maxResponseBytes,
      );
      return;
    }
    const rows = importEdgesAtSeq(db, targetSeq, {
      after,
      limit: limit + 1,
      includeUnresolved: unresolved === "1",
      budget,
    });
    const hasMore = rows.length > limit || budget.exceeded;
    const pageEdges = rows.length > limit ? rows.slice(0, limit) : rows;
    const last = pageEdges[pageEdges.length - 1];
    // A budget stop may return no rows; continue from where the scan got to.
    const nextCursor = hasMore
      ? last
        ? Buffer.from(JSON.stringify([last.from_path, last.to_path])).toString(
            "base64url",
          )
        : cursor
      : null;

    const nodes = Array.from(
      new Set(pageEdges.flatMap((e) => [e.from_path, e.to_path])),
    ).sort();
    // The graph only covers commits the import pass has reached.
    const partial = budget.exceeded || targetSeq > graphSeq;

    sendBoundedJson(
      res,
      {
        commitSeq: targetSeq,
        graphSeq,
        nodes,
        edges: pageEdges.map((e) => ({
          from: e.from_path,
          to: e.to_path,
          resolved: e.resolved === 1,
          sinceSeq: e.added_seq,
        })),
        cursor,
        nextCursor,
        hasMore,
        partial,
      },
      "edges",
      maxResponseBytes,
    );
  });

  // GET /api/commits?cursor=&limit=
  app.get("/api/commits", (req, res) => {
    const start = Date.now();
    const parsed = commitsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: "Invalid commits pagination parameters",
        details: parsed.error.flatten(),
      });
      return;
    }

    const { cursor, limit } = parsed.data;
    const budget = createQueryBudget(queryBudgetMs - (Date.now() - start));
    const rows =
      /** @type {{ rows: Array<{ oid: string, seq: number, author_name: string|null, authored_at: number, message: string|null, file_count: number, skipped_reason: string|null }>, partial: boolean }} */ (
        collectWithBudget(
          db.prepare(
            `
            SELECT oid, seq, author_name, authored_at, message, file_count, skipped_reason
            FROM commits
            WHERE seq > ?
            ORDER BY seq ASC
            LIMIT ?
          `,
          ),
          [cursor, limit + 1],
          { maxRows: limit + 1, budget },
        )
      ).rows;

    const hasMore = rows.length > limit || budget.exceeded;
    const items = rows.length > limit ? rows.slice(0, limit) : rows;
    // Keyset on seq: the cursor is the last returned commit's seq (or the same
    // cursor when the budget stopped before any row).
    const nextCursor = hasMore
      ? String(items.length > 0 ? items[items.length - 1].seq : cursor)
      : null;
    const partial = budget.exceeded;

    sendBoundedJson(
      res,
      {
        commits: items,
        cursor: String(cursor),
        nextCursor,
        hasMore,
        partial,
      },
      "commits",
      maxResponseBytes,
    );
  });

  // GET /api/symbol/:id/diff?fromVersion=&toVersion=
  app.get("/api/symbol/:id/diff", async (req, res) => {
    const idParsed = symbolIdSchema.safeParse(req.params.id);
    const queryParsed = diffQuerySchema.safeParse(req.query);
    if (!idParsed.success || !queryParsed.success) {
      res.status(400).json({
        error: "Invalid symbol diff parameters",
        details: {
          id: idParsed.success ? undefined : idParsed.error.flatten(),
          query: queryParsed.success ? undefined : queryParsed.error.flatten(),
        },
      });
      return;
    }

    const symbolId = idParsed.data;
    const { fromVersion, toVersion } = queryParsed.data;

    const selectVersion = db.prepare(`
      SELECT id, symbol_id, commit_oid, commit_seq, path, qualified_name, kind,
             start_line, end_line, change_class
      FROM symbol_versions
      WHERE id = ? AND symbol_id = ?
    `);
    const toRow =
      /** @type {{ id: number, symbol_id: number, commit_oid: string, commit_seq: number, path: string, qualified_name: string, kind: string, start_line: number, end_line: number, change_class: string|null }|undefined} */ (
        selectVersion.get(toVersion, symbolId)
      );
    if (!toRow) {
      res.status(404).json({ error: `Target version ${toVersion} not found` });
      return;
    }

    let fromRow = null;
    if (fromVersion === 0) {
      fromRow = null;
    } else if (fromVersion) {
      fromRow =
        /** @type {typeof toRow} */ (
          selectVersion.get(fromVersion, symbolId)
        ) ?? null;
    } else {
      fromRow =
        /** @type {typeof toRow} */ (
          db
            .prepare(
              `
              SELECT id, symbol_id, commit_oid, commit_seq, path, qualified_name, kind,
                     start_line, end_line, change_class
              FROM symbol_versions
              WHERE symbol_id = ? AND commit_seq < ?
              ORDER BY commit_seq DESC, id DESC
              LIMIT 1
            `,
            )
            .get(symbolId, toRow.commit_seq)
        ) ?? null;
    }

    let beforeSource = null;
    let afterSource = null;
    if (repoPath) {
      afterSource = await readSymbolSliceFromGit(
        repoPath,
        toRow.commit_oid,
        toRow.path,
        toRow.start_line,
        toRow.end_line,
      );
      if (fromRow) {
        beforeSource = await readSymbolSliceFromGit(
          repoPath,
          fromRow.commit_oid,
          fromRow.path,
          fromRow.start_line,
          fromRow.end_line,
        );
      }
    }

    // Source text is missing when git could not read a blob in time.
    const partial =
      Boolean(repoPath) &&
      (afterSource === null || (fromRow !== null && beforeSource === null));
    sendBoundedJson(
      res,
      {
        symbolId,
        fromVersion: fromRow,
        toVersion: toRow,
        beforeSource,
        afterSource,
        partial,
      },
      null,
      maxResponseBytes,
    );
  });

  if (options.staticDir) {
    app.use(express.static(options.staticDir));
  }

  // Unknown API routes and unexpected errors answer in JSON, never with Express's
  // HTML stack-trace page.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use(
    /** @type {import("express").ErrorRequestHandler} */ (
      (err, _req, res, _next) => {
        const message = err instanceof Error ? err.message : String(err);
        if (res.headersSent) return;
        res.status(500).json({ error: "Internal error", detail: message });
      }
    ),
  );

  return app;
}

/**
 * A repository the server can answer for.
 * @typedef {{ id: string, name: string, path: string, dbPath: string, indexedAt?: string|null }} ServedRepo
 */

/**
 * Express app serving several indexed repositories, each with its own read-only
 * database opened on first use:
 *
 * - `GET /api/repos`: the repositories, with the default one marked
 * - `/api/r/:repoId/...`: the single-repository API (`createApp`) for that repository
 * - `/api/...`: the same API for the default repository
 * - everything else: the web UI, when `staticDir` is set
 *
 * @param {{ repos: ServedRepo[], defaultRepoId?: string|null, queryBudgetMs?: number, maxResponseBytes?: number, staticDir?: string }} options
 * @returns {{ app: import("express").Express, close: () => void }}
 */
export function createMultiRepoApp(options) {
  const repos = options.repos;
  const defaultRepoId = options.defaultRepoId ?? repos[0]?.id ?? null;
  /** @type {Map<string, { db: import("better-sqlite3").Database, app: import("express").Express }>} */
  const opened = new Map();

  /** @param {ServedRepo} repo */
  const openRepo = (repo) => {
    let entry = opened.get(repo.id);
    if (!entry) {
      const db = openReadOnlyDatabase(repo.dbPath);
      entry = {
        db,
        app: createApp({
          db,
          repoPath: repo.path,
          queryBudgetMs: options.queryBudgetMs,
          maxResponseBytes: options.maxResponseBytes,
        }),
      };
      opened.set(repo.id, entry);
    }
    return entry;
  };

  /**
   * Summary of one repository for the picker. An index that cannot be opened is
   * listed as unavailable with the reason, not hidden.
   * @param {ServedRepo} repo
   */
  const describeRepo = (repo) => {
    const base = {
      id: repo.id,
      name: repo.name,
      path: repo.path,
      indexedAt: repo.indexedAt ?? null,
      isDefault: repo.id === defaultRepoId,
    };
    if (!existsSync(repo.dbPath)) {
      return { ...base, available: false, error: "Index file not found" };
    }
    try {
      const { db } = openRepo(repo);
      const commits = /** @type {{ n: number, last: number|null }} */ (
        db
          .prepare(
            "SELECT COUNT(*) AS n, MAX(committed_at) AS last FROM commits",
          )
          .get()
      );
      const symbols = /** @type {{ n: number }} */ (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM symbols WHERE last_commit_seq IS NULL",
          )
          .get()
      );
      return {
        ...base,
        available: true,
        commitCount: commits.n,
        lastCommitAt: commits.last,
        liveSymbols: symbols.n,
      };
    } catch (err) {
      return {
        ...base,
        available: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };

  /**
   * Hand a request to a repository's app, which routes on `/api/...`.
   * @param {ServedRepo|undefined} repo
   * @param {import("express").Request} req
   * @param {import("express").Response} res
   * @param {import("express").NextFunction} next
   */
  const forward = (repo, req, res, next) => {
    if (!repo) {
      res.status(404).json({ error: "Unknown repository" });
      return;
    }
    if (!existsSync(repo.dbPath)) {
      res
        .status(404)
        .json({ error: `Index not found for ${repo.name}: ${repo.dbPath}` });
      return;
    }
    let entry;
    try {
      entry = openRepo(repo);
    } catch (err) {
      res.status(500).json({
        error: `Could not open the index for ${repo.name}`,
        detail: err instanceof Error ? err.message : String(err),
      });
      return;
    }
    req.url = `/api${req.url}`;
    entry.app(req, res, next);
  };

  const app = express();
  app.disable("x-powered-by");

  app.get("/api/repos", (_req, res) => {
    res.json({ defaultRepoId, repos: repos.map(describeRepo) });
  });
  app.use("/api/r/:repoId", (req, res, next) => {
    forward(
      repos.find((r) => r.id === req.params.repoId),
      req,
      res,
      next,
    );
  });
  app.use("/api", (req, res, next) => {
    forward(
      repos.find((r) => r.id === defaultRepoId),
      req,
      res,
      next,
    );
  });
  if (options.staticDir) {
    app.use(express.static(options.staticDir));
  }

  return {
    app,
    close: () => {
      for (const { db } of opened.values()) {
        try {
          db.close();
        } catch {
          // ignore close errors
        }
      }
      opened.clear();
    },
  };
}

/**
 * Start the Strata HTTP server: one repository (`dbPath`, `repoPath`) or several
 * (`repos`, `defaultRepoId`), each index opened read-only. Rejects when the port
 * cannot be bound (for example, another server already uses it).
 * @param {{ dbPath?: string, repoPath?: string, repos?: ServedRepo[], defaultRepoId?: string|null, port?: number, host?: string, queryBudgetMs?: number, maxResponseBytes?: number, staticDir?: string }} options
 * @returns {Promise<{ server: import("node:http").Server, port: number, close: () => Promise<void> }>}
 */
export async function startServer(options) {
  /** @type {ServedRepo[]} */
  let repos;
  if (options.repos) {
    repos = options.repos;
  } else if (options.dbPath) {
    const path = resolve(options.repoPath ?? dirname(options.dbPath));
    repos = [
      {
        id: repoIdForPath(path),
        name: basename(path) || path,
        path,
        dbPath: resolve(options.dbPath),
      },
    ];
    // Fail now, as a single-repository server always has: an index that cannot
    // be opened is an error, not an empty listing.
    openReadOnlyDatabase(repos[0].dbPath).close();
  } else {
    throw new Error("startServer needs dbPath or repos");
  }
  const multi = createMultiRepoApp({
    repos,
    defaultRepoId: options.defaultRepoId ?? repos[0]?.id ?? null,
    queryBudgetMs: options.queryBudgetMs,
    maxResponseBytes: options.maxResponseBytes,
    staticDir: options.staticDir,
  });

  const port = options.port ?? 3141;
  const host = options.host ?? "127.0.0.1";

  return new Promise((resolvePromise, reject) => {
    const server = http.createServer(multi.app);
    server.once("error", (err) => {
      multi.close();
      /** @type {NodeJS.ErrnoException} */
      const e = err;
      reject(
        e.code === "EADDRINUSE"
          ? Object.assign(
              new Error(
                `Port ${port} on ${host} is already in use (is another \`strata serve\` running?). Stop it, or pass --port.`,
              ),
              { code: "EADDRINUSE" },
            )
          : err,
      );
    });
    server.listen(port, host, () => {
      const addr = server.address();
      const boundPort = addr && typeof addr === "object" ? addr.port : port;
      resolvePromise({
        server,
        port: boundPort,
        close: () =>
          new Promise((resClose, rejClose) => {
            server.close((err) => {
              multi.close();
              if (err) rejClose(err);
              else resClose();
            });
          }),
      });
    });
  });
}
