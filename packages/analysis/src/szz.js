// @ts-check

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import { isMassFormatOrRenameCommit } from "./cochange.js";

/** Fix commits whose git diff/blame work runs at the same time. */
const SZZ_CONCURRENCY = Math.max(1, Math.min(8, cpus().length));
const MAX_GIT_OUTPUT_BYTES = 2 * 1024 * 1024;
const COMMIT_CHUNK_SIZE = 200;

/**
 * Compute deterministic config hash for SZZ settings.
 * @param {import("@strata/core/config").StrataConfig} config
 * @returns {string}
 */
function computeSzzConfigHash(config) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        bugFixKeywords: config.analysis.bugFixKeywords,
        szzMaxBlameLinesPerHunk: config.analysis.szzMaxBlameLinesPerHunk,
        // 2: blame follows first parents in first-parent mode; dropped lines recorded.
        // 3: filtered commits are skipped with --ignore-rev instead of re-blaming
        //    their parent at the same line number.
        // 4: diff hunks parsed by line count (header-like content), quoted paths
        //    decoded, and `*` counts as a comment only in block-comment form.
        // 5: a commit that changed a reference (identifier hashes) is not skipped
        //    as a refactor.
        blameVersion: 5,
        historyMode: config.history.mode,
        maxFilesPerCommitForBlame: config.limits.maxFilesPerCommitForBlame,
      }),
    )
    .digest("hex");
}

/**
 * Determine whether a commit message looks like a bug fix using configurable keywords and issue links.
 * @param {string|null} message
 * @param {string[]} keywords
 * @returns {boolean}
 */
export function isBugFixCommit(message, keywords) {
  if (!message) return false;
  const escaped = keywords
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (escaped.length > 0) {
    const keywordRegex = new RegExp(`\\b(?:${escaped.join("|")})\\b`, "i");
    if (keywordRegex.test(message)) return true;
  }
  return /(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?|bug)\s*#?\d+/i.test(message);
}

/**
 * Check if a diff line (without leading +/-) is whitespace-only or comment-only.
 * A leading `*` counts as a comment only as a block-comment continuation (`* text`,
 * `*`, or the end of a block comment), not as code such as `*ptr = 1` or a generator
 * method `*items() {`.
 * @param {string} content
 * @returns {boolean}
 */
export function isTrivialDiffLine(content) {
  const trimmed = content.trim();
  if (trimmed.length === 0) return true;
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*/") ||
    /^\*(\s|$)/.test(trimmed)
  );
}

const C_ESCAPES = /** @type {Record<string, number>} */ ({
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  "\\": 92,
});

/**
 * Decode a path as git prints it in diff headers: C-quoted (`"a/\303\274.js"`,
 * `"a/tab\there"`) when it has unusual bytes, otherwise as is. A path with a space
 * ends with a tab in `---`/`+++` lines, which is dropped.
 * @param {string} raw
 */
export function unquoteGitPath(raw) {
  if (!(raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"'))) {
    return raw.endsWith("\t") ? raw.slice(0, -1) : raw;
  }
  /** @type {number[]} */
  const bytes = [];
  const body = raw.slice(1, -1);
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch !== "\\") {
      bytes.push(...Buffer.from(ch, "utf8"));
      continue;
    }
    const next = body[i + 1] ?? "";
    if (/[0-7]/.test(next)) {
      const oct = /^[0-7]{1,3}/.exec(body.slice(i + 1))?.[0] ?? "0";
      bytes.push(Number.parseInt(oct, 8) & 0xff);
      i += oct.length;
    } else if (next in C_ESCAPES) {
      bytes.push(C_ESCAPES[next]);
      i += 1;
    } else {
      bytes.push(92);
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/** @param {string} header @param {string} prefix */
function stripPrefix(header, prefix) {
  return header.startsWith(prefix) ? header.slice(prefix.length) : header;
}

/**
 * Parse unified=0 git diff output into non-trivial deleted/modified line ranges in the
 * parent commit. Hunk bodies are consumed by their line counts, so a content line
 * that looks like a header (a deleted `-- comment` prints as `--- comment`) is never
 * read as one.
 * @param {string} diffText
 * @returns {Array<{ oldPath: string, startLine: number, count: number }>}
 */
export function parseDiffDeletedRanges(diffText) {
  /** @type {Array<{ oldPath: string, startLine: number, count: number }>} */
  const ranges = [];
  const lines = diffText.split("\n");

  /** @type {string|null} */
  let currentOldPath = null;
  /** @type {{ oldPath: string, startLine: number, count: number, hasNonTrivial: boolean }|null} */
  let activeHunk = null;
  // Body lines still expected in the current hunk.
  let oldLeft = 0;
  let newLeft = 0;

  const flushHunk = () => {
    if (activeHunk && activeHunk.count > 0 && activeHunk.hasNonTrivial) {
      ranges.push({
        oldPath: activeHunk.oldPath,
        startLine: activeHunk.startLine,
        count: activeHunk.count,
      });
    }
    activeHunk = null;
  };

  for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("-") && oldLeft > 0) {
        oldLeft -= 1;
        // The raw line (with its own \r, if any) is the content.
        if (activeHunk && !isTrivialDiffLine(rawLine.slice(1))) {
          activeHunk.hasNonTrivial = true;
        }
        continue;
      }
      if (line.startsWith("+") && newLeft > 0) {
        newLeft -= 1;
        continue;
      }
      if (line.startsWith("\\")) continue; // "\ No newline at end of file"
      // Anything else ends the hunk early (malformed or truncated input).
      oldLeft = 0;
      newLeft = 0;
    }
    if (line.startsWith("\\")) continue;
    if (line.startsWith("diff --git ")) {
      flushHunk();
      currentOldPath = null;
      continue;
    }
    if (line.startsWith("rename from ")) {
      currentOldPath = unquoteGitPath(line.slice("rename from ".length));
      continue;
    }
    if (line.startsWith("--- ")) {
      const raw = line.slice(4);
      currentOldPath =
        raw === "/dev/null" ? null : stripPrefix(unquoteGitPath(raw), "a/");
      continue;
    }
    if (line.startsWith("@@ ")) {
      flushHunk();
      const match = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
      if (!match) continue;
      const startLine = Number.parseInt(match[1], 10);
      const count = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
      oldLeft = count;
      newLeft = match[3] !== undefined ? Number.parseInt(match[3], 10) : 1;
      if (currentOldPath && count > 0 && startLine > 0) {
        activeHunk = {
          oldPath: currentOldPath,
          startLine,
          count,
          hasNonTrivial: false,
        };
      }
    }
  }
  flushHunk();
  return ranges;
}

