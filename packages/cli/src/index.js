// @ts-check

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
} from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import {
  createLogger,
  createSignalCoordinator,
  getIndexStatus,
  indexRepository,
  openDatabase,
  listRegisteredRepos,
  openReadOnlyDatabase,
  parseConfig,
  registerRepo,
  registryPath,
  repoIdForPath,
  resolveCommit,
  unregisterRepo,
} from "@strata/core";
import {
  buildLineageAsync,
  getSymbolHistoryPage,
  resolveSymbolAtLocation,
} from "@strata/lineage";
import {
  analyzeRepository,
  getCochangeForSymbol,
  getRefactorAttribution,
  getSuspectsForSymbol,
  runBisect,
} from "@strata/analysis";
import {
  checkIndexReadable,
  isLoopbackHost,
  startServer,
} from "@strata/server";

export const EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  INVALID_ARGS: 2,
  NOT_FOUND: 3,
};

/**
 * The warning `strata serve` prints when bound to an address other machines can
 * reach, or null for a loopback address.
 * @param {string} host
 * @returns {string|null}
 */
export function exposureWarning(host) {
  if (isLoopbackHost(host)) return null;
  return `Warning: --host ${host} makes Strata reachable from other machines. It has no authentication, so anyone who can reach it can read the source code of every served repository.`;
}

/**
 * Resolve default database path `<repo>/.strata/index.db` or explicit `--db`.
 * @param {string} repoPath
 * @param {string} [dbOption]
 * @returns {string}
 */
export function resolveDbPath(repoPath, dbOption) {
  if (dbOption) return resolve(dbOption);
  return join(resolve(repoPath), ".strata", "index.db");
}

/**
 * Load optional `<repo>/strata.config.json` and apply CLI overrides.
 * @param {string} repoPath
 * @param {{ since?: string, history?: string, workers?: string }} [overrides]
 */
function loadRepoConfig(repoPath, overrides = {}) {
  const configPath = join(resolve(repoPath), "strata.config.json");
  /** @type {Record<string, any>} */
  const raw = existsSync(configPath)
    ? JSON.parse(readFileSync(configPath, "utf8"))
    : {};

  if (overrides.since !== undefined || overrides.history !== undefined) {
    raw.history = { ...(raw.history ?? {}) };
    if (overrides.since !== undefined) raw.history.since = overrides.since;
    if (overrides.history !== undefined) raw.history.mode = overrides.history;
  }
  if (overrides.workers !== undefined) {
    const parsedWorkers = Number.parseInt(overrides.workers, 10);
    if (!Number.isInteger(parsedWorkers) || parsedWorkers <= 0) {
      throw new Error(`Invalid --workers value: ${overrides.workers}`);
    }
    raw.pipeline = { ...(raw.pipeline ?? {}), workers: parsedWorkers };
  }

  return parseConfig(raw);
}

/**
 * Turn a user-supplied file path into the repository-relative, slash-separated form
 * the index stores: `./src/a.ts`, `src\\a.ts`, `src/x/../a.ts` and an absolute path
 * inside the repository all become `src/a.ts`. Relative paths are relative to the
 * repository root. Throws for a path outside the repository.
 * @param {string} repoPath
 * @param {string} path
 */
export function normalizeRepoPath(repoPath, path) {
  const root = resolve(repoPath);
  const rel = isAbsolute(path) ? relative(root, path) : path;
  const normalized = posix
    .normalize(rel.replaceAll("\\", "/"))
    .replace(/^(\.\/)+/, "");
  if (
    normalized === "." ||
    normalized === "" ||
    normalized.startsWith("../") ||
    normalized === ".."
  ) {
    throw new Error(
      `Path "${path}" is not a file inside the repository ${root}`,
    );
  }
  return normalized;
}

/**
 * Parse a `<path>:<line>` target argument. With `repoPath`, the path is normalized
 * to the index's repository-relative form (see `normalizeRepoPath`).
 * @param {string} target
 * @param {string} [repoPath]
 * @returns {{ path: string, line: number }}
 */
