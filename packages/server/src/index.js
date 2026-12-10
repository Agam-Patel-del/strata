// @ts-check

import express from "express";
import { z } from "zod";
import { getIndexStatus, openReadOnlyDatabase } from "@strata/core";
import { getSymbolHistory, resolveSymbolAtLocation } from "@strata/lineage";
import {
  getCochangeForSymbol,
  getCommitChangeSummary,
  getRefactorAttribution,
  getSuspectsForSymbol,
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
const dependenciesQuerySchema = paginationSchema.extend({
  commit: z
    .string()
    .regex(/^[0-9a-f]{40}$/i, "commit must be a 40-character hex OID")
    .optional(),
});

/**
 * Send a JSON response enforcing a hard byte cap; trims `listKey` if needed and sets `partial: true`.
 * @param {import("express").Response} res
 * @param {Record<string, unknown>} payload
 * @param {string|null} listKey
 * @param {number} maxBytes
 */
function sendBoundedJson(res, payload, listKey, maxBytes) {
  let json = JSON.stringify(payload);
  if (Buffer.byteLength(json, "utf8") <= maxBytes || !listKey) {
    res.type("application/json").send(json);
    return;
  }

  const arr = payload[listKey];
  if (!Array.isArray(arr)) {
    res.type("application/json").send(json);
    return;
  }

  const trimmed = [...arr];
  while (
    trimmed.length > 0 &&
    Buffer.byteLength(
      JSON.stringify({
        ...payload,
        [listKey]: trimmed,
        partial: true,
        truncated: true,
      }),
      "utf8",
    ) > maxBytes
  ) {
    trimmed.pop();
  }

  json = JSON.stringify({
    ...payload,
    [listKey]: trimmed,
    partial: true,
    truncated: true,
  });
  res.type("application/json").send(json);
}

/**
 * Create the Express query API app backed by a read-only SQLite database.
 * @param {{ db: import("better-sqlite3").Database, queryBudgetMs?: number, maxResponseBytes?: number, staticDir?: string }} options
 * @returns {import("express").Express}
 */
export function createApp(options) {
  const { db } = options;
  const queryBudgetMs = options.queryBudgetMs ?? DEFAULT_QUERY_BUDGET_MS;
  const maxResponseBytes =
    options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;

  const app = express();
  app.disable("x-powered-by");

  // GET /api/status
  app.get("/api/status", (_req, res) => {
    const start = Date.now();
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

    const partial = Date.now() - start > queryBudgetMs || status.issueCount > 0;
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

  // GET /api/symbol?path=&line=&commit=
  app.get("/api/symbol", (req, res) => {
    const start = Date.now();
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

    const partial = Date.now() - start > queryBudgetMs;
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
    const start = Date.now();
    const idParsed = symbolIdSchema.safeParse(req.params.id);
    const pageParsed = paginationSchema.safeParse(req.query);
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
    const { cursor, limit } = pageParsed.data;
    const fullHistory = getSymbolHistory(db, symbolId, { limit: 1000 });
    if (!fullHistory) {
      res.status(404).json({ error: `Symbol ${symbolId} not found` });
      return;
    }

    const slice = fullHistory.versions.slice(cursor, cursor + limit);
    const hasMore = cursor + slice.length < fullHistory.versions.length;
    const nextCursor = hasMore ? String(cursor + slice.length) : null;

    const issueCount = /** @type {{ count: number }} */ (
      db
        .prepare(
          `
          SELECT COUNT(*) AS count
          FROM index_issues ii
          JOIN symbol_versions sv ON sv.commit_oid = ii.commit_oid AND sv.path = ii.path
          WHERE sv.symbol_id = ?
        `,
        )
        .get(symbolId)
    ).count;

    const refactors = getRefactorAttribution(db, symbolId, { limit: 10 });
    const partial = Date.now() - start > queryBudgetMs || issueCount > 0;

    sendBoundedJson(
      res,
      {
        symbol: fullHistory.symbol,
        versions: slice,
        edges: fullHistory.edges.slice(0, MAX_LIMIT),
        refactors,
        totalVersions: fullHistory.versions.length,
        cursor: String(cursor),
        nextCursor,
        hasMore,
        issueCount,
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
    const allPartners = getCochangeForSymbol(db, symbolId, {
      limit: MAX_LIMIT,
    });
    const slice = allPartners.slice(cursor, cursor + limit);
    const hasMore = cursor + slice.length < allPartners.length;
    const nextCursor = hasMore ? String(cursor + slice.length) : null;
    const partial = Date.now() - start > queryBudgetMs;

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
  app.get("/api/symbol/:id/suspects", (req, res) => {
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
    const result = getSuspectsForSymbol(db, symbolId, {
      sinceOid: since,
      limit: 100,
    });
    const slice = result.suspects.slice(cursor, cursor + limit);
    const hasMore = cursor + slice.length < result.suspects.length;
    const nextCursor = hasMore ? String(cursor + slice.length) : null;
    const partial = Date.now() - start > queryBudgetMs;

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

    const fileChanges = db
      .prepare(
        `
        SELECT path, old_path, status, similarity
        FROM file_changes
        WHERE commit_oid = ?
        ORDER BY path ASC
        LIMIT ?
      `,
      )
      .all(oid, MAX_LIMIT);
    const summary = getCommitChangeSummary(db, oid);
    const partial = Date.now() - start > queryBudgetMs;

    sendBoundedJson(
      res,
      {
        commit,
        fileChanges,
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

    const { commit, cursor, limit } = parsed.data;
    let targetSeq;
    if (commit) {
      const row = /** @type {{ seq: number }|undefined} */ (
        db.prepare("SELECT seq FROM commits WHERE oid = ?").get(commit)
      );
      if (!row) {
        res.status(404).json({ error: `Commit ${commit} not found` });
        return;
      }
      targetSeq = row.seq;
    } else {
      const row = /** @type {{ seq: number|null }} */ (
        db.prepare("SELECT MAX(commit_seq) AS seq FROM import_edges").get()
      );
      targetSeq = row.seq ?? 0;
    }

    const edges = /** @type {Array<{ from_path: string, to_path: string }>} */ (
      db
        .prepare(
          `
            SELECT from_path, to_path
            FROM import_edges
            WHERE commit_seq = ?
            ORDER BY from_path ASC, to_path ASC
            LIMIT ? OFFSET ?
          `,
        )
        .all(targetSeq, limit + 1, cursor)
    );

    const hasMore = edges.length > limit;
    const pageEdges = hasMore ? edges.slice(0, limit) : edges;
    const nextCursor = hasMore ? String(cursor + pageEdges.length) : null;

    const nodes = Array.from(
      new Set(pageEdges.flatMap((e) => [e.from_path, e.to_path])),
    ).sort();
    const partial = Date.now() - start > queryBudgetMs;

    sendBoundedJson(
      res,
      {
        commitSeq: targetSeq,
        nodes,
        edges: pageEdges.map((e) => ({ from: e.from_path, to: e.to_path })),
        cursor: String(cursor),
        nextCursor,
        hasMore,
        partial,
      },
      "edges",
      maxResponseBytes,
    );
  });

  if (options.staticDir) {
    app.use(express.static(options.staticDir));
  }

  return app;
}

/**
 * Start the Strata HTTP query API server backed by a read-only SQLite connection.
 * @param {{ dbPath: string, port?: number, host?: string, queryBudgetMs?: number, maxResponseBytes?: number, staticDir?: string }} options
 * @returns {Promise<{ server: import("node:http").Server, port: number, close: () => Promise<void> }>}
 */
export async function startServer(options) {
  const db = openReadOnlyDatabase(options.dbPath);
  const app = createApp({
    db,
    queryBudgetMs: options.queryBudgetMs,
    maxResponseBytes: options.maxResponseBytes,
    staticDir: options.staticDir,
  });

  const port = options.port ?? 3141;
  const host = options.host ?? "127.0.0.1";

  return new Promise((resolve, reject) => {
    const server = app.listen(port, host, () => {
      const addr = server.address();
      const boundPort =
        addr && typeof addr === "object" ? addr.port : (options.port ?? 3141);
      resolve({
        server,
        port: boundPort,
        close: () =>
          new Promise((resClose, rejClose) => {
            server.close((err) => {
              try {
                db.close();
              } catch {
                // ignore close errors
              }
              if (err) rejClose(err);
              else resClose();
            });
          }),
      });
    });
    server.on("error", (err) => {
      try {
        db.close();
      } catch {
        // ignore
      }
      reject(err);
    });
  });
}