/**
 * Parse `git blame --porcelain` output into per-commit blamed line entries.
 * @param {string} blameText
 * @param {string} fallbackPath
 * @returns {Array<{ commitOid: string, origPath: string, origLine: number, finalLine: number }>}
 */
export function parsePorcelainBlame(blameText, fallbackPath) {
  /** @type {Array<{ commitOid: string, origPath: string, origLine: number, finalLine: number }>} */
  const entries = [];
  const lines = blameText.split(/\r?\n/);

  /** @type {Map<string, string>} */
  const commitPaths = new Map();
  /** @type {string|null} */
  let currentOid = null;
  let currentOrigLine = 0;
  let currentFinalLine = 0;
  let currentPath = fallbackPath;

  for (const line of lines) {
    const header = /^([0-9a-f]{40}) (\d+) (\d+)(?: \d+)?$/.exec(line);
    if (header) {
      currentOid = header[1];
      currentOrigLine = Number.parseInt(header[2], 10);
      currentFinalLine = Number.parseInt(header[3], 10);
      currentPath = commitPaths.get(currentOid) ?? fallbackPath;
      continue;
    }
    if (!currentOid) continue;
    if (line.startsWith("filename ")) {
      currentPath = line.slice("filename ".length).trim();
      commitPaths.set(currentOid, currentPath);
      continue;
    }
    if (line.startsWith("\t")) {
      entries.push({
        commitOid: currentOid,
        origPath: currentPath,
        origLine: currentOrigLine,
        finalLine: currentFinalLine,
      });
      currentOid = null;
    }
  }

  return entries;
}

/**
 * Arguments for `git blame` of one or more line ranges of a file at a commit.
 * @param {Array<{ startLine: number, endLine: number }>} ranges
 * @param {string} targetOid
 * @param {string} targetPath
 * @param {boolean} firstParentOnly
 * @param {string[]} ignoreRevs
 * @param {string|null} [boundaryOid] blame stops here (`<boundary>..<target>`):
 *   lines older than the indexed history are not traced through it
 */
function blameArgs(
  ranges,
  targetOid,
  targetPath,
  firstParentOnly,
  ignoreRevs,
  boundaryOid = null,
) {
  return [
    "blame",
    "-w",
    "--porcelain",
    "-M",
    "-C",
    // In first-parent mode only first-parent commits are indexed; attribute
    // side-branch lines to their merge.
    ...(firstParentOnly ? ["--first-parent"] : []),
    ...ignoreRevs.flatMap((rev) => ["--ignore-rev", rev]),
    ...ranges.map((r) => `-L${r.startLine},${r.endLine}`),
    boundaryOid ? `${boundaryOid}..${targetOid}` : targetOid,
    "--",
    targetPath,
  ];
}

/**
 * Run a bounded git command via spawn with inactivity timeout and output byte limit.
 * @param {string} repoPath
 * @param {string[]} args
 * @param {number} timeoutMs
 * @returns {Promise<{ exitCode: number, stdout: string, stderr: string, truncated: boolean, timedOut: boolean }>}
 */
