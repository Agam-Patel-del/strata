// @ts-check

import { collectWithBudget, createQueryBudget } from "@strata/core";
import { CLASSIFIER_VERSION } from "./classify.js";

const SYMBOL_CHUNK_SIZE = 500;

/**
 * @typedef {object} SuspectEvidence
 * @property {'behavior_change'|'signature_change'|'symbol_added'|'refactor_change'|'szz_link'|'fix_proximity'|'author_churn'|'cochange_spike'|'recent_change'|'same_file_change'} kind
 * @property {number} weight
 * @property {string} detail
 */

/**
 * @typedef {object} SuspectEntry
 * @property {number} symbolId
 * @property {string} commitOid
 * @property {number} commitSeq
 * @property {string|null} authorName
 * @property {string|null} authorEmail
 * @property {number} authoredAt
 * @property {string|null} message
 * @property {string|null} changeClass
 * @property {number} score
 * @property {number} rank
 * @property {'suspect'} label
 * @property {SuspectEvidence[]} evidence
 */

const CHANGE_CLASS_WEIGHTS = /** @type {Record<string, number>} */ ({
  behavior: 0.3,
  signature: 0.15,
  add: 0.1,
  refactor: 0.05,
  format: 0,
  rename: 0,
  move: 0,
});

/**
 * Version of the scoring rules; part of the input key, so a change recomputes every
 * ranking.
 *   2: recency of the change, and SZZ links fade as the symbol changes after their fix.
 *   3: every class weight has an evidence item (scores unchanged).
 *   4: recency leads (weight 1.5, half for a signature-only change).
 *   5: a refactor that rewrote the symbol counts as a behavior change; recency is
 *      halved for a commit over the co-change file limit.
 */
const SCORING_VERSION = 5;

/** Evidence for each change class that carries weight. */
const CLASS_EVIDENCE =
  /** @type {Record<string, { kind: SuspectEvidence["kind"], detail: string }>} */ ({
    behavior: {
      kind: "behavior_change",
      detail: "Commit modified symbol behavior (normalized AST changed)",
    },
    signature: {
      kind: "signature_change",
      detail: "Commit modified symbol signature",
    },
    add: {
      kind: "symbol_added",
      detail: "Commit created the symbol (all of its code is new)",
    },
    refactor: {
      kind: "refactor_change",
      detail:
        "Commit restructured the symbol (a refactor can still change behavior)",
    },
  });

/**
 * A refactor whose normalized AST changed: the symbol was rewritten, split or
 * merged. Only a consistent rename of locals keeps the normalized AST, so a
 * rewrite can change behavior and is weighed as a behavior change. On the
 * real-repository corpus, "Refactored router" (express 80e9ffbf) introduced a
 * regression and ranked last among ten suspects with the refactor weight.
 */
const REWRITE_EVIDENCE = {
  kind: /** @type {SuspectEvidence["kind"]} */ ("refactor_change"),
  detail:
    "Commit rewrote, split or merged the symbol (normalized AST changed), which can change behavior",
};

/**
 * Weight of the most recent behavior or signature change to a symbol. Suspects
 * answer "what caused the regression I see now", before it is fixed: on real
 * repositories the most recent change is the best single predictor (eval/real/szz.js:
 * ranking by recency alone, 0.64 top-1, beats SZZ, co-change and author evidence,
 * 0.36), so recency leads and the other evidence orders older changes.
 */
const RECENCY_WEIGHT = 1.5;
/**
 * Share of the recency weight for a change to the signature alone (the body is
 * unchanged), such as an added optional parameter: less likely to change behavior.
 */
const SIGNATURE_ONLY_RECENCY = 0.5;
/** Change classes that can introduce a regression, for recency. */
const REGRESSION_CLASSES = new Set(["behavior", "signature", "add"]);
/**
 * Share of the recency weight for a commit over the co-change file limit
 * (`limits.maxFilesPerCommitForCochange`): a codemod, a dependency bump or a flag
 * cleanup changes many symbols mechanically and rarely introduces the regression
 * in any one of them.
 */
const LARGE_COMMIT_RECENCY = 0.5;
/**
 * Commits that changed the symbol's file but not the symbol are suspects too: a
 * regression in a function can come from a helper or a shared object next to it
 * (zod: size caps and object parsing changed in schemas.ts broke other functions
 * there). They weigh a fifth of a change to the symbol, so they rank after its
 * recent behavior changes, and fade by the same rule as the file keeps changing.
 * Read at query time from `file_changes`, at most SAME_FILE_SUSPECTS per symbol.
 */