export function parsePathLine(target, repoPath) {
  const lastColon = target.lastIndexOf(":");
  if (lastColon <= 0) {
    throw new Error(`Expected <path>:<line>, received "${target}"`);
  }
  const path = target.slice(0, lastColon);
  const lineStr = target.slice(lastColon + 1);
  if (!/^\d+$/.test(lineStr)) {
    throw new Error(`Invalid line number in "${target}"`);
  }
  const line = Number.parseInt(lineStr, 10);
  if (line <= 0) {
    throw new Error(`Line number must be positive in "${target}"`);
  }
  return { path: repoPath ? normalizeRepoPath(repoPath, path) : path, line };
}

/**
 * Compare the indexed HEAD with the repository's current HEAD.
 * @param {string} repoPath
 * @param {string|null} indexedHead
 * @returns {{ repoHeadOid: string|null, commitsBehind: number|null, describe: string }}
 */
function repoStaleness(repoPath, indexedHead) {
  const git = (/** @type {string[]} */ args) => {
    const r = spawnSync("git", args, {
      cwd: repoPath,
      encoding: "utf8",
      timeout: 10_000,
    });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const repoHeadOid = git(["rev-parse", "HEAD"]);
  if (repoHeadOid === null)
    return { repoHeadOid, commitsBehind: null, describe: "cannot read" };
  if (indexedHead === null)
    return { repoHeadOid, commitsBehind: null, describe: "not indexed yet" };
  if (repoHeadOid === indexedHead)
    return { repoHeadOid, commitsBehind: 0, describe: "up to date" };
  const count = git(["rev-list", "--count", `${indexedHead}..${repoHeadOid}`]);
  const isAncestor =
    spawnSync(
      "git",
      ["merge-base", "--is-ancestor", indexedHead, repoHeadOid],
      {
        cwd: repoPath,
        timeout: 10_000,
      },
    ).status === 0;
  if (!isAncestor || count === null)
    return {
      repoHeadOid,
      commitsBehind: null,
      describe:
        "history was rewritten; run `strata index` (it will ask for --reindex)",
    };
  return {
    repoHeadOid,
    commitsBehind: Number(count),
    describe: `${count} new commit(s); run \`strata index\``,
  };
}

/**
 * Build the Strata CLI program with injectable streams for clean testing.
 * @param {{ stdout?: NodeJS.WritableStream, stderr?: NodeJS.WritableStream, setExitCode?: (code: number) => void }} [io]
 * @returns {Command}
 */
export function createCli(io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const setExitCode =
    io.setExitCode ??
    ((code) => {
      process.exitCode = code;
    });

  const writeOut = (/** @type {string} */ text) => {
    stdout.write(`${text}\n`);
  };
  const writeErr = (/** @type {string} */ text) => {
    stderr.write(`${text}\n`);
  };

  /**
   * @param {boolean|undefined} asJson
   * @param {unknown} data
   * @param {string} humanText
   */
  const emitResult = (asJson, data, humanText) => {
    if (asJson) {
      writeOut(JSON.stringify(data, null, 2));
    } else {
      writeOut(humanText);
    }
  };

  /**
   * @param {boolean|undefined} asJson
   * @param {number} code
   * @param {string} message
   */
  const fail = (asJson, code, message) => {
    setExitCode(code);
    if (asJson) {
      writeOut(JSON.stringify({ error: message, exitCode: code }, null, 2));
    } else {
      writeErr(`Error: ${message}`);
    }
  };

  const program = new Command();
  program
    .name("strata")
    .description(
      "Reconstruct symbol lineage, co-change, and regression suspects",
    )
    .version("0.1.0");

  // strata index <repo>
  program
    .command("index <repo>")
    .description("Index Git history, symbols, lineage, and analysis")
    .option("--db <path>", "SQLite index database path")
    .option("--since <rev>", "Start indexing after revision")
    .option("--history <mode>", "History traversal mode (first-parent|full)")
    .option("--workers <n>", "Parser worker count")
    .option(
      "--reindex",
      "Drop the index (history, lineage, analysis) and rebuild it; the parse cache is kept",
    )
    .option(
      "--log-level <level>",
      "Write JSON logs to stderr at this level (debug|info|warn|error); info adds progress heartbeats",
    )
    .option("--json", "Emit JSON output")
    .action(async (repo, opts) => {
      const repoPath = resolve(repo);
      const dbPath = resolveDbPath(repoPath, opts.db);
      let config;
      try {
        config = loadRepoConfig(repoPath, {
          since: opts.since,
          history: opts.history,
          workers: opts.workers,
        });
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }

      /** @type {import("better-sqlite3").Database} */
      let db;
      try {
        mkdirSync(dirname(dbPath), { recursive: true });
        db = openDatabase(dbPath);
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          `Could not open the index at ${dbPath}: ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }
      const logger = createLogger({
        // Off unless asked for: the run summary already reports issues.
        level: opts.logLevel ?? process.env.LOG_LEVEL ?? "silent",
      });
      /** @param {{ stage: string, processed: number, ratePerSec: number, rssMb: number }} info */
      const onHeartbeat = (info) =>
        logger.info({ event: "heartbeat", ...info }, `${info.stage} progress`);
      const issuesBefore =
        /** @type {{ id: number|null }} */ (
          db.prepare("SELECT MAX(id) AS id FROM index_issues").get()
        ).id ?? 0;
      const coordinator = createSignalCoordinator(() => {
        writeErr(
          "Signal received; draining in-flight work and checkpointing...",
        );
      });
      try {
        writeErr(`Indexing ${repoPath} into ${dbPath}...`);
        // indexRepository runs the (checkpointed) symbol pass itself.
        const history = await indexRepository(db, repoPath, config, {
          signal: coordinator.signal,
          reindex: Boolean(opts.reindex),
          onHeartbeat,
        });
        const symbols = history.symbolIndex;
        const lineage = coordinator.isInterrupted()
          ? { symbolsCreated: 0, versionsCreated: 0, edgesCreated: 0 }
          : await buildLineageAsync(db, config, {
              signal: coordinator.signal,
              onHeartbeat,
            });
        const analysis = coordinator.isInterrupted()
          ? {
              classification: { versionsClassified: 0 },
              cochange: { symbolPairs: 0 },
              szz: { linksCreated: 0, remainingCommits: 0, stoppedBy: null },
            }
          : await analyzeRepository(db, repoPath, config, {
              signal: coordinator.signal,
              onHeartbeat,
            });

        // End-of-run issue summary (spec: printed at the end of every run).
        const newIssues =
          /** @type {Array<{ stage: string, kind: string, count: number }>} */ (
            db
              .prepare(
                `SELECT stage, kind, COUNT(*) AS count FROM index_issues
                 WHERE id > ? GROUP BY stage, kind ORDER BY count DESC, stage, kind`,
              )
              .all(issuesBefore)
          );
        const newIssueCount = newIssues.reduce((n, i) => n + i.count, 0);
        if (newIssueCount > 0) {
          logger.warn(
            { event: "issues", count: newIssueCount, byKind: newIssues },
            `${newIssueCount} issue(s) recorded`,
          );
        }

        // Remember the repository so `strata serve` can offer it. A registry
        // that cannot be written costs only the listing, never the index.
        try {
          registerRepo({ repoPath, dbPath });
        } catch (err) {
          writeErr(
            `Warning: could not record ${repoPath} in ${registryPath()}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        const payload = {
          repoPath,
          dbPath,
          interrupted: coordinator.isInterrupted(),
          history,
          symbols,
          lineage,
          analysis,
          issues: { recordedThisRun: newIssueCount, byKind: newIssues },
        };
        emitResult(
          opts.json,
          payload,
          [
            coordinator.isInterrupted()
              ? `Interrupted; progress is checkpointed. Run \`strata index\` again to resume.`
              : `Indexed ${repoPath}`,
            `  Commits  : ${history.commitCount} new`,
            `  Blobs    : ${symbols.parsed} parsed, ${symbols.skipped} skipped, ${symbols.failed} failed`,
            ...(symbols.memory
              ? [
                  `  Workers  : ${symbols.memory.workersReached} of ${symbols.memory.maxWorkers} (memory budget ${symbols.memory.budgetMb} MB, peak RSS ${Math.round(symbols.memory.peakRssMb)} MB${symbols.memory.overBudgetSamples > 0 ? ", went over" : ""})`,
                ]
              : []),
            `  Lineage  : ${lineage.symbolsCreated} symbols, ${lineage.versionsCreated} versions, ${lineage.edgesCreated} edges`,
            `  Analysis : ${analysis.classification.versionsClassified} classified, ${analysis.cochange.symbolPairs} symbol co-change pairs, ${analysis.szz.linksCreated} SZZ links`,
            newIssueCount === 0
              ? `  Issues   : none recorded this run`
              : `  Issues   : ${newIssueCount} recorded this run (${newIssues
                  .slice(0, 6)
                  .map((i) => `${i.kind} ${i.count}`)
                  .join(
                    ", ",
                  )}${newIssues.length > 6 ? ", ..." : ""}); see \`strata status\``,
            ...(analysis.szz.remainingCommits > 0
              ? [
                  `  SZZ      : ${analysis.szz.remainingCommits} commits not yet analysed (per-run limit ${analysis.szz.stoppedBy === "timeBudget" ? "analysis.szzTimeBudgetMs" : "analysis.szzMaxFixCommits"}); run \`strata index\` again to continue. Suspects cover the analysed part only.`,
                ]
              : []),
          ].join("\n"),
        );
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        coordinator.dispose();
        db.close();
      }
    });

  // strata status <repo>
  program
    .command("status <repo>")
    .description("Show index health and recorded issues")
    .option("--db <path>", "SQLite index database path")
    .option("--json", "Emit JSON output")
    .action((repo, opts) => {
      const dbPath = resolveDbPath(repo, opts.db);
      if (!existsSync(dbPath)) {
        fail(opts.json, EXIT_CODES.NOT_FOUND, `Index not found at ${dbPath}`);
        return;
      }
      const db = openReadOnlyDatabase(dbPath);
      try {
        const status = getIndexStatus(db);
        const fileChangeCount = /** @type {{ count: number }} */ (
          db.prepare("SELECT COUNT(*) AS count FROM file_changes").get()
        ).count;
        const issues = db
          .prepare(
            `
            SELECT stage, kind, COUNT(*) AS count
            FROM index_issues
            GROUP BY stage, kind
            ORDER BY count DESC, stage ASC, kind ASC
            LIMIT 25
          `,
          )
          .all();
        const staleness = repoStaleness(repo, status.headOid);
        const behind = Object.entries(status.stagesBehind).filter(
          ([, n]) => n > 0,
        );
        const payload = {
          dbPath,
          ...status,
          fileChangeCount,
          issues,
          repoHeadOid: staleness.repoHeadOid,
          commitsBehindRepo: staleness.commitsBehind,
        };
        emitResult(
          opts.json,
          payload,
          [
            `Strata index status (${dbPath})`,
            `  Indexed HEAD : ${status.headOid ?? "(none)"}`,
            `  Repo HEAD    : ${staleness.repoHeadOid ?? "(unreadable)"} (${staleness.describe})`,
            `  Commits      : ${status.commitCount}`,
            `  File changes : ${fileChangeCount}`,
            `  Stages       : ${behind.length === 0 ? "all caught up" : behind.map(([stage, n]) => `${stage} ${n} commit(s) behind`).join(", ")}`,
            `  Issues       : ${status.issueCount}`,
            ...issues.map(
              (i) =>
                `    ${/** @type {any} */ (i).count.toString().padStart(6)}  ${/** @type {any} */ (i).stage}/${/** @type {any} */ (i).kind}`,
            ),
          ].join("\n"),
        );
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        db.close();
      }
    });

  // strata history <repo> <path>:<line>
  program
    .command("history <repo> <target>")
    .description("Show symbol lineage history at <path>:<line>")
    .option("--db <path>", "SQLite index database path")
    .option("--limit <n>", "Maximum versions to display", "50")
    .option(
      "--oldest-first",
      "List from the symbol's first version instead of its newest",
    )
    .option("--cursor <cursor>", "Continue from a previous page's nextCursor")
    .option("--json", "Emit JSON output")
    .action((repo, target, opts) => {
      let loc;
      try {
        loc = parsePathLine(target, repo);
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }
      const limit = Number.parseInt(opts.limit, 10);
      if (!Number.isInteger(limit) || limit <= 0) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          `Invalid --limit: ${opts.limit}`,
        );
        return;
      }

      const dbPath = resolveDbPath(repo, opts.db);
      if (!existsSync(dbPath)) {
        fail(opts.json, EXIT_CODES.NOT_FOUND, `Index not found at ${dbPath}`);
        return;
      }
      const db = openReadOnlyDatabase(dbPath);
      try {
        const resolved = resolveSymbolAtLocation(db, loc);
        if (!resolved.symbol) {
          fail(
            opts.json,
            EXIT_CODES.NOT_FOUND,
            `No symbol found at ${loc.path}:${loc.line}`,
          );
          return;
        }
        let history;
        try {
          history = getSymbolHistoryPage(db, resolved.symbol.symbolId, {
            limit,
            order: opts.oldestFirst ? "asc" : "desc",
            cursor: opts.cursor ?? null,
          });
        } catch (err) {
          fail(
            opts.json,
            EXIT_CODES.INVALID_ARGS,
            err instanceof Error ? err.message : String(err),
          );
          return;
        }
        const refactors = getRefactorAttribution(db, resolved.symbol.symbolId, {
          limit: 10,
        });
        const payload = {
          symbol: resolved.symbol,
          history,
          refactors,
        };
        const versions =
          /** @type {Array<{ change_class: string|null, commit_oid: string, path: string, start_line: number, end_line: number, qualified_name: string }>} */ (
            /** @type {unknown} */ (history?.versions ?? [])
          );
        const lines = versions.map(
          (v) =>
            `  [${v.change_class ?? "unknown"}] ${v.commit_oid.slice(0, 8)} ${v.path}:${v.start_line}-${v.end_line} (${v.qualified_name})`,
        );
        emitResult(
          opts.json,
          payload,
          [
            `History for ${resolved.symbol.qualifiedName} (#${resolved.symbol.symbolId}, ${resolved.symbol.kind}), ${lines.length} of ${history?.totalVersions ?? lines.length} versions, ${opts.oldestFirst ? "oldest" : "newest"} first:`,
            ...lines,
            ...(history?.nextCursor
              ? [`  More: --cursor ${history.nextCursor}`]
              : []),
          ].join("\n"),
        );
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        db.close();
      }
    });

  // strata cochange <repo> <path>:<line>
  program
    .command("cochange <repo> <target>")
    .description("Show co-change partners for symbol at <path>:<line>")
    .option("--db <path>", "SQLite index database path")
    .option("--limit <n>", "Maximum partners to display", "25")
    .option("--json", "Emit JSON output")
    .action((repo, target, opts) => {
      let loc;
      try {
        loc = parsePathLine(target, repo);
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }
      const limit = Number.parseInt(opts.limit, 10);
      if (!Number.isInteger(limit) || limit <= 0) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          `Invalid --limit: ${opts.limit}`,
        );
        return;
      }

      const dbPath = resolveDbPath(repo, opts.db);
      if (!existsSync(dbPath)) {
        fail(opts.json, EXIT_CODES.NOT_FOUND, `Index not found at ${dbPath}`);
        return;
      }
      const db = openReadOnlyDatabase(dbPath);
      try {
        const resolved = resolveSymbolAtLocation(db, loc);
        if (!resolved.symbol) {
          fail(
            opts.json,
            EXIT_CODES.NOT_FOUND,
            `No symbol found at ${loc.path}:${loc.line}`,
          );
          return;
        }
        const partners = getCochangeForSymbol(db, resolved.symbol.symbolId, {
          limit,
        });
        const payload = { symbol: resolved.symbol, partners };
        const lines = partners.map(
          (p) =>
            `  ${p.qualifiedName ?? `#${p.symbolId}`} (${p.path ?? "?"}) support=${p.support} conf=${p.confidence.toFixed(2)} weight=${p.weight.toFixed(2)}`,
        );
        emitResult(
          opts.json,
          payload,
          [
            `Co-change partners for ${resolved.symbol.qualifiedName}:`,
            ...(lines.length > 0 ? lines : ["  (none)"]),
          ].join("\n"),
        );
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        db.close();
      }
    });

  // strata suspects <repo> <path>:<line>
  program
    .command("suspects <repo> <target>")
    .description(
      "Show ranked regression suspects (with evidence) for symbol at <path>:<line>",
    )
    .option("--db <path>", "SQLite index database path")
    .option(
      "--since <rev>",
      "Only suspects at or after this revision (commit, tag, branch, HEAD~n)",
    )
    .option("--limit <n>", "Maximum suspects to display", "20")
    .option("--json", "Emit JSON output")
    .action(async (repo, target, opts) => {
      let loc;
      try {
        loc = parsePathLine(target, repo);
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }
      const limit = Number.parseInt(opts.limit, 10);
      if (!Number.isInteger(limit) || limit <= 0) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          `Invalid --limit: ${opts.limit}`,
        );
        return;
      }

      const dbPath = resolveDbPath(repo, opts.db);
      if (!existsSync(dbPath)) {
        fail(opts.json, EXIT_CODES.NOT_FOUND, `Index not found at ${dbPath}`);
        return;
      }
      /** @type {string|undefined} */
      let sinceOid;
      if (opts.since !== undefined) {
        const oid = await resolveCommit(resolve(repo), opts.since);
        if (!oid) {
          fail(
            opts.json,
            EXIT_CODES.INVALID_ARGS,
            `--since ${opts.since} does not name a commit in ${resolve(repo)}`,
          );
          return;
        }
        sinceOid = oid;
      }
      const db = openReadOnlyDatabase(dbPath);
      try {
        const resolved = resolveSymbolAtLocation(db, loc);
        if (!resolved.symbol) {
          fail(
            opts.json,
            EXIT_CODES.NOT_FOUND,
            `No symbol found at ${loc.path}:${loc.line}`,
          );
          return;
        }
        let result;
        try {
          result = getSuspectsForSymbol(db, resolved.symbol.symbolId, {
            sinceOid,
            limit,
          });
        } catch (err) {
          if (
            /** @type {{ code?: string }} */ (err).code !== "SINCE_NOT_INDEXED"
          )
            throw err;
          fail(
            opts.json,
            EXIT_CODES.NOT_FOUND,
            `--since ${opts.since}: ${/** @type {Error} */ (err).message}`,
          );
          return;
        }
        const payload = { symbol: resolved.symbol, ...result };
        const lines = result.suspects.map(
          (s) =>
            `  #${s.rank} [suspect] ${s.commitOid.slice(0, 8)} score=${s.score.toFixed(3)} — ${s.evidence.map((e) => e.detail).join("; ")}`,
        );
        emitResult(
          opts.json,
          payload,
          [
            `Regression suspects for ${resolved.symbol.qualifiedName} (correlation is not causation):`,
            ...(lines.length > 0 ? lines : ["  (none)"]),
          ].join("\n"),
        );
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          err instanceof Error ? err.message : String(err),
        );
      } finally {
        db.close();
      }
    });

  // strata bisect <repo> --good <rev> --bad <rev> --cmd "<test command>"
  program
    .command("bisect <repo>")
    .description(
      "Run git bisect in a temporary worktree to identify the commit that introduced a failure",
    )
    .requiredOption("--good <rev>", "Known good revision")
    .requiredOption("--bad <rev>", "Known bad revision")
    .requiredOption("--cmd <command>", "Command exiting non-zero on failure")
    .option("--timeout <ms>", "Per-step timeout in ms", "30000")
    .option("--json", "Emit JSON output")
    .action(async (repo, opts) => {
      const stepTimeoutMs = Number.parseInt(opts.timeout, 10);
      if (!Number.isInteger(stepTimeoutMs) || stepTimeoutMs <= 0) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          `Invalid --timeout: ${opts.timeout}`,
        );
        return;
      }
      try {
        writeErr(
          `Running git bisect in temporary worktree for ${resolve(repo)}...`,
        );
        const result = await runBisect({
          repoPath: resolve(repo),
          goodRev: opts.good,
          badRev: opts.bad,
          cmd: opts.cmd,
          stepTimeoutMs,
        });
        emitResult(
          opts.json,
          result,
          `${result.summary} (steps: ${result.steps})`,
        );
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          err instanceof Error ? err.message : String(err),
        );
      }
    });

  // strata serve [repo]
  program
    .command("serve [repo]")
    .description(
      "Start the web UI and HTTP API for every indexed repository (opens on <repo> when given)",
    )
    .option("--db <path>", "SQLite index database path for <repo>")
    .option("--port <n>", "HTTP port", "3141")
    .option("--host <host>", "HTTP host", "127.0.0.1")
    .option(
      "--allow-host <name>",
      "Also accept requests addressed to this host name (repeatable)",
      (/** @type {string} */ value, /** @type {string[]} */ previous) => [
        ...previous,
        value,
      ],
      /** @type {string[]} */ ([]),
    )
    .option("--json", "Emit JSON startup info")
    .action(async (repo, opts) => {
      const port = Number.parseInt(opts.port, 10);
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          `Invalid --port: ${opts.port}`,
        );
        return;
      }
      if (opts.db && !repo) {
        fail(
          opts.json,
          EXIT_CODES.INVALID_ARGS,
          "--db needs a <repo> to go with it",
        );
        return;
      }

      // Every registered repository whose index still exists, plus <repo>.
      /** @type {Array<{ id: string, name: string, path: string, dbPath: string, indexedAt: string|null }>} */
      const repos = listRegisteredRepos()
        .filter((r) => existsSync(r.dbPath))
        .map((r) => ({ ...r }));
      /** @type {string|null} */
      let defaultRepoId = null;
      if (repo) {
        const dbPath = resolveDbPath(repo, opts.db);
        if (!existsSync(dbPath)) {
          fail(
            opts.json,
            EXIT_CODES.NOT_FOUND,
            `Index not found at ${dbPath}. Run \`strata index ${repo}\` first.`,
          );
          return;
        }
        const repoPath = resolve(repo);
        defaultRepoId = repoIdForPath(repoPath);
        const entry = {
          id: defaultRepoId,
          name: basename(repoPath) || repoPath,
          path: repoPath,
          dbPath,
          indexedAt:
            repos.find((r) => r.id === defaultRepoId)?.indexedAt ?? null,
        };
        const at = repos.findIndex((r) => r.id === defaultRepoId);
        if (at >= 0) repos[at] = entry;
        else repos.push(entry);
      }
      if (repos.length === 0) {
        fail(
          opts.json,
          EXIT_CODES.NOT_FOUND,
          "No indexed repositories yet. Run `strata index <repo>` first.",
        );
        return;
      }
      repos.sort(
        (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
      );

      // An index that cannot be read would answer 500 on every request; say so
      // now, and never open the UI on one.
      /** @type {Map<string, string>} */
      const unreadable = new Map();
      for (const r of repos) {
        const reason = checkIndexReadable(r.dbPath);
        if (reason) unreadable.set(r.id, reason);
      }
      const fixHint = (/** @type {{ path: string, dbPath: string }} */ r) =>
        `delete ${r.dbPath} and run \`strata index ${r.path}\` to rebuild it`;
      if (defaultRepoId && unreadable.has(defaultRepoId)) {
        const r = /** @type {(typeof repos)[number]} */ (
          repos.find((x) => x.id === defaultRepoId)
        );
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          `Cannot read the index for ${r.name} at ${r.dbPath}: ${unreadable.get(r.id)}. To fix it, ${fixHint(r)}.`,
        );
        return;
      }
      const readable = repos.filter((r) => !unreadable.has(r.id));
      if (readable.length === 0) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          `None of the ${repos.length} indexed repositories can be read (${repos
            .map((r) => `${r.name}: ${unreadable.get(r.id)}`)
            .join("; ")}).`,
        );
        return;
      }
      for (const r of repos) {
        const reason = unreadable.get(r.id);
        if (reason) {
          writeErr(
            `Warning: cannot read the index for ${r.name} (${reason}); it is listed as unavailable. To fix it, ${fixHint(r)}.`,
          );
        }
      }
      const openOn = defaultRepoId ?? readable[0].id;

      try {
        const webDistDir = resolve(
          dirname(fileURLToPath(import.meta.url)),
          "../../web/dist",
        );
        const staticDir = existsSync(webDistDir) ? webDistDir : undefined;
        if (!staticDir) {
          writeErr(
            "Warning: the web UI is not built (packages/web/dist is missing); serving the API only. Run `pnpm build` to build it.",
          );
        }
        const exposure = exposureWarning(opts.host);
        if (exposure) writeErr(exposure);
        const handle = await startServer({
          repos,
          defaultRepoId: openOn,
          port,
          host: opts.host,
          allowedHosts: opts.allowHost,
          staticDir,
        });
        const url = `http://${opts.host}:${handle.port}`;
        const opening = repos.find((r) => r.id === openOn) ?? readable[0];
        emitResult(
          opts.json,
          {
            url,
            port: handle.port,
            defaultRepoId: opening.id,
            repos: repos.map((r) => ({
              id: r.id,
              name: r.name,
              path: r.path,
              dbPath: r.dbPath,
              available: !unreadable.has(r.id),
              error: unreadable.get(r.id) ?? null,
            })),
          },
          [
            `Strata is running at ${url}`,
            `  Opens on : ${opening.name} (${opening.path})`,
            `  Repos    : ${repos.length} (switch in the UI; \`strata repos\` lists them)`,
            `  Stop     : Ctrl-C`,
          ].join("\n"),
        );
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          err instanceof Error ? err.message : String(err),
        );
      }
    });

  // strata repos
  const reposCommand = program
    .command("repos")
    .description("List the repositories `strata index` has recorded")
    .option("--json", "Emit JSON output")
    .action((opts) => {
      const repos = listRegisteredRepos().map((r) => ({
        ...r,
        indexExists: existsSync(r.dbPath),
      }));
      emitResult(
        opts.json,
        { registry: registryPath(), repos },
        repos.length === 0
          ? "No indexed repositories yet. Run `strata index <repo>`."
          : [
              `Indexed repositories (${registryPath()}):`,
              ...repos.map(
                (r) =>
                  `  ${r.name.padEnd(24)} ${r.path}  indexed ${r.indexedAt.slice(0, 16).replace("T", " ")}${r.indexExists ? "" : "  [index missing]"}`,
              ),
            ].join("\n"),
      );
    });
  reposCommand
    .command("remove <repo>")
    .description(
      "Forget a repository (path or ID); its index file is not deleted",
    )
    .option("--json", "Emit JSON output")
    .action((repo, opts) => {
      const removed = unregisterRepo(repo);
      if (!removed) {
        fail(opts.json, EXIT_CODES.NOT_FOUND, `Not in the registry: ${repo}`);
        return;
      }
      emitResult(
        opts.json,
        { removed },
        `Removed ${removed.name} (${removed.path}); its index is still at ${removed.dbPath}`,
      );
    });

  // strata eval
  program
    .command("eval")
    .description("Run the Strata M3/M4 evaluation suite")
    .option("--write-result", "Write baseline evaluation JSON files")
    .option("--json", "Emit JSON output")
    .action(async (opts) => {
      try {
        const evalModulePath = resolve(
          dirname(fileURLToPath(import.meta.url)),
          "../../../eval/run.js",
        );
        const { runEvaluation, runAnalysisEvaluation } = await import(
          evalModulePath
        );
        const lineage = await runEvaluation({
          writeResult: Boolean(opts.writeResult),
          printTable: !opts.json,
        });
        const analysis = await runAnalysisEvaluation({
          writeResult: Boolean(opts.writeResult),
          printTable: !opts.json,
        });
        if (opts.json) {
          writeOut(JSON.stringify({ lineage, analysis }, null, 2));
        }
      } catch (err) {
        fail(
          opts.json,
          EXIT_CODES.ERROR,
          err instanceof Error ? err.message : String(err),
        );
      }
    });

  return program;
}
