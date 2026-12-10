// @ts-check

import { spawn } from "node:child_process";
import { indexSymbols } from "../parse/index.js";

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
      VALUES (?, 'git-history', 'too_many_files', ?)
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
 * @param {import("better-sqlite3").Database} db
 * @param {NodeJS.ReadableStream} stdout
 * @param {number} firstSeq
 * @param {number} batchCommits
 * @param {number} maxFiles
 * @param {(commit: CommitRecord) => void} onCheckpoint
 */
async function parseGitLogStream(
  db,
  stdout,
  firstSeq,
  batchCommits,
  maxFiles,
  onCheckpoint,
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

  for await (const chunk of stdout) {
    pending += Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    let nulIndex;
    while ((nulIndex = pending.indexOf("\0")) !== -1) {
      const token = pending.slice(0, nulIndex);
      pending = pending.slice(nulIndex + 1);
      consumeToken(token);
    }
  }
  if (pending.length > 0) consumeToken(pending);
  if (commit !== null) finishCommit();
  persistBatch();
}

/**
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoPath
 * @param {import("../config/index.js").StrataConfig} config
 * @param {{ signal?: AbortSignal, heapLimitBytes?: number, onHeartbeat?: (info: { stage: string, processed: number, ratePerSec: number, rssMb: number }) => void }} [options]
 * @returns {Promise<{ headOid: string, commitCount: number, issueCount: number, symbolIndex: { parsed: number, skipped: number, failed: number, partial: number } }>}
 */
export async function indexRepository(db, repoPath, config, options = {}) {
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
        "Index history was rewritten; reindex is required before incremental indexing can continue.",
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
  if (config.history.mode === "first-parent") args.push("--first-parent");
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
    if (parseError) rejectProcess(parseError);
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
  )
    .then(() => {
      parseDone = true;
      finishProcessCheck();
    })
    .catch((error) => {
      parseError = error instanceof Error ? error : new Error(String(error));
      parseDone = true;
      finishProcessCheck();
    });

  await processDone;
  if (inactivityTimer) clearTimeout(inactivityTimer);

  setMeta.run("head_oid", headOid);
  setMeta.run("last_indexed_oid", headOid);
  setMeta.run("repo_path", repoPath);
  setMeta.run("config_hash", "stage-2-initial");
  setMeta.run("is_shallow", isShallow ? "1" : "0");

  const symbolIndex = options.signal?.aborted
    ? { parsed: 0, skipped: 0, failed: 0, partial: 0 }
    : await indexSymbols(db, repoPath, config, options);
  const finalIssueCount = /** @type {{ count: number }} */ (
    db.prepare("SELECT COUNT(*) AS count FROM index_issues").get()
  ).count;
  return {
    headOid,
    commitCount: committedCount,
    issueCount: finalIssueCount,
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
  return {
    headOid: value("head_oid"),
    lastIndexedOid: value("last_indexed_oid"),
    commitCount: /** @type {{ count: number }} */ (
      db.prepare("SELECT COUNT(*) AS count FROM commits").get()
    ).count,
    issueCount: /** @type {{ count: number }} */ (
      db.prepare("SELECT COUNT(*) AS count FROM index_issues").get()
    ).count,
  };
}