const SAME_FILE_WEIGHT = 0.2;
const SAME_FILE_SUSPECTS = 10;
/** Default of `limits.maxFilesPerCommitForCochange`, for an index scored before v5. */
const DEFAULT_LARGE_COMMIT_FILES = 30;

/**
 * Inputs a suspect ranking depends on beyond per-symbol rows: if the co-change or
 * SZZ configuration, the large-commit limit or the scoring rules changed, every
 * symbol's ranking may have changed.
 * @param {import("better-sqlite3").Database} db
 * @param {number} largeCommitFiles
 */
function suspectsInputKey(db, largeCommitFiles) {
  const get = db.prepare("SELECT value FROM meta WHERE key = ?");
  /** @param {string} key */
  const value = (key) =>
    /** @type {{ value: string }|undefined} */ (get.get(key))?.value ?? "";
  return JSON.stringify([
    SCORING_VERSION,
    CLASSIFIER_VERSION,
    value("analysis_cochange_config_hash"),
    value("analysis_szz_config_hash"),
    largeCommitFiles,
  ]);
}

/**
 * Compute and persist ranked regression suspects per symbol with evidence items.
 * All results are labeled "suspect", never "cause".
 *
 * Incremental: after the first pass, only symbols whose inputs changed since the last
 * pass (`meta.analysis_suspects_seq`) are recomputed: symbols with new versions, with
 * new SZZ links (direct or by path), and the co-change partners of symbols with new
 * versions (their partner weights changed). `rebuild: true`, a reset, or a co-change
 * or SZZ config change recomputes everything.
 *
 * Atomic: each pass runs in one transaction, so readers see either the old or the
 * new suspects, never a partial table.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean }} [options]
 * @returns {{ symbolsProcessed: number, suspectsWritten: number, incremental: boolean }}
 */
