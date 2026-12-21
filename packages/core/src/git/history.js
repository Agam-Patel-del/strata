// @ts-check

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { resetHistoryIndex } from "../db/reset.js";
import { indexSymbols } from "../parse/index.js";

/**
 * Oldest Git that supports `--diff-merges=first-parent`, which first-parent extraction
 * needs so merge commits show their changes against the first parent.
 */
export const MIN_GIT_VERSION = /** @type {const} */ ([2, 31, 0]);

/** @typedef {object} CommitRecord
 * @property {string} oid
 * @property {string[]} parents
 * @property {string} authorName
 * @property {string} authorEmail
 * @property {number} authoredAt
 * @property {number} committedAt
 * @property {string} subject
 * @property {string} body
 * @property {FileChangeRecord[]} fileChanges
 */

/** @typedef {object} FileChangeRecord
 * @property {string} path
 * @property {string|null} oldPath
 * @property {string} status
 * @property {number|null} similarity
 * @property {string|null} oldBlob
 * @property {string|null} newBlob
 */

/** @typedef {object} IndexStatus
 * @property {string|null} headOid
 * @property {string|null} lastIndexedOid
 * @property {number} commitCount
 * @property {number} issueCount
 */

/**
 * @param {string} repoPath
 * @param {string[]} args
 * @returns {Promise<{ stdout: string, stderr: string, exitCode: number }>}
 */
function runGit(repoPath, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd: repoPath,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (exitCode) =>
      resolve({ stdout, stderr, exitCode: exitCode ?? 1 }),
    );
  });
}

/**
 * Resolve a revision (`HEAD~3`, a tag, a branch, an abbreviated or full OID) to the
 * full OID of the commit it names, or null when the repository has no such commit.
 * `--end-of-options` keeps a revision starting with `-` from being read as an option.
 * @param {string} repoPath
 * @param {string} rev
 * @returns {Promise<string|null>}
 */
export async function resolveCommit(repoPath, rev) {
  const result = await runGit(repoPath, [
    "rev-parse",
    "--verify",
    "--quiet",
    "--end-of-options",
    `${rev}^{commit}`,
  ]);
  const oid = result.stdout.trim();
  return result.exitCode === 0 && /^[0-9a-f]{40,64}$/.test(oid) ? oid : null;
}

/**
 * Parse `git --version` output such as `git version 2.39.3 (Apple Git-145)`.
 * @param {string} output
 * @returns {[number, number, number]|null}
 */