function spawnGitBounded(repoPath, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, {
      cwd: repoPath,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks = /** @type {Buffer[]} */ ([]);
    let totalBytes = 0;
    let truncated = false;
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    const resetTimer = () => {
      timer.refresh();
    };

    child.stdout.on("data", (chunk) => {
      resetTimer();
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (totalBytes < MAX_GIT_OUTPUT_BYTES) {
        const remaining = MAX_GIT_OUTPUT_BYTES - totalBytes;
        chunks.push(buf.length <= remaining ? buf : buf.subarray(0, remaining));
        totalBytes += Math.min(buf.length, remaining);
        if (buf.length > remaining) truncated = true;
      } else {
        truncated = true;
      }
    });

    child.stderr.on("data", (chunk) => {
      resetTimer();
      if (stderr.length < 4096) {
        stderr += chunk.toString("utf8");
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        resolve({
          exitCode: code ?? 1,
          stdout: Buffer.concat(chunks).toString("utf8"),
          stderr: stderr.trim(),
          truncated,
          timedOut,
        });
      }
    });
  });
}

/**
 * Run improved SZZ across bug-fix commits and persist candidate suspect links with evidence.
 * One run is bounded by `analysis.szzMaxFixCommits` and `analysis.szzTimeBudgetMs`:
 * past either, no new chunk of commits is started, the chunk in progress is
 * finished and checkpointed, and `stoppedBy` names the limit; the next run resumes.
 * Each fix's links depend only on the fix, so where a run stops does not change
 * the result.
 * @param {import("better-sqlite3").Database} db
 * @param {string} repoPath
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number, signal?: AbortSignal }} [options]
 *   On `signal` abort, the commit in progress is abandoned, completed commits are
 *   flushed and checkpointed, and `interrupted` is true.
 * @returns {Promise<{ fixCommitsScanned: number, linksCreated: number, filteredRefactors: number, issueCount: number, lastSeq: number, remainingCommits: number, stoppedBy: "maxFixCommits"|"timeBudget"|null, interrupted: boolean }>}
 */