export function computeSuspects(db, config, options = {}) {
  const largeCommitFiles = config.limits.maxFilesPerCommitForCochange;
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );
  const doneSeqRaw = /** @type {{ value: string }|undefined} */ (
    getMeta.get("analysis_suspects_seq")
  )?.value;
  const inputKey = suspectsInputKey(db, largeCommitFiles);
  const storedKey = /** @type {{ value: string }|undefined} */ (
    getMeta.get("analysis_suspects_input_key")
  )?.value;
  // Suspects cover the commits every input stage has reached: symbol versions
  // (lineage), change classes, co-change counts and SZZ links.
  const maxSeq = Math.min(
    ...[
      "lineage_last_seq",
      "analysis_classify_last_seq",
      "analysis_cochange_last_seq",
      "analysis_szz_last_seq",
    ].map((key) =>
      Number(
        /** @type {{ value: string }|undefined} */ (getMeta.get(key))?.value ??
          "0",
      ),
    ),
  );
  const incremental =
    !options.rebuild && doneSeqRaw !== undefined && storedKey === inputKey;
  const doneSeq = incremental ? Number(doneSeqRaw) : 0;

  db.exec(
    "CREATE TEMP TABLE IF NOT EXISTS suspects_dirty (symbol_id INTEGER PRIMARY KEY)",
  );
  const selectSymbols = incremental
    ? db.prepare(
        "SELECT symbol_id AS id FROM temp.suspects_dirty WHERE symbol_id > ? ORDER BY symbol_id ASC LIMIT ?",
      )
    : db.prepare("SELECT id FROM symbols WHERE id > ? ORDER BY id ASC LIMIT ?");
  const deleteSuspectsForSymbol = db.prepare(
    "DELETE FROM suspects WHERE symbol_id = ?",
  );
  const selectSymbolVersions = db.prepare(`
    SELECT sv.commit_oid, sv.commit_seq, sv.path, sv.change_class, sv.normalized_hash,
           c.author_name, c.author_email, c.authored_at, c.message, c.file_count
    FROM symbol_versions sv
    JOIN commits c ON c.oid = sv.commit_oid
    WHERE sv.symbol_id = ?
    ORDER BY sv.commit_seq ASC, sv.id ASC
  `);
  const selectSzzForSymbol = db.prepare(`
    SELECT fix_commit_oid, fix_commit_seq, suspect_commit_oid, suspect_commit_seq,
           symbol_id, path, blamed_lines, evidence_json
    FROM szz_links
    WHERE symbol_id = ?
    ORDER BY suspect_commit_seq ASC, fix_commit_seq ASC, path ASC, id ASC
  `);
  const selectSzzByPath = db.prepare(`
    SELECT fix_commit_oid, fix_commit_seq, suspect_commit_oid, suspect_commit_seq,
           symbol_id, path, blamed_lines, evidence_json
    FROM szz_links
    -- "+symbol_id": never drive this lookup from idx_szz_symbol (most links can
    -- have a NULL symbol); suspect_commit_oid is selective.
    WHERE +symbol_id IS NULL AND suspect_commit_oid = ? AND path = ?
    ORDER BY fix_commit_seq ASC, id ASC
  `);
  const selectCochangedPartners = db.prepare(`
    SELECT CASE WHEN a = ? THEN b ELSE a END AS partner_id
    FROM cochange
    WHERE level = 'symbol' AND (a = ? OR b = ?)
    ORDER BY weight DESC, partner_id ASC
    LIMIT 25
  `);
  // Index-only (idx_sv_symbol). Reading the partners' histories, at most 25 of
  // them, replaces listing every symbol of each commit: a large commit lists
  // thousands (React: 5 of 7 s of an incremental pass).
  const selectSymbolSeqs = db.prepare(
    "SELECT DISTINCT commit_seq FROM symbol_versions WHERE symbol_id = ?",
  );
  const upsertSuspect = db.prepare(`
    INSERT INTO suspects (symbol_id, commit_oid, commit_seq, score, rank, label, evidence_json)
    VALUES (?, ?, ?, ?, ?, 'suspect', ?)
    ON CONFLICT(symbol_id, commit_oid) DO UPDATE SET
      score = excluded.score,
      rank = excluded.rank,
      label = 'suspect',
      evidence_json = excluded.evidence_json
  `);

  let cursorId = 0;
  let symbolsProcessed = 0;
  let suspectsWritten = 0;

  // SZZ links and co-change rows were bulk-written since the last ANALYZE; stale
  // statistics (e.g. "szz_links is empty") make the planner pick full scans for
  // the per-symbol lookups below (measured: 48 s vs 2 s on zod).
  // Sampled (analysis_limit), so this costs milliseconds even on large tables.
  db.exec("ANALYZE szz_links; ANALYZE cochange; ANALYZE symbol_versions;");

  const run = db.transaction(() => {
    if (incremental) {
      db.exec("DELETE FROM temp.suspects_dirty");
      db.prepare(
        `INSERT OR IGNORE INTO temp.suspects_dirty (symbol_id)
       SELECT DISTINCT symbol_id FROM symbol_versions WHERE commit_seq > ?`,
      ).run(doneSeq);
      // Co-change partners of touched symbols: their pair weights changed.
      db.prepare(
        `INSERT OR IGNORE INTO temp.suspects_dirty (symbol_id)
       SELECT c.b FROM temp.suspects_dirty d
       JOIN cochange c ON c.level = 'symbol' AND c.a = d.symbol_id
       UNION
       SELECT c.a FROM temp.suspects_dirty d
       JOIN cochange c ON c.level = 'symbol' AND c.b = d.symbol_id`,
      ).run();
      db.prepare(
        `INSERT OR IGNORE INTO temp.suspects_dirty (symbol_id)
       SELECT symbol_id FROM szz_links
       WHERE fix_commit_seq > ? AND symbol_id IS NOT NULL
       UNION
       SELECT sv.symbol_id FROM szz_links l
       JOIN symbol_versions sv ON sv.commit_oid = l.suspect_commit_oid AND sv.path = l.path
       WHERE l.fix_commit_seq > ? AND l.symbol_id IS NULL`,
      ).run(doneSeq, doneSeq);
    } else {
      db.prepare("DELETE FROM suspects").run();
    }

    while (true) {
      const symbolRows = /** @type {Array<{ id: number }>} */ (
        selectSymbols.all(cursorId, SYMBOL_CHUNK_SIZE)
      );
      if (symbolRows.length === 0) break;

      /** @type {Array<{ symbolId: number, commitOid: string, commitSeq: number, score: number, rank: number, evidenceJson: string }>} */
      const batchRows = [];

      for (const sym of symbolRows) {
        cursorId = sym.id;
        symbolsProcessed += 1;
        if (incremental) deleteSuspectsForSymbol.run(sym.id);

        const versions =
          /** @type {Array<{ commit_oid: string, commit_seq: number, path: string, change_class: string|null, normalized_hash: string|null, author_name: string|null, author_email: string|null, authored_at: number, message: string|null, file_count: number }>} */ (
            selectSymbolVersions.all(sym.id)
          );
        if (versions.length === 0) continue;

        // The class each version is scored as: a refactor that changed the
        // normalized AST (a rewrite, split or merge) is scored as a behavior change.
        const scoredClasses = versions.map((v, i) => {
          const cls = v.change_class ?? "add";
          if (cls !== "refactor") return cls;
          const prev = i > 0 ? versions[i - 1] : null;
          return prev && prev.normalized_hash === v.normalized_hash
            ? "refactor"
            : "rewrite";
        });

        const szzRows =
          /** @type {Array<{ fix_commit_oid: string, fix_commit_seq: number, suspect_commit_oid: string, suspect_commit_seq: number, symbol_id: number|null, path: string, blamed_lines: number, evidence_json: string }>} */ (
            selectSzzForSymbol.all(sym.id)
          );

        /** @type {Map<string, typeof szzRows>} */
        const szzBySuspectOid = new Map();
        for (const row of szzRows) {
          let list = szzBySuspectOid.get(row.suspect_commit_oid);
          if (!list) {
            list = [];
            szzBySuspectOid.set(row.suspect_commit_oid, list);
          }
          list.push(row);
        }

        /** @type {Map<string, number>} */
        const authorCounts = new Map();
        for (const v of versions) {
          const key = v.author_email ?? v.author_name ?? "unknown";
          authorCounts.set(key, (authorCounts.get(key) ?? 0) + 1);
        }

        const partnerIds = new Set(
          /** @type {Array<{ partner_id: number }>} */ (
            selectCochangedPartners.all(sym.id, sym.id, sym.id)
          ).map((r) => r.partner_id),
        );

        // Time is measured per symbol, in its own later behavior/signature changes, so
        // it means the same in a busy and a quiet part of the code.
        const changeSeqs = versions
          .filter(
            (_, i) =>
              REGRESSION_CLASSES.has(scoredClasses[i]) ||
              scoredClasses[i] === "rewrite",
          )
          .map((v) => v.commit_seq)
          .sort((a, b) => a - b);
        /** @param {number} seq changes to the symbol strictly after `seq` */
        const changesAfter = (seq) => {
          let lo = 0;
          let hi = changeSeqs.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (changeSeqs[mid] <= seq) lo = mid + 1;
            else hi = mid;
          }
          return changeSeqs.length - lo;
        };
        /** @param {number} n */
        const decay = (n) => 1 / (1 + Math.log1p(n));

        /** Co-change partners changed in each commit, read on first use. */
        /** @type {Map<number, number>|null} */
        let partnersBySeq = null;
        /** @param {number} seq */
        const partnersChangedAt = (seq) => {
          if (partnersBySeq === null) {
            partnersBySeq = new Map();
            for (const partnerId of partnerIds) {
              if (partnerId === sym.id) continue;
              for (const row of /** @type {Array<{ commit_seq: number }>} */ (
                selectSymbolSeqs.all(partnerId)
              )) {
                partnersBySeq.set(
                  row.commit_seq,
                  (partnersBySeq.get(row.commit_seq) ?? 0) + 1,
                );
              }
            }
          }
          return partnersBySeq.get(seq) ?? 0;
        };

        /** @type {Array<{ commitOid: string, commitSeq: number, score: number, evidence: SuspectEvidence[] }>} */
        const candidates = [];

        for (const [vi, v] of versions.entries()) {
          const scored = scoredClasses[vi];
          const rewrite = scored === "rewrite";
          // A rewrite is weighed and timed as a behavior change.
          const cls = rewrite ? "behavior" : scored;
          const classWeight = CHANGE_CLASS_WEIGHTS[cls] ?? 0;
          const directSzz = szzBySuspectOid.get(v.commit_oid) ?? [];
          const fallbackSzz =
            directSzz.length === 0
              ? /** @type {typeof szzRows} */ (
                  selectSzzByPath.all(v.commit_oid, v.path)
                )
              : [];
          const szzLinks = directSzz.length > 0 ? directSzz : fallbackSzz;

          if (classWeight === 0 && szzLinks.length === 0) {
            continue;
          }

          /** @type {SuspectEvidence[]} */
          const evidence = [];
          let score = 0;

          if (classWeight > 0) {
            score += classWeight;
            // Every weighted class has an item, so evidence weights sum to the score.
            const item = rewrite ? REWRITE_EVIDENCE : CLASS_EVIDENCE[cls];
            if (item) evidence.push({ ...item, weight: classWeight });
          }

          if (REGRESSION_CLASSES.has(cls)) {
            // Regressions mostly come from recent changes: a fresh bug has not been
            // traced by SZZ yet, so without this the newest change ranks below old
            // commits whose bugs were fixed long ago.
            const later = changesAfter(v.commit_seq);
            const large = v.file_count > largeCommitFiles;
            const recencyWeight =
              RECENCY_WEIGHT *
              decay(later) *
              (cls === "signature" ? SIGNATURE_ONLY_RECENCY : 1) *
              (large ? LARGE_COMMIT_RECENCY : 1);
            score += recencyWeight;
            evidence.push({
              kind: "recent_change",
              weight: Number(recencyWeight.toFixed(4)),
              detail:
                (later === 0
                  ? "Most recent behavior or signature change to this symbol"
                  : `${later} later behavior or signature change(s) to this symbol`) +
                (large
                  ? ` (halved: the commit changed ${v.file_count} files, over the limit of ${largeCommitFiles})`
                  : ""),
            });
          }

          if (szzLinks.length > 0) {
            const totalBlamedLines = szzLinks.reduce(
              (sum, l) => sum + l.blamed_lines,
              0,
            );
            // A link explains a bug its fix already repaired. It is strong evidence
            // while that fix is recent, and fades as the symbol keeps changing after
            // it, so old, already-fixed bugs do not outrank new changes.
            const latestFixSeq = Math.max(
              ...szzLinks.map((l) => l.fix_commit_seq),
            );
            const changesSinceFix = changesAfter(latestFixSeq);
            // Each later change is a fresh chance for the current regression, so the
            // evidence halves with the first one and keeps shrinking.
            const fixFade = 1 / (1 + changesSinceFix);
            const szzWeight =
              (0.4 * Math.min(1, szzLinks.length) +
                0.05 * Math.min(1, totalBlamedLines / 10)) *
              fixFade;
            score += szzWeight;

            const fixOids = szzLinks
              .map((l) => l.fix_commit_oid.slice(0, 8))
              .slice(0, 3)
              .join(", ");
            evidence.push({
              kind: "szz_link",
              weight: Number(szzWeight.toFixed(4)),
              detail:
                `SZZ blamed ${totalBlamedLines} line(s) changed in later fix commit(s): ${fixOids}` +
                (changesSinceFix > 0
                  ? ` (${changesSinceFix} change(s) to this symbol since the fix)`
                  : ""),
            });

            const minFixSeq = Math.min(
              ...szzLinks.map((l) => l.fix_commit_seq),
            );
            const distance = Math.max(1, minFixSeq - v.commit_seq);
            const proxWeight = (0.15 / (1 + Math.log1p(distance))) * fixFade;
            score += proxWeight;
            evidence.push({
              kind: "fix_proximity",
              weight: Number(proxWeight.toFixed(4)),
              detail: `${distance} commit(s) before fix commit`,
            });
          }

          const authorKey = v.author_email ?? v.author_name ?? "unknown";
          const authorChurn = authorCounts.get(authorKey) ?? 1;
          if (authorChurn >= 2 && score > 0) {
            const churnWeight = 0.1 * Math.min(1, authorChurn / 5);
            score += churnWeight;
            evidence.push({
              kind: "author_churn",
              weight: Number(churnWeight.toFixed(4)),
              detail: `Author touched this symbol ${authorChurn} time(s)`,
            });
          }

          if (partnerIds.size > 0 && score > 0) {
            const cochangedHits = partnersChangedAt(v.commit_seq);
            if (cochangedHits > 0) {
              const cochangeWeight = 0.1 * Math.min(1, cochangedHits / 3);
              score += cochangeWeight;
              evidence.push({
                kind: "cochange_spike",
                weight: Number(cochangeWeight.toFixed(4)),
                detail: `${cochangedHits} co-change partner symbol(s) also changed in this commit`,
              });
            }
          }

          if (score > 0 && evidence.length > 0) {
            candidates.push({
              commitOid: v.commit_oid,
              commitSeq: v.commit_seq,
              score: Number(score.toFixed(6)),
              evidence,
            });
          }
        }

        candidates.sort(
          (a, b) =>
            b.score - a.score ||
            b.commitSeq - a.commitSeq ||
            a.commitOid.localeCompare(b.commitOid),
        );

        for (let i = 0; i < candidates.length; i++) {
          const c = candidates[i];
          batchRows.push({
            symbolId: sym.id,
            commitOid: c.commitOid,
            commitSeq: c.commitSeq,
            score: c.score,
            rank: i + 1,
            evidenceJson: JSON.stringify(c.evidence),
          });
        }
      }

      for (const row of batchRows) {
        upsertSuspect.run(
          row.symbolId,
          row.commitOid,
          row.commitSeq,
          row.score,
          row.rank,
          row.evidenceJson,
        );
        suspectsWritten += 1;
      }
    }

    db.exec("DELETE FROM temp.suspects_dirty");
    setMeta.run("analysis_suspects_seq", String(maxSeq));
    setMeta.run("analysis_suspects_input_key", inputKey);
    // Same-file suspects are scored at query time with the same limit.
    setMeta.run(
      "analysis_suspects_large_commit_files",
      String(largeCommitFiles),
    );
  });
  // One transaction for the whole pass: rows are written per chunk of symbols (memory
  // stays bounded by the chunk), but readers see the change only at commit.
  run();

  return { symbolsProcessed, suspectsWritten, incremental };
}