export function parseGitVersion(output) {
  const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(output);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

/**
 * Fail early with a clear message when the installed Git is older than {@link MIN_GIT_VERSION}.
 * @param {string} repoPath
 */
async function assertSupportedGit(repoPath) {
  const result = await runGit(repoPath, ["--version"]);
  const version = parseGitVersion(result.stdout);
  if (!version) {
    throw new Error(
      `Cannot determine Git version from "${result.stdout.trim()}"`,
    );
  }
  for (let index = 0; index < 3; index += 1) {
    if (version[index] > MIN_GIT_VERSION[index]) return;
    if (version[index] < MIN_GIT_VERSION[index]) {
      throw new Error(
        `Git ${version.join(".")} is too old; Strata needs Git >= ${MIN_GIT_VERSION.join(".")}`,
      );
    }
  }
}

/** @param {string} value */
function parseTimestamp(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** @param {string} raw */
function parseRawHeader(raw) {
  const parts = raw
    .replace(/[\r\n]+/, "")
    .replace(/^:/, "")
    .trim()
    .split(/\s+/);
  if (parts.length < 5)
    return {
      oldMode: "",
      newMode: "",
      status: "T",
      oldBlob: null,
      newBlob: null,
      similarity: null,
    };
  const statusAndSimilarity = parts[4] ?? "T";
  const status = statusAndSimilarity[0] ?? "T";
  const similarityMatch = statusAndSimilarity.match(/\d+$/);
  return {
    oldMode: parts[0] ?? "",
    newMode: parts[1] ?? "",
    status,
    oldBlob: /^0+$/.test(parts[2] ?? "") ? null : parts[2],
    newBlob: /^0+$/.test(parts[3] ?? "") ? null : parts[3],
    similarity: similarityMatch ? Number(similarityMatch[0]) : null,
  };
}

/**
 * @param {string} oldMode
 * @param {string} newMode
 * @returns {boolean}
 */
function isUnsupportedGitMode(oldMode, newMode) {
  return (
    oldMode === "160000" ||
    newMode === "160000" ||
    oldMode === "120000" ||
    newMode === "120000"
  );
}

/**
 * @param {import("better-sqlite3").Database} db
 */
function prepareCommitStatements(db) {
  return {
    insertCommit: db.prepare(`
      INSERT INTO commits (
        oid, seq, author_name, author_email, authored_at, committed_at,
        message, is_merge, file_count, skipped_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(oid) DO UPDATE SET
        seq = excluded.seq, author_name = excluded.author_name,
        author_email = excluded.author_email, authored_at = excluded.authored_at,
        committed_at = excluded.committed_at, message = excluded.message,
        is_merge = excluded.is_merge, file_count = excluded.file_count,
        skipped_reason = excluded.skipped_reason
    `),
    insertIssue: db.prepare(`
      INSERT INTO index_issues (commit_oid, stage, kind, detail)
      SELECT ?, 'git-history', 'too_many_files', ?
      -- A commit can be written again (full-history resume re-emits commits);
      -- record its issue once.
      WHERE NOT EXISTS (
        SELECT 1 FROM index_issues INDEXED BY idx_issues_commit
        WHERE commit_oid = ? AND stage = 'git-history' AND kind = 'too_many_files'
      )
    `),
    insertParent: db.prepare(
      `INSERT OR IGNORE INTO commit_parents (commit_oid, parent_oid, ord) VALUES (?, ?, ?)`,
    ),
    insertChange: db.prepare(`
      INSERT INTO file_changes (commit_oid, path, old_path, status, similarity, old_blob, new_blob)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(commit_oid, path) DO UPDATE SET
        old_path = excluded.old_path, status = excluded.status,
        similarity = excluded.similarity, old_blob = excluded.old_blob,
        new_blob = excluded.new_blob
    `),
  };
}

/**
 * @param {ReturnType<typeof prepareCommitStatements>} stmts
 * @param {CommitRecord} commit
 * @param {number} seq
 * @param {number} maxFiles
 */
function writeCommit(stmts, commit, seq, maxFiles) {
  const skippedReason =
    commit.fileChanges.length > maxFiles ? "too_many_files" : null;
  stmts.insertCommit.run(
    commit.oid,
    seq,
    commit.authorName,
    commit.authorEmail,
    commit.authoredAt,
    commit.committedAt,
    `${commit.subject}${commit.body ? `\n\n${commit.body}` : ""}`,
    commit.parents.length > 1 ? 1 : 0,
    commit.fileChanges.length,
    skippedReason,
  );

  if (skippedReason) {
    stmts.insertIssue.run(
      commit.oid,
      `Skipped symbol indexing: ${commit.fileChanges.length} files exceeds configured limit ${maxFiles}`,
      commit.oid,
    );
  }

  commit.parents.forEach((parent, index) =>
    stmts.insertParent.run(commit.oid, parent, index),
  );

  for (const change of commit.fileChanges) {
    stmts.insertChange.run(
      commit.oid,
      change.path,
      change.oldPath,
      change.status,
      change.similarity,
      change.oldBlob,
      change.newBlob,
    );
  }
}

/**
 * Parse a streamed `git log --raw -z` byte stream and persist commits in batches.
 * Exported for tests. Chunks are decoded with a streaming UTF-8 decoder so multi-byte
 * characters split across chunk boundaries are reassembled instead of corrupted.
 * @param {import("better-sqlite3").Database} db
 * @param {AsyncIterable<Buffer|string>} stdout
 * @param {number} firstSeq
 * @param {number} batchCommits
 * @param {number} maxFiles
 * @param {(commit: CommitRecord) => void} onCheckpoint
 * @param {{ isAborted?: () => boolean }} [options]
 * @returns {Promise<{ tail: CommitRecord|null, persistTail: () => void }>}
 *   Completed commits (those followed by another commit header) are persisted in
 *   batches as they arrive. The trailing commit is only known to be complete if the
 *   stream ended cleanly, so it is returned and persisted by `persistTail()`, which
 *   the caller invokes only after git exited with status 0. On abort, consumption
 *   stops and the in-progress commit is dropped.
 */
export async function parseGitLogStream(
  db,
  stdout,
  firstSeq,
  batchCommits,
  maxFiles,
  onCheckpoint,
  options = {},
) {
  let pending = "";
  let seq = firstSeq;
  const stmts = prepareCommitStatements(db);
  /** @type {CommitRecord|null} */
  let commit = null;
  let metadataIndex = 0;
  /** @type {{ oldMode: string, newMode: string, status: string, oldBlob: string|null, newBlob: string|null, similarity: number|null }|null} */
  let pendingHeader = null;
  /** @type {string|null} */
  let renameOldPath = null;
  /** @type {CommitRecord[]} */
  let batch = [];

  const persistBatch = () => {
    if (batch.length === 0) return;
    const records = batch;
    const transaction = db.transaction(() => {
      for (const item of records) {
        writeCommit(stmts, item, seq++, maxFiles);
        onCheckpoint(item);
      }
    });
    transaction();
    batch = [];
  };

  const finishCommit = () => {
    if (commit !== null) batch.push(commit);
    commit = null;
    metadataIndex = 0;
    pendingHeader = null;
    renameOldPath = null;
    if (batch.length >= batchCommits) persistBatch();
  };

  /** @param {string} token */
  const consumeToken = (token) => {
    if (token.startsWith("\u001e")) {
      if (commit !== null) finishCommit();
      commit = {
        oid: token.slice(1),
        parents: [],
        authorName: "",
        authorEmail: "",
        authoredAt: 0,
        committedAt: 0,
        subject: "",
        body: "",
        fileChanges: [],
      };
      metadataIndex = 1;
      return;
    }
    if (commit === null) return;

    if (metadataIndex === 1)
      commit.parents = token ? token.trim().split(/\s+/).filter(Boolean) : [];
    else if (metadataIndex === 2) commit.authorName = token;
    else if (metadataIndex === 3) commit.authorEmail = token;
    else if (metadataIndex === 4) commit.authoredAt = parseTimestamp(token);
    else if (metadataIndex === 5) commit.committedAt = parseTimestamp(token);
    else if (metadataIndex === 6) commit.subject = token;
    else if (metadataIndex === 7) commit.body = token;
    else if (pendingHeader !== null) {
      if (pendingHeader.status === "R" || pendingHeader.status === "C") {
        if (renameOldPath === null) renameOldPath = token;
        else {
          if (
            !isUnsupportedGitMode(pendingHeader.oldMode, pendingHeader.newMode)
          ) {
            commit.fileChanges.push({
              path: token,
              oldPath: renameOldPath,
              status: pendingHeader.status,
              similarity: pendingHeader.similarity,
              oldBlob: pendingHeader.oldBlob,
              newBlob: pendingHeader.newBlob,
            });
          }
          pendingHeader = null;
          renameOldPath = null;
        }
      } else {
        if (
          !isUnsupportedGitMode(pendingHeader.oldMode, pendingHeader.newMode)
        ) {
          commit.fileChanges.push({
            path: token,
            oldPath: null,
            status: pendingHeader.status,
            similarity: pendingHeader.similarity,
            oldBlob: pendingHeader.oldBlob,
            newBlob: pendingHeader.newBlob,
          });
        }
        pendingHeader = null;
      }
      return;
    } else if (/^[\r\n]*:/u.test(token)) {
      pendingHeader = parseRawHeader(token);
      renameOldPath = null;
    }

    if (metadataIndex < 8) metadataIndex += 1;
  };

  const isAborted = options.isAborted ?? (() => false);
  const decoder = new StringDecoder("utf8");
  for await (const chunk of stdout) {
    if (isAborted()) break;
    pending += Buffer.isBuffer(chunk) ? decoder.write(chunk) : String(chunk);
    let nulIndex;
    while ((nulIndex = pending.indexOf("\0")) !== -1) {
      const token = pending.slice(0, nulIndex);
      pending = pending.slice(nulIndex + 1);
      consumeToken(token);
    }
  }
  if (isAborted()) {
    persistBatch();
    return { tail: null, persistTail: () => {} };
  }
  // Flush a trailing incomplete sequence (only present on truncated output).
  pending += decoder.end();
  if (pending.length > 0) consumeToken(pending);
  persistBatch();
  const tail = /** @type {CommitRecord|null} */ (commit);
  return {
    tail,
    persistTail: () => {
      if (tail === null) return;
      batch.push(tail);
      persistBatch();
    },
  };
}

/**
 * The history-extraction settings an index was built with. Changing any of them
 * changes which commits and file changes are stored, so it requires `--reindex`.
 * @param {import("../config/index.js").StrataConfig} config
 */
export function historyConfigFingerprint(config) {
  return {
    mode: config.history.mode,
    since: config.history.since,
    renameThreshold: config.history.renameThreshold,
  };
}

/**
 * Mark commits over `limits.maxFilesPerCommitForSymbols` as skipped, and only
 * those. Whether a commit is skipped follows from its stored file count, so a
 * changed cap is applied in place instead of requiring `--reindex`: the symbol
 * pass then rescans (the cap is part of its checkpoint key; parsed blobs are
 * cached) and lineage rebuilds (part of its config hash). One transaction of
 * set-based updates over `commits`; a no-op when the cap is unchanged.
 * @param {import("better-sqlite3").Database} db
 * @param {import("../config/index.js").StrataConfig} config
 */
function applySymbolFileCap(db, config) {
  const cap = config.limits.maxFilesPerCommitForSymbols;
  const stored = /** @type {{ value: string }|undefined} */ (
    db.prepare("SELECT value FROM meta WHERE key = 'symbols_file_cap'").get()
  );
  if (stored && Number(stored.value) === cap) return;
  db.transaction(() => {
    db.prepare(
      `UPDATE commits SET skipped_reason = NULL
       WHERE skipped_reason = 'too_many_files' AND file_count <= ?`,
    ).run(cap);
    db.prepare(
      `UPDATE commits SET skipped_reason = 'too_many_files'
       WHERE skipped_reason IS NULL AND file_count > ?`,
    ).run(cap);
    db.prepare(
      "DELETE FROM index_issues WHERE stage = 'git-history' AND kind = 'too_many_files'",
    ).run();
    db.prepare(
      `INSERT INTO index_issues (commit_oid, stage, kind, detail)
       SELECT oid, 'git-history', 'too_many_files',
              'Skipped symbol indexing: ' || file_count || ' files exceeds configured limit ' || ?
       FROM commits WHERE skipped_reason = 'too_many_files'`,
      // As text: a bound JS number is a REAL, which would read "300.0".
    ).run(String(cap));
    db.prepare(
      `INSERT INTO meta (key, value) VALUES ('symbols_file_cap', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(String(cap));
  })();
}

/**
 * Refuse to extend an index whose history was extracted with different settings.
 * Indexes created before this check (config_hash "stage-2-initial") adopt the
 * current settings.
 * @param {import("better-sqlite3").Database} db
 * @param {import("../config/index.js").StrataConfig} config
 */
function checkHistoryConfig(db, config) {
  const current = historyConfigFingerprint(config);
  const stored = /** @type {{ value: string }|undefined} */ (
    db.prepare("SELECT value FROM meta WHERE key = 'history_config'").get()
  );
  const commitCount = /** @type {{ n: number }} */ (
    db.prepare("SELECT COUNT(*) AS n FROM commits").get()
  ).n;
  if (!stored || commitCount === 0) return;
  /** @type {Record<string, unknown>} */
  const previous = JSON.parse(stored.value);
  const changed = Object.keys(current).filter(
    (key) =>
      JSON.stringify(previous[key] ?? null) !==
      JSON.stringify(/** @type {Record<string, unknown>} */ (current)[key]),
  );
  if (changed.length > 0) {
    throw new Error(
      `History settings changed since this index was built (${changed
        .map(
          (key) =>
            `${key}: ${JSON.stringify(previous[key] ?? null)} -> ${JSON.stringify(/** @type {Record<string, unknown>} */ (current)[key])}`,
        )
        .join(
          ", ",
        )}). Run \`strata index --reindex\` to rebuild with the new settings.`,
    );
  }
}

/**
 * @param {import("better-sqlite3").Database} db
 * @param {import("../config/index.js").StrataConfig} config
 */
function storeHistoryConfig(db, config) {
  const json = JSON.stringify(historyConfigFingerprint(config));
  const setMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  setMeta.run("history_config", json);
  setMeta.run("config_hash", createHash("sha256").update(json).digest("hex"));
}

/**
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoPath
 * @param {import("../config/index.js").StrataConfig} config
 * @param {{ signal?: AbortSignal, reindex?: boolean, skipSymbols?: boolean, heapLimitBytes?: number, onHeartbeat?: (info: { stage: string, processed: number, ratePerSec: number, rssMb: number }) => void }} [options]
 *   `reindex` drops the indexed history and all derived data first (the parse cache is kept).
 *   `skipSymbols` stops after history extraction (callers that run `indexSymbols` themselves).
 *   On `signal` abort, `git log` is killed, completed commits stay checkpointed, and
 *   `interrupted` is true.
 * @returns {Promise<{ headOid: string, commitCount: number, issueCount: number, reindexed: boolean, interrupted: boolean, symbolIndex: { parsed: number, skipped: number, failed: number, partial: number, interrupted?: boolean, memory?: ReturnType<ReturnType<typeof import("../parse/worker-budget.js").createWorkerBudget>["stats"]> } }>}
 */
export async function indexRepository(db, repoPath, config, options = {}) {
  await assertSupportedGit(repoPath);
  const headResult = await runGit(repoPath, [
    "rev-parse",
    "--verify",
    "HEAD^{commit}",
  ]);
  if (headResult.exitCode !== 0) {
    throw new Error(
      `Cannot resolve HEAD in ${repoPath}: ${headResult.stderr.trim()}`,
    );
  }
  const headOid = headResult.stdout.trim();
  const shallowResult = await runGit(repoPath, [
    "rev-parse",
    "--is-shallow-repository",
  ]);
  const isShallow =
    shallowResult.exitCode === 0 && shallowResult.stdout.trim() === "true";

  if (options.reindex) resetHistoryIndex(db);
  checkHistoryConfig(db, config);
  applySymbolFileCap(db, config);

  const lastRow = /** @type {{ value: string | null }|undefined} */ (
    db.prepare("SELECT value FROM meta WHERE key = 'last_indexed_oid'").get()
  );
  const lastIndexedOid = lastRow?.value ?? null;

  if (lastIndexedOid) {
    const ancestor = await runGit(repoPath, [
      "merge-base",
      "--is-ancestor",
      lastIndexedOid,
      headOid,
    ]);
    if (ancestor.exitCode !== 0) {
      throw new Error(
        `Indexed commit ${lastIndexedOid.slice(0, 12)} is no longer an ancestor of HEAD (history was rewritten by a rebase, reset or force-push). Run \`strata index --reindex\` to rebuild the index; parsed symbols are cached and will not be re-parsed.`,
      );
    }
  }

  const seqRow = /** @type {{ value: number }|undefined} */ (
    db.prepare("SELECT COALESCE(MAX(seq), 0) AS value FROM commits").get()
  );
  const firstSeq = (seqRow?.value ?? 0) + 1;

  const args = [
    "log",
    "--reverse",
    "--topo-order",
    "--no-color",
    "--no-abbrev",
    "-M" + String(config.history.renameThreshold),
  ];
  if (config.history.mode === "first-parent") {
    // Explicit: show merge commits' changes against their first parent. Implied by
    // --first-parent only since Git 2.31; without it merges would show no changes.
    args.push("--first-parent", "--diff-merges=first-parent");
  }
  args.push(
    "--format=%x1e%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%s%x00%b%x00",
    "--raw",
    "-z",
  );

  if (lastIndexedOid) args.push(`${lastIndexedOid}..${headOid}`);
  else if (config.history.since)
    args.push(`${config.history.since}..${headOid}`);

  const child = spawn("git", args, {
    cwd: repoPath,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let aborted = Boolean(options.signal?.aborted);
  const onAbort = () => {
    aborted = true;
    child.kill("SIGTERM");
  };
  if (aborted) child.kill("SIGTERM");
  else options.signal?.addEventListener("abort", onAbort, { once: true });
  let stderr = "";
  let timedOut = false;
  /** @type {ReturnType<typeof setTimeout>|null} */
  let inactivityTimer = null;
  const inactivityMs = config.limits.gitInactivityTimeoutMs;
  const touch = () => {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    inactivityTimer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
    }, inactivityMs);
  };
  touch();
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-20_000);
    touch();
  });
  child.stdout.on("data", touch);

  /** @type {Error|null} */
  let parseError = null;
  /** @type {number|null} */
  let closeCode = null;
  let parseDone = false;
  let closeDone = false;
  let resolveProcess = () => {};
  /** @type {(value: unknown) => void} */
  let rejectProcess = () => {};

  const processDone = new Promise((resolve, reject) => {
    resolveProcess = () => resolve(undefined);
    rejectProcess = reject;
  });

  const finishProcessCheck = () => {
    if (!parseDone || !closeDone) return;
    if (aborted) resolveProcess();
    else if (parseError) rejectProcess(parseError);
    else if (timedOut)
      rejectProcess(new Error(`Git log timed out after ${inactivityMs} ms`));
    else if (closeCode !== 0)
      rejectProcess(
        new Error(
          `Git log failed: ${stderr.trim() || `exit code ${closeCode}`}`,
        ),
      );
    else resolveProcess();
  };

  child.on("close", (exitCode) => {
    closeCode = exitCode ?? 1;
    closeDone = true;
    finishProcessCheck();
  });
  child.on("error", (error) => {
    parseError = error;
  });

  let committedCount = 0;
  const setMeta = db.prepare(
    `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  /** @type {(() => void)|null} */
  let persistTail = null;
  parseGitLogStream(
    db,
    child.stdout,
    firstSeq,
    config.pipeline.batchCommits,
    config.limits.maxFilesPerCommitForSymbols,
    (commit) => {
      committedCount += 1;
      setMeta.run("last_indexed_oid", commit.oid);
      setMeta.run("head_oid", headOid);
    },
    { isAborted: () => aborted },
  )
    .then((result) => {
      persistTail = result.persistTail;
      parseDone = true;
      finishProcessCheck();
    })
    .catch((error) => {
      parseError = error instanceof Error ? error : new Error(String(error));
      parseDone = true;
      finishProcessCheck();
    });

  try {
    await processDone;
  } finally {
    if (inactivityTimer) clearTimeout(inactivityTimer);
    options.signal?.removeEventListener("abort", onAbort);
  }

  setMeta.run("repo_path", repoPath);
  setMeta.run("is_shallow", isShallow ? "1" : "0");
  storeHistoryConfig(db, config);
  if (!aborted) {
    // git exited cleanly: the trailing commit is complete, and HEAD is reached.
    /** @type {() => void} */ (persistTail ?? (() => {}))();
    setMeta.run("head_oid", headOid);
    setMeta.run("last_indexed_oid", headOid);
  }

  const symbolIndex =
    aborted || options.skipSymbols
      ? { parsed: 0, skipped: 0, failed: 0, partial: 0, interrupted: aborted }
      : await indexSymbols(db, repoPath, config, options);
  const finalIssueCount = /** @type {{ count: number }} */ (
    db.prepare("SELECT COUNT(*) AS count FROM index_issues").get()
  ).count;
  return {
    headOid,
    commitCount: committedCount,
    issueCount: finalIssueCount,
    reindexed: Boolean(options.reindex),
    interrupted: aborted || Boolean(symbolIndex.interrupted),
    symbolIndex,
  };
}

/** @param {import("better-sqlite3").Database} db */
export function getIndexStatus(db) {
  /** @param {string} key */
  const value = (key) =>
    /** @type {{ value: string | null }|undefined} */ (
      db.prepare("SELECT value FROM meta WHERE key = ?").get(key)
    )?.value ?? null;
  const maxSeq =
    /** @type {{ seq: number|null }} */ (
      db.prepare("SELECT MAX(seq) AS seq FROM commits").get()
    ).seq ?? 0;
  /** @param {string} key */
  const seq = (key) => Number(value(key) ?? "0");
  return {
    headOid: value("head_oid"),
    lastIndexedOid: value("last_indexed_oid"),
    commitCount: /** @type {{ count: number }} */ (
      db.prepare("SELECT COUNT(*) AS count FROM commits").get()
    ).count,
    // How far each stage has got, as the number of indexed commits it has not
    // processed yet (0 = caught up with the indexed history).
    stagesBehind: {
      symbols: Math.max(0, maxSeq - seq("symbols_last_seq")),
      lineage: Math.max(0, maxSeq - seq("lineage_last_seq")),
      classification: Math.max(0, maxSeq - seq("analysis_classify_last_seq")),
      cochange: Math.max(0, maxSeq - seq("analysis_cochange_last_seq")),
      imports: Math.max(0, maxSeq - seq("imports_last_seq")),
      szz: Math.max(0, maxSeq - seq("analysis_szz_last_seq")),
      suspects: Math.max(0, maxSeq - seq("analysis_suspects_seq")),
    },
    issueCount: /** @type {{ count: number }} */ (
      db.prepare("SELECT COUNT(*) AS count FROM index_issues").get()
    ).count,
  };
}