export async function runSzz(db, repoPath, config, options = {}) {
  const configHash = computeSzzConfigHash(config);
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );

  const prevHash = /** @type {{ value: string }|undefined} */ (
    getMeta.get("analysis_szz_config_hash")
  )?.value;
  const shouldRebuild =
    Boolean(options.rebuild) ||
    (prevHash !== undefined && prevHash !== configHash);

  if (shouldRebuild) {
    db.transaction(() => {
      db.prepare("DELETE FROM szz_links").run();
      db.prepare(
        "DELETE FROM index_issues WHERE stage = 'analysis' AND kind LIKE 'szz_%'",
      ).run();
      db.prepare(
        "DELETE FROM meta WHERE key IN ('analysis_szz_last_seq', 'analysis_szz_config_hash')",
      ).run();
    })();
  }

  const lastSeqRaw = /** @type {{ value: string }|undefined} */ (
    getMeta.get("analysis_szz_last_seq")
  )?.value;
  let lastSeq = lastSeqRaw ? Number.parseInt(lastSeqRaw, 10) : 0;
  const stopAfterSeq = options.stopAfterSeq ?? null;
  const timeoutMs = config.limits.gitInactivityTimeoutMs;
  const maxFixCommits = config.analysis.szzMaxFixCommits;
  const deadline = Date.now() + config.analysis.szzTimeBudgetMs;
  /** @type {"maxFixCommits"|"timeBudget"|null} */
  let stoppedBy = null;
  let chunksStarted = 0;
  const maxBlameLines = config.analysis.szzMaxBlameLinesPerHunk;
  const firstParentOnly = config.history.mode === "first-parent";
  // An index that starts at `history.since` cannot link a line to a commit before
  // it, so blame stops at the oldest indexed commit's parent: neither it nor its
  // ancestors are indexed. Blame then marks older lines as boundary lines instead
  // of tracing them through the rest of the history (vscode, last 5,000 commits:
  // SZZ 594 s -> 218 s, identical links and issues). Only with `since`: in a
  // shallow clone that parent may be missing.
  const boundaryOid = config.history.since
    ? (/** @type {{ parent_oid: string }|undefined} */ (
        db
          .prepare(
            `SELECT p.parent_oid FROM commits c
               JOIN commit_parents p ON p.commit_oid = c.oid AND p.ord = 0
               ORDER BY c.seq ASC LIMIT 1`,
          )
          .get()
      )?.parent_oid ?? null)
    : null;

  const selectCommits = db.prepare(`
    SELECT oid, seq, message, file_count, skipped_reason
    FROM commits
    WHERE seq > ? AND (? IS NULL OR seq <= ?)
    ORDER BY seq ASC
    LIMIT ?
  `);
  const selectFirstParent = db.prepare(
    "SELECT parent_oid FROM commit_parents WHERE commit_oid = ? AND ord = 0",
  );
  const selectCommitByOid = db.prepare(
    "SELECT oid, seq, file_count, skipped_reason FROM commits WHERE oid = ?",
  );
  const selectFileChangesForCommit = db.prepare(
    "SELECT status, similarity FROM file_changes WHERE commit_oid = ? LIMIT 50",
  );
  const selectVersionsForCommit = db.prepare(
    "SELECT symbol_id, change_class FROM symbol_versions WHERE commit_seq = ?",
  );
  const selectSymbolAtLine = db.prepare(`
    SELECT sv.id, sv.symbol_id, sv.change_class, sv.normalized_hash, sv.alpha_hash
    FROM symbol_versions sv
    WHERE sv.commit_seq = ? AND sv.path = ? AND sv.start_line <= ? AND sv.end_line >= ?
    ORDER BY (sv.end_line - sv.start_line) ASC, sv.id ASC
    LIMIT 1
  `);
  const selectIncomingPriorNorm = db.prepare(`
    SELECT p.normalized_hash, p.alpha_hash
    FROM lineage_edges e
    JOIN symbol_versions p ON p.id = e.from_version
    WHERE e.to_version = ?
    LIMIT 1
  `);
  const insertSzzLink = db.prepare(`
    INSERT INTO szz_links (
      fix_commit_oid, fix_commit_seq, suspect_commit_oid, suspect_commit_seq,
      symbol_id, path, blamed_lines, evidence_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(fix_commit_oid, suspect_commit_oid, path, COALESCE(symbol_id, 0))
    DO UPDATE SET
      blamed_lines = MAX(szz_links.blamed_lines, excluded.blamed_lines),
      evidence_json = excluded.evidence_json
  `);
  const insertIssue = db.prepare(`
    INSERT INTO index_issues (commit_oid, path, blob_oid, stage, kind, detail)
    VALUES (?, ?, NULL, 'analysis', ?, ?)
  `);

  let fixCommitsScanned = 0;
  let linksCreated = 0;
  let filteredRefactors = 0;
  let cursorSeq = lastSeq;

  /** @type {Array<{ fixOid: string, fixSeq: number, suspectOid: string, suspectSeq: number, symbolId: number|null, path: string, blamedLines: number, evidenceJson: string }>} */
  const pendingLinks = [];
  /** @type {Array<{ oid: string, path: string|null, kind: string, detail: string }>} */
  const pendingIssues = [];
  let commitsInBatch = 0;
  let batchMaxSeq = lastSeq;

  const flushBatch = () => {
    if (
      commitsInBatch === 0 &&
      pendingLinks.length === 0 &&
      pendingIssues.length === 0
    ) {
      return;
    }
    db.transaction(() => {
      for (const link of pendingLinks) {
        const info = insertSzzLink.run(
          link.fixOid,
          link.fixSeq,
          link.suspectOid,
          link.suspectSeq,
          link.symbolId,
          link.path,
          link.blamedLines,
          link.evidenceJson,
        );
        linksCreated += info.changes;
      }
      for (const issue of pendingIssues) {
        insertIssue.run(issue.oid, issue.path, issue.kind, issue.detail);
      }
      lastSeq = batchMaxSeq;
      setMeta.run("analysis_szz_last_seq", String(lastSeq));
      setMeta.run("analysis_szz_config_hash", configHash);
    })();

    pendingLinks.length = 0;
    pendingIssues.length = 0;
    commitsInBatch = 0;
  };

  /**
   * Run at most `limit` tasks at once; each call returns the task's promise.
   * @param {number} limit
   */
  const createLimiter = (limit) => {
    let active = 0;
    /** @type {Array<() => void>} */
    const waiting = [];
    /**
     * @template T
     * @param {() => Promise<T>} task
     * @returns {Promise<T>}
     */
    return async (task) => {
      if (active >= limit) {
        await new Promise((resolve) => waiting.push(() => resolve(undefined)));
      }
      active += 1;
      try {
        return await task();
      } finally {
        active -= 1;
        waiting.shift()?.();
      }
    };
  };
  // At most SZZ_CONCURRENCY git processes run at once, across all fixes. Fixes
  // run up to twice that many at a time, so one fix's ordered processing does not
  // leave git slots idle; each prefetches at most SZZ_CONCURRENCY blames.
  const gitSlots = createLimiter(SZZ_CONCURRENCY);
  /** @param {string[]} args */
  const runGit = (args) =>
    gitSlots(() => spawnGitBounded(repoPath, args, timeoutMs));
  const limit = createLimiter(2 * SZZ_CONCURRENCY);

  /**
   * Run SZZ for one fix commit: diff against the first parent, blame the deleted
   * lines, and return the candidate links and issues. Reads the database but never
   * writes it, so several fix commits can run concurrently; results are applied in
   * commit order by the caller.
   * @param {{ oid: string, seq: number, message: string|null }} commit
   */
  const analyzeFix = async (commit) => {
    /** @type {typeof pendingLinks} */
    const links = [];
    /** @type {typeof pendingIssues} */
    const issues = [];
    let filtered = 0;
    const parentRow = /** @type {{ parent_oid: string }|undefined} */ (
      selectFirstParent.get(commit.oid)
    );
    if (parentRow) {
      let diffRes;
      try {
        diffRes = await runGit([
          "diff",
          "--unified=0",
          "--no-color",
          // The parser needs git's default format, whatever the user's config:
          "--no-ext-diff",
          "--no-textconv",
          "--src-prefix=a/",
          "--dst-prefix=b/",
          "-M",
          parentRow.parent_oid,
          commit.oid,
        ]);
      } catch (error) {
        issues.push({
          oid: commit.oid,
          path: null,
          kind: "szz_git_error",
          detail: error instanceof Error ? error.message : String(error),
        });
        diffRes = null;
      }

      if (diffRes) {
        if (diffRes.timedOut || diffRes.exitCode !== 0) {
          issues.push({
            oid: commit.oid,
            path: null,
            kind: diffRes.timedOut ? "szz_timeout" : "szz_git_error",
            detail:
              diffRes.stderr || `git diff exited with ${diffRes.exitCode}`,
          });
        } else {
          // Output beyond MAX_GIT_OUTPUT_BYTES is dropped. Analyse what was read,
          // but record it and mark the links so the result is not success-shaped.
          let inputTruncated = diffRes.truncated;
          if (diffRes.truncated) {
            issues.push({
              oid: commit.oid,
              path: null,
              kind: "szz_output_truncated",
              detail: `git diff output exceeded ${MAX_GIT_OUTPUT_BYTES} bytes; only the first part of the fix diff was analysed`,
            });
          }
          const hunks = parseDiffDeletedRanges(diffRes.stdout);
          /** @type {Map<string, { suspectOid: string, suspectSeq: number, symbolId: number|null, path: string, lines: number, origPaths: Set<string> }>} */
          const linkAgg = new Map();

          /**
           * Start `git blame` of line ranges; never rejects.
           * @param {string} targetOid
           * @param {string} targetPath
           * @param {Array<{ startLine: number, endLine: number }>} ranges
           * @param {string[]} ignoreRevs
           */
          const fetchBlame = (targetOid, targetPath, ranges, ignoreRevs) =>
            runGit(
              blameArgs(
                ranges,
                targetOid,
                targetPath,
                firstParentOnly,
                ignoreRevs,
                boundaryOid,
              ),
            ).then(
              (res) => ({ res, error: null }),
              (/** @type {unknown} */ error) => ({ res: null, error }),
            );

          /**
           * Blame a line range at `targetOid`. Lines blamed on a filtered
           * (format/rename/refactor) commit are blamed again at the same target with
           * that commit ignored (`--ignore-rev`), up to 3 levels, so they reach the
           * commit that last changed them meaningfully.
           * @param {string} targetOid
           * @param {string} targetPath
           * @param {number} startLine
           * @param {number} endLine
           * @param {number} depth
           * @param {string[]} [ignoreRevs]
           * @param {ReturnType<typeof parsePorcelainBlame>} [prefetched] this
           *   range's lines from a blame that covered several ranges at once
           * @param {ReturnType<typeof fetchBlame>} [fetched] this range's blame,
           *   already started
           */
          const blameRange = async (
            targetOid,
            targetPath,
            startLine,
            endLine,
            depth,
            ignoreRevs = [],
            prefetched = undefined,
            fetched = undefined,
          ) => {
            const blamed =
              prefetched ??
              (await blameLines(
                targetOid,
                targetPath,
                startLine,
                endLine,
                ignoreRevs,
                fetched,
              ));
            if (blamed === null) return;
            await attributeBlamed(
              blamed,
              targetOid,
              targetPath,
              startLine,
              endLine,
              depth,
              ignoreRevs,
            );
          };

          /**
           * Run `git blame` for one line range; null (with an issue recorded) on failure.
           * @param {string} targetOid
           * @param {string} targetPath
           * @param {number} startLine
           * @param {number} endLine
           * @param {string[]} ignoreRevs
           * @param {ReturnType<typeof fetchBlame>} [fetched]
           */
          const blameLines = async (
            targetOid,
            targetPath,
            startLine,
            endLine,
            ignoreRevs,
            fetched = undefined,
          ) => {
            const { res: blameRes, error } = await (fetched ??
              fetchBlame(
                targetOid,
                targetPath,
                [{ startLine, endLine }],
                ignoreRevs,
              ));
            if (blameRes === null) {
              issues.push({
                oid: commit.oid,
                path: targetPath,
                kind: "szz_git_error",
                detail: error instanceof Error ? error.message : String(error),
              });
              return null;
            }

            if (blameRes.timedOut || blameRes.exitCode !== 0) {
              issues.push({
                oid: commit.oid,
                path: targetPath,
                kind: blameRes.timedOut ? "szz_timeout" : "szz_git_error",
                detail:
                  blameRes.stderr ||
                  `git blame exited with ${blameRes.exitCode}`,
              });
              return null;
            }

            if (blameRes.truncated) {
              inputTruncated = true;
              issues.push({
                oid: commit.oid,
                path: targetPath,
                kind: "szz_output_truncated",
                detail: `git blame -L${startLine},${endLine} output exceeded ${MAX_GIT_OUTPUT_BYTES} bytes; only the first part was analysed`,
              });
            }
            return parsePorcelainBlame(blameRes.stdout, targetPath);
          };

          /**
           * Attribute one range's blamed lines to suspect commits, and blame lines
           * that landed on filtered commits again with those commits ignored.
           * @param {ReturnType<typeof parsePorcelainBlame>} blamed
           * @param {string} targetOid
           * @param {string} targetPath
           * @param {number} startLine
           * @param {number} endLine
           * @param {number} depth
           * @param {string[]} ignoreRevs
           */
          const attributeBlamed = async (
            blamed,
            targetOid,
            targetPath,
            startLine,
            endLine,
            depth,
            ignoreRevs,
          ) => {
            /** @type {Record<string, number>} */
            const dropped = {};
            /** @type {number[]} */
            const filteredLines = [];
            /** @type {Set<string>} */
            const filteredOids = new Set();
            for (const b of blamed) {
              const suspectCommit =
                /** @type {{ oid: string, seq: number, file_count: number, skipped_reason: string|null }|undefined} */ (
                  selectCommitByOid.get(b.commitOid)
                );
              if (!suspectCommit) {
                // Before `since`, or outside a shallow clone.
                dropped.not_indexed = (dropped.not_indexed ?? 0) + 1;
                continue;
              }
              if (suspectCommit.skipped_reason !== null) {
                dropped.skipped_commit = (dropped.skipped_commit ?? 0) + 1;
                continue;
              }
              if (
                suspectCommit.file_count >
                config.limits.maxFilesPerCommitForBlame
              ) {
                dropped.over_file_cap = (dropped.over_file_cap ?? 0) + 1;
                continue;
              }

              let isFiltered = false;
              const svList =
                /** @type {Array<{ symbol_id: number, change_class: string|null }>} */ (
                  selectVersionsForCommit.all(suspectCommit.seq)
                );
              const fcList =
                /** @type {Array<{ status: string, similarity: number|null }>} */ (
                  selectFileChangesForCommit.all(suspectCommit.oid)
                );
              if (isMassFormatOrRenameCommit(fcList, svList)) {
                isFiltered = true;
              }

              const symRow =
                /** @type {{ id: number, symbol_id: number, change_class: string|null, normalized_hash: string, alpha_hash: string|null }|undefined} */ (
                  selectSymbolAtLine.get(
                    suspectCommit.seq,
                    b.origPath,
                    b.origLine,
                    b.origLine,
                  )
                );

              if (!isFiltered && symRow) {
                if (
                  symRow.change_class === "format" ||
                  symRow.change_class === "rename" ||
                  symRow.change_class === "move"
                ) {
                  isFiltered = true;
                } else {
                  const priorNorm =
                    /** @type {{ normalized_hash: string, alpha_hash: string|null }|undefined} */ (
                      selectIncomingPriorNorm.get(symRow.id)
                    );
                  if (
                    priorNorm &&
                    priorNorm.normalized_hash === symRow.normalized_hash &&
                    // Same structure, but a changed reference (`a + b` ->
                    // `a + c`) is a real change, not a refactor.
                    (priorNorm.alpha_hash == null ||
                      symRow.alpha_hash == null ||
                      priorNorm.alpha_hash === symRow.alpha_hash)
                  ) {
                    isFiltered = true;
                  }
                }
              }

              if (isFiltered) {
                filtered += 1;
                filteredLines.push(b.finalLine);
                filteredOids.add(suspectCommit.oid);
                continue;
              }

              const symbolId = symRow?.symbol_id ?? null;
              const aggKey = `${suspectCommit.oid}\u0000${b.origPath}\u0000${symbolId ?? 0}`;
              const existing = linkAgg.get(aggKey);
              if (existing) {
                existing.lines += 1;
                existing.origPaths.add(targetPath);
              } else {
                linkAgg.set(aggKey, {
                  suspectOid: suspectCommit.oid,
                  suspectSeq: suspectCommit.seq,
                  symbolId,
                  path: b.origPath,
                  lines: 1,
                  origPaths: new Set([targetPath]),
                });
              }
            }
            if (filteredLines.length > 0 && depth < 3) {
              // Blaming again with an already-ignored commit is not a no-op: the
              // runs are a subset of the lines, and git's matching past ignored
              // commits depends on which lines are blamed together.
              const ignore = [...ignoreRevs, ...filteredOids].sort();
              filteredLines.sort((x, y) => x - y);
              /** @type {Array<{ startLine: number, endLine: number }>} */
              const runs = [];
              for (const line of filteredLines) {
                const last = runs[runs.length - 1];
                if (last && line === last.endLine + 1) last.endLine = line;
                else runs.push({ startLine: line, endLine: line });
              }
              // All runs share the ignore list: blame them in one call (as for
              // the fix's hunks), with one blame per run as the fallback.
              let combined = null;
              if (runs.length > 1) {
                const { res } = await fetchBlame(
                  targetOid,
                  targetPath,
                  runs,
                  ignore,
                );
                if (
                  res &&
                  !res.timedOut &&
                  res.exitCode === 0 &&
                  !res.truncated
                ) {
                  combined = parsePorcelainBlame(res.stdout, targetPath);
                }
              }
              for (const run of runs) {
                await blameRange(
                  targetOid,
                  targetPath,
                  run.startLine,
                  run.endLine,
                  depth + 1,
                  ignore,
                  combined?.filter(
                    (b) =>
                      b.finalLine >= run.startLine &&
                      b.finalLine <= run.endLine,
                  ),
                );
              }
            }
            const droppedTotal = Object.values(dropped).reduce(
              (sum, n) => sum + n,
              0,
            );
            if (droppedTotal > 0) {
              issues.push({
                oid: commit.oid,
                path: targetPath,
                kind: "szz_blame_lines_dropped",
                detail: `${droppedTotal} blamed line(s) in ${targetPath} -L${startLine},${endLine} could not be linked: ${Object.entries(
                  dropped,
                )
                  .map(([reason, n]) => `${reason}=${n}`)
                  .join(", ")}`,
              });
            }
          };

          // Blame each file once for all of its hunks: most of a blame's cost is
          // walking the file's history, which one call with several -L ranges does
          // once. The lines are split back into ranges and processed one range at
          // a time as before; a failed or truncated combined blame falls back to
          // one blame per range, so failures are reported per range as before.
          /** @type {Array<{ path: string, ranges: Array<{ startLine: number, endLine: number }> }>} */
          const groups = [];
          for (const hunk of hunks) {
            const range = {
              startLine: hunk.startLine,
              endLine: hunk.startLine + Math.min(hunk.count, maxBlameLines) - 1,
            };
            const last = groups[groups.length - 1];
            if (last && last.path === hunk.oldPath) last.ranges.push(range);
            else groups.push({ path: hunk.oldPath, ranges: [range] });
          }
          // Files are blamed concurrently, up to SZZ_CONCURRENCY ahead, and
          // processed in diff order, so issues and links keep their order.
          /** @type {Array<ReturnType<typeof fetchBlame>|undefined>} */
          const fetches = [];
          /** @param {number} k */
          const startFetch = (k) => {
            if (k < groups.length) {
              fetches[k] = fetchBlame(
                parentRow.parent_oid,
                groups[k].path,
                groups[k].ranges,
                [],
              );
            }
          };
          for (let k = 0; k < SZZ_CONCURRENCY; k++) startFetch(k);
          for (let k = 0; k < groups.length; k++) {
            const { path, ranges } = groups[k];
            const fetched = /** @type {ReturnType<typeof fetchBlame>} */ (
              fetches[k]
            );
            fetches[k] = undefined;
            startFetch(k + SZZ_CONCURRENCY);
            if (ranges.length === 1) {
              await blameRange(
                parentRow.parent_oid,
                path,
                ranges[0].startLine,
                ranges[0].endLine,
                0,
                [],
                undefined,
                fetched,
              );
              continue;
            }
            const { res } = await fetched;
            const combined =
              res && !res.timedOut && res.exitCode === 0 && !res.truncated
                ? parsePorcelainBlame(res.stdout, path)
                : null;
            for (const range of ranges) {
              await blameRange(
                parentRow.parent_oid,
                path,
                range.startLine,
                range.endLine,
                0,
                [],
                combined?.filter(
                  (b) =>
                    b.finalLine >= range.startLine &&
                    b.finalLine <= range.endLine,
                ),
              );
            }
          }

          const fixSubject = (commit.message ?? "")
            .split(/\r?\n/)[0]
            .slice(0, 120);
          for (const agg of linkAgg.values()) {
            const followedRename =
              agg.origPaths.size > 0 && !agg.origPaths.has(agg.path);
            links.push({
              fixOid: commit.oid,
              fixSeq: commit.seq,
              suspectOid: agg.suspectOid,
              suspectSeq: agg.suspectSeq,
              symbolId: agg.symbolId,
              path: agg.path,
              blamedLines: agg.lines,
              evidenceJson: JSON.stringify({
                fixCommitOid: commit.oid,
                fixCommitSeq: commit.seq,
                fixSubject,
                blamedLines: agg.lines,
                path: agg.path,
                followedRename,
                truncatedInput: inputTruncated,
              }),
            });
          }
        }
      }
    }
    return { links, issues, filtered };
  };

  /**
   * Read the next chunk of commits after `afterSeq` and start the git work for
   * its fix commits (bounded by the limiter).
   * @param {number} afterSeq
   */
  const startChunk = (afterSeq) => {
    /** @type {Array<{ oid: string, seq: number, message: string|null, file_count: number, skipped_reason: string|null }>} */
    const chunk = [];
    /** @type {Map<string, ReturnType<typeof analyzeFix>>} */
    const scheduled = new Map();
    if (fixCommitsScanned >= maxFixCommits) {
      stoppedBy = "maxFixCommits";
      return { chunk, scheduled };
    }
    // The first chunk always runs, so every run makes progress.
    if (chunksStarted > 0 && Date.now() >= deadline) {
      stoppedBy = "timeBudget";
      return { chunk, scheduled };
    }
    chunksStarted += 1;
    const commits = /** @type {typeof chunk} */ (
      selectCommits.all(afterSeq, stopAfterSeq, stopAfterSeq, COMMIT_CHUNK_SIZE)
    );
    for (const commit of commits) {
      if (fixCommitsScanned >= maxFixCommits) {
        stoppedBy = "maxFixCommits";
        break;
      }
      chunk.push(commit);
      if (
        commit.skipped_reason === null &&
        commit.file_count <= config.limits.maxFilesPerCommitForBlame &&
        isBugFixCommit(commit.message, config.analysis.bugFixKeywords)
      ) {
        fixCommitsScanned += 1;
        scheduled.set(
          commit.oid,
          limit(() => analyzeFix(commit)),
        );
      }
    }
    return { chunk, scheduled };
  };

  // The next chunk's git work starts before this chunk's results are applied,
  // so the limiter stays busy across chunk boundaries; results are still applied
  // strictly in commit order, and at most two chunks are in flight.
  let current = options.signal?.aborted
    ? { chunk: [], scheduled: new Map() }
    : startChunk(cursorSeq);
  while (current.chunk.length > 0) {
    const next = startChunk(current.chunk[current.chunk.length - 1].seq);
    for (const commit of current.chunk) {
      if (options.signal?.aborted) break;
      const pending = current.scheduled.get(commit.oid);
      if (pending) {
        const result = await pending;
        pendingLinks.push(...result.links);
        pendingIssues.push(...result.issues);
        filteredRefactors += result.filtered;
      }
      cursorSeq = commit.seq;
      batchMaxSeq = commit.seq;
      commitsInBatch += 1;
      if (commitsInBatch >= config.pipeline.batchCommits) {
        flushBatch();
      }
    }
    if (options.signal?.aborted) {
      // Let started git work settle (each call is time-bounded) before returning.
      await Promise.allSettled([
        ...current.scheduled.values(),
        ...next.scheduled.values(),
      ]);
      break;
    }
    current = next;
  }

  flushBatch();
  if (prevHash !== configHash || lastSeqRaw === undefined) {
    setMeta.run("analysis_szz_config_hash", configHash);
    if (lastSeqRaw === undefined) {
      setMeta.run("analysis_szz_last_seq", String(lastSeq));
    }
  }

  const issueCount = /** @type {{ count: number }} */ (
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM index_issues WHERE stage = 'analysis' AND kind LIKE 'szz_%'",
      )
      .get()
  ).count;

  // `szzMaxFixCommits` bounds one run, not the analysis: what is left is picked up by
  // the next run from the checkpoint. Report it so a capped run is not mistaken for a
  // complete one (suspects are only as complete as SZZ).
  const remainingCommits = /** @type {{ n: number }} */ (
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM commits WHERE seq > ? AND (? IS NULL OR seq <= ?)",
      )
      .get(lastSeq, stopAfterSeq, stopAfterSeq)
  ).n;

  return {
    fixCommitsScanned,
    linksCreated,
    filteredRefactors,
    issueCount,
    lastSeq,
    remainingCommits,
    stoppedBy: remainingCommits > 0 ? stoppedBy : null,
    interrupted: Boolean(options.signal?.aborted),
  };
}