/** @param {number} n */
const fade = (n) => 1 / (1 + Math.log1p(n));

/**
 * Retrieve ranked regression suspects for a symbol, each with its evidence and "suspect" label.
 * Commits that changed the symbol's file but not the symbol follow its own changes
 * (evidence `same_file_change`, `changeClass` null).
 * @param {import("better-sqlite3").Database} db
 * @param {number} symbolId
 * @param {{ sinceOid?: string, sinceSeq?: number, limit?: number, budget?: ReturnType<typeof createQueryBudget> }} [options]
 *   stops at the budget (`budget.exceeded` is then true) with the rows read so far.
 *   `sinceOid` is a full OID; one that is not an indexed commit throws (code `SINCE_NOT_INDEXED`).
 * @returns {{ symbolId: number, label: 'suspect', suspects: SuspectEntry[] }}
 */
export function getSuspectsForSymbol(db, symbolId, options = {}) {
  const limit = Math.min(options.limit ?? 20, 100);
  let sinceSeq = options.sinceSeq ?? 0;

  if (options.sinceOid) {
    const commitRow = /** @type {{ seq: number }|undefined} */ (
      db.prepare("SELECT seq FROM commits WHERE oid = ?").get(options.sinceOid)
    );
    // Dropping the filter would answer a different question than the one asked.
    if (!commitRow) {
      throw Object.assign(
        new Error(
          `Commit ${options.sinceOid} is not in the index: it may be newer than the last strata index run, predate history.since, or be on a branch first-parent history does not follow`,
        ),
        { code: "SINCE_NOT_INDEXED" },
      );
    }
    sinceSeq = Math.max(sinceSeq, commitRow.seq);
  }

  const budget = options.budget ?? createQueryBudget(Infinity);
  const rows =
    /** @type {{ rows: Array<{ symbol_id: number, commit_oid: string, commit_seq: number, score: number, rank: number, label: string, evidence_json: string, author_name: string|null, author_email: string|null, authored_at: number, message: string|null, change_class: string|null }>, partial: boolean }} */ (
      collectWithBudget(
        db.prepare(
          `
          SELECT s.symbol_id, s.commit_oid, s.commit_seq, s.score, s.rank, s.label, s.evidence_json,
                 c.author_name, c.author_email, c.authored_at, c.message,
                 sv.change_class
          FROM suspects s
          JOIN commits c ON c.oid = s.commit_oid
          LEFT JOIN symbol_versions sv ON sv.symbol_id = s.symbol_id AND sv.commit_seq = s.commit_seq
          WHERE s.symbol_id = ? AND s.commit_seq >= ?
          ORDER BY s.rank ASC, s.commit_seq DESC
          LIMIT ?
        `,
        ),
        [symbolId, sinceSeq, limit],
        { maxRows: limit, budget },
      )
    ).rows;

  /** @type {Array<Omit<SuspectEntry, "rank">>} */
  const entries = rows.map((row) => ({
    symbolId: row.symbol_id,
    commitOid: row.commit_oid,
    commitSeq: row.commit_seq,
    authorName: row.author_name,
    authorEmail: row.author_email,
    authoredAt: row.authored_at,
    message: row.message,
    changeClass: row.change_class,
    score: row.score,
    label: /** @type {'suspect'} */ ("suspect"),
    evidence: JSON.parse(row.evidence_json),
  }));
  entries.push(...sameFileSuspects(db, symbolId, sinceSeq, budget));
  // Same order as the stored ranks, which the symbol's own suspects keep.
  entries.sort(
    (a, b) =>
      b.score - a.score ||
      b.commitSeq - a.commitSeq ||
      a.commitOid.localeCompare(b.commitOid),
  );

  return {
    symbolId,
    label: "suspect",
    suspects: entries
      .slice(0, limit)
      .map((entry, idx) => ({ ...entry, rank: idx + 1 })),
  };
}

