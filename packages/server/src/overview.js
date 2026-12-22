// @ts-check

import { Worker } from "node:worker_threads";

/**
 * The repository overview (the UI's landing page) and its key: the indexed HEAD.
 * @typedef {{ key: string, body: Record<string, unknown> }} OverviewResult
 */

/**
 * Compute the overview in one read transaction, so the key and the body describe
 * the same indexed history. Every query is bounded in rows returned (LIMIT, or one
 * row per month), but the monthly change counts and the most-changed symbols read
 * every symbol version: on React (352k versions) about 0.2 s warm and 0.9 s cold.
 * That is why the server runs this on a worker thread (`createOverviewCache`).
 * @param {import("better-sqlite3").Database} db
 * @returns {OverviewResult}
 */
export function computeOverview(db) {
  return db.transaction(() => {
    const head = /** @type {{ seq: number|null, oid: string|null }} */ (
      db
        .prepare(
          "SELECT MAX(seq) AS seq, (SELECT oid FROM commits ORDER BY seq DESC LIMIT 1) AS oid FROM commits",
        )
        .get()
    );
    const totals = db
      .prepare(
        `SELECT COUNT(*) AS commits, MIN(authored_at) AS firstAt,
                MAX(authored_at) AS lastAt,
                COUNT(DISTINCT COALESCE(author_name, author_email)) AS authors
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
    // A pool for the UI, which shows the first 12 outside test code.
    const hotSymbols = db
      .prepare(
        `SELECT s.id AS symbolId, s.kind, hot.versions,
                sv.path, sv.qualified_name AS qualifiedName,
                sv.start_line AS startLine, sv.end_line AS endLine,
                (SELECT COUNT(DISTINCT COALESCE(c.author_name, c.author_email))
                 FROM symbol_versions x JOIN commits c ON c.oid = x.commit_oid
                 WHERE x.symbol_id = s.id) AS authors
         FROM (SELECT symbol_id, COUNT(*) AS versions FROM symbol_versions
               GROUP BY symbol_id ORDER BY versions DESC LIMIT 60) hot
         JOIN symbols s ON s.id = hot.symbol_id AND s.last_commit_seq IS NULL
         JOIN lineage_state sv ON sv.symbol_id = s.id
         ORDER BY hot.versions DESC, s.id ASC
         LIMIT 36`,
      )
      .all();
    // The latest changes, for the UI to group by commit after it leaves out
    // test code: the 12 newest commits with a qualifying change (found through
    // the commit_seq index, so only their rows are read), at most 16 rows
    // each, with each commit's full count. Each commit's date, author and
    // subject are sent once, in `recentCommits`, instead of on each row.
    const recentRows = db
      .prepare(
        `WITH latest AS (
           SELECT DISTINCT commit_seq FROM symbol_versions
           WHERE change_class IN ('behavior', 'signature', 'add', 'refactor')
           ORDER BY commit_seq DESC LIMIT 12
         ),
         ranked AS (
           SELECT v.symbol_id, v.qualified_name, v.kind, v.path, v.start_line,
                  v.change_class, v.commit_oid, v.commit_seq, v.id,
                  -- Rows outside likely test code first, so the cap rarely leaves the UI
                  -- (which applies the exact rule) only tests to show.
                  ROW_NUMBER() OVER (
                    PARTITION BY v.commit_seq
                    ORDER BY (lower(v.path) LIKE '%test%' OR lower(v.path) LIKE '%spec%'
                              OR lower(v.path) LIKE '%fixture%') ASC, v.id DESC
                  ) AS rn,
                  COUNT(*) OVER (PARTITION BY v.commit_seq) AS commitTotal
           FROM symbol_versions v
           JOIN symbols s ON s.id = v.symbol_id AND s.last_commit_seq IS NULL
           WHERE v.commit_seq IN (SELECT commit_seq FROM latest)
             AND v.change_class IN ('behavior', 'signature', 'add', 'refactor')
         )
         SELECT r.symbol_id AS symbolId, r.qualified_name AS qualifiedName,
                r.kind, r.path, r.start_line AS startLine,
                r.change_class AS changeClass, r.commit_oid AS commitOid,
                r.commitTotal,
                c.authored_at AS authoredAt, c.author_name AS authorName,
                -- The subject line only: the list shows nothing else.
                substr(CASE WHEN instr(c.message, char(10)) > 0
                            THEN substr(c.message, 1, instr(c.message, char(10)) - 1)
                            ELSE c.message END, 1, 200) AS message
         FROM ranked r JOIN commits c ON c.oid = r.commit_oid
         WHERE r.rn <= 16
         ORDER BY r.commit_seq DESC, r.id DESC`,
      )
      .all();
    /** @type {Record<string, { authoredAt: number, authorName: string|null, message: string|null, total: number }>} */
    const recentCommits = {};
    const recentChanges = recentRows.map((row) => {
      const { authoredAt, authorName, message, commitTotal, ...change } =
        /** @type {Record<string, any>} */ (row);
      recentCommits[change.commitOid] ??= {
        authoredAt,
        authorName,
        message,
        total: commitTotal,
      };
      return change;
    });
    // People, not addresses: one author who committed from several emails is
    // one row.
    const topAuthors = db
      .prepare(
        `SELECT author_name AS name, COUNT(*) AS commits FROM commits
         GROUP BY COALESCE(author_name, author_email)
         ORDER BY commits DESC, name ASC LIMIT 8`,
      )
      .all();
    return {
      key: overviewKey(head),
      body: {
        totals: { .../** @type {object} */ (totals), liveSymbols, files },
        months: [...months.values()],
        hotSymbols,
        recentChanges,
        recentCommits,
        topAuthors,
      },
    };
  })();
}

/** @param {{ seq: number|null, oid: string|null }} head */
function overviewKey(head) {
  return `${head.seq}:${head.oid}`;
}

/**
 * The current overview key: one indexed lookup.
 * @param {import("better-sqlite3").Database} db
 */
function currentOverviewKey(db) {
  return overviewKey(
    /** @type {{ seq: number|null, oid: string|null }} */ (
      db
        .prepare(
          "SELECT MAX(seq) AS seq, (SELECT oid FROM commits ORDER BY seq DESC LIMIT 1) AS oid FROM commits",
        )
        .get()
    ),
  );
}

/**
 * Run `computeOverview` on a worker thread with its own read-only connection.
 * @param {string} dbPath
 * @returns {Promise<OverviewResult>}
 */
function computeOverviewInWorker(dbPath) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL("./overview-worker.js", import.meta.url),
      {
        workerData: { dbPath },
      },
    );
    // A server shutting down does not wait for an overview nobody will read.
    worker.unref();
    let settled = false;
    worker.once("message", (/** @type {OverviewResult} */ result) => {
      settled = true;
      resolve(result);
    });
    worker.once("error", (err) => {
      settled = true;
      reject(err);
    });
    worker.once("exit", (code) => {
      if (!settled)
        reject(new Error(`Overview worker exited with code ${code}`));
    });
  });
}

/**
 * The overview of one database, computed once per indexed HEAD off the main
 * thread, so no other request waits for it. `get` waits at most `budgetMs`; an
 * overview not ready by then is `{ pending: true }`, and the computation goes on
 * for the next request. A failed computation rejects that request and is retried
 * by the next one. An in-memory database has no file for a worker to open and is
 * computed inline.
 * @param {import("better-sqlite3").Database} db
 */
export function createOverviewCache(db) {
  /** @type {OverviewResult|null} */
  let ready = null;
  /** @type {{ key: string, promise: Promise<OverviewResult> }|null} */
  let running = null;

  return {
    /**
     * @param {number} budgetMs
     * @returns {Promise<{ body: Record<string, unknown> }|{ pending: true }>}
     */
    async get(budgetMs) {
      const key = currentOverviewKey(db);
      if (ready?.key === key) return { body: ready.body };
      if (db.memory) {
        ready = computeOverview(db);
        return { body: ready.body };
      }
      let job = running?.key === key ? running : null;
      if (!job) {
        const promise = computeOverviewInWorker(db.name);
        const entry = { key, promise };
        running = entry;
        job = entry;
        promise.then(
          (result) => {
            if (running === entry) running = null;
            ready = result;
          },
          () => {
            if (running === entry) running = null;
          },
        );
      }
      /** @type {ReturnType<typeof setTimeout>|undefined} */
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(resolve, Math.max(0, budgetMs), null);
      });
      try {
        const result = await Promise.race([job.promise, timeout]);
        // The worker read the history at that moment; a newer HEAD is computed
        // by the next request.
        return result ? { body: result.body } : { pending: true };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