/**
 * The most recent commits that changed the symbol's current file but not the
 * symbol, since the symbol is in that file.
 * @param {import("better-sqlite3").Database} db
 * @param {number} symbolId
 * @param {number} sinceSeq
 * @param {ReturnType<typeof createQueryBudget>} budget
 * @returns {Array<Omit<SuspectEntry, "rank">>}
 */
function sameFileSuspects(db, symbolId, sinceSeq, budget) {
  const latest = /** @type {{ path: string }|undefined} */ (
    db
      .prepare(
        "SELECT path FROM symbol_versions WHERE symbol_id = ? ORDER BY commit_seq DESC, id DESC LIMIT 1",
      )
      .get(symbolId)
  );
  if (!latest) return [];
  const largeCommitFiles = Number(
    /** @type {{ value: string }|undefined} */ (
      db
        .prepare(
          "SELECT value FROM meta WHERE key = 'analysis_suspects_large_commit_files'",
        )
        .get()
    )?.value ?? DEFAULT_LARGE_COMMIT_FILES,
  );
  const found =
    /** @type {Array<{ oid: string, seq: number, author_name: string|null, author_email: string|null, authored_at: number, message: string|null, file_count: number }>} */ (
      collectWithBudget(
        db.prepare(`
          SELECT c.oid, c.seq, c.author_name, c.author_email, c.authored_at, c.message, c.file_count
          FROM file_changes fc
          JOIN commits c ON c.oid = fc.commit_oid
          WHERE fc.path = ?
            AND c.seq >= ?
            AND c.seq >= (SELECT MIN(commit_seq) FROM symbol_versions WHERE symbol_id = ? AND path = ?)
            AND fc.commit_oid NOT IN (SELECT commit_oid FROM symbol_versions WHERE symbol_id = ?)
          ORDER BY c.seq DESC
          LIMIT ?
        `),
        [
          latest.path,
          sinceSeq,
          symbolId,
          latest.path,
          symbolId,
          SAME_FILE_SUSPECTS,
        ],
        { maxRows: SAME_FILE_SUSPECTS, budget },
      ).rows
    );
  return found.map((c, later) => {
    const large = c.file_count > largeCommitFiles;
    const weight = Number(
      (
        SAME_FILE_WEIGHT *
        RECENCY_WEIGHT *
        fade(later) *
        (large ? LARGE_COMMIT_RECENCY : 1)
      ).toFixed(4),
    );
    return {
      symbolId,
      commitOid: c.oid,
      commitSeq: c.seq,
      authorName: c.author_name,
      authorEmail: c.author_email,
      authoredAt: c.authored_at,
      message: c.message,
      changeClass: null,
      score: weight,
      label: /** @type {'suspect'} */ ("suspect"),
      evidence: [
        {
          kind: /** @type {SuspectEvidence["kind"]} */ ("same_file_change"),
          weight,
          detail:
            `Changed ${latest.path} but not this symbol; ` +
            (later === 0
              ? "the most recent such commit"
              : `${later} later such commit(s)`) +
            (large
              ? ` (halved: the commit changed ${c.file_count} files, over the limit of ${largeCommitFiles})`
              : ""),
        },
      ],
    };
  });
}
