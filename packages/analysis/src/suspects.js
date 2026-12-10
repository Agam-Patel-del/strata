// @ts-check

const SYMBOL_CHUNK_SIZE = 500;
const MAX_BATCH_ROWS = 50_000;

/**
 * @typedef {object} SuspectEvidence
 * @property {'behavior_change'|'signature_change'|'szz_link'|'fix_proximity'|'author_churn'|'cochange_spike'} kind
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
 * Compute and persist ranked regression suspects per symbol with evidence items.
 * All results are labeled "suspect", never "cause".
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} _config
 * @param {{ rebuild?: boolean }} [options]
 * @returns {{ symbolsProcessed: number, suspectsWritten: number }}
 */
export function computeSuspects(db, _config, options = {}) {
  if (options.rebuild ?? true) {
    db.prepare("DELETE FROM suspects").run();
  }

  const selectSymbols = db.prepare(
    "SELECT id FROM symbols WHERE id > ? ORDER BY id ASC LIMIT ?",
  );
  const selectSymbolVersions = db.prepare(`
    SELECT sv.commit_oid, sv.commit_seq, sv.path, sv.change_class,
           c.author_name, c.author_email, c.authored_at, c.message
    FROM symbol_versions sv
    JOIN commits c ON c.oid = sv.commit_oid
    WHERE sv.symbol_id = ?
    ORDER BY sv.commit_seq ASC
  `);
  const selectSzzForSymbol = db.prepare(`
    SELECT fix_commit_oid, fix_commit_seq, suspect_commit_oid, suspect_commit_seq,
           symbol_id, path, blamed_lines, evidence_json
    FROM szz_links
    WHERE symbol_id = ?
    ORDER BY suspect_commit_seq ASC, fix_commit_seq ASC
  `);
  const selectSzzByPath = db.prepare(`
    SELECT fix_commit_oid, fix_commit_seq, suspect_commit_oid, suspect_commit_seq,
           symbol_id, path, blamed_lines, evidence_json
    FROM szz_links
    WHERE symbol_id IS NULL AND suspect_commit_oid = ? AND path = ?
  `);
  const selectCochangedPartners = db.prepare(`
    SELECT CASE WHEN a = ? THEN b ELSE a END AS partner_id
    FROM cochange
    WHERE level = 'symbol' AND (a = ? OR b = ?)
    ORDER BY weight DESC
    LIMIT 25
  `);
  const selectCommitSymbols = db.prepare(
    "SELECT DISTINCT symbol_id FROM symbol_versions WHERE commit_seq = ?",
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

      const versions =
        /** @type {Array<{ commit_oid: string, commit_seq: number, path: string, change_class: string|null, author_name: string|null, author_email: string|null, authored_at: number, message: string|null }>} */ (
          selectSymbolVersions.all(sym.id)
        );
      if (versions.length === 0) continue;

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

      /** @type {Array<{ commitOid: string, commitSeq: number, score: number, evidence: SuspectEvidence[] }>} */
      const candidates = [];

      for (const v of versions) {
        const cls = v.change_class ?? "add";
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
          if (cls === "behavior") {
            evidence.push({
              kind: "behavior_change",
              weight: classWeight,
              detail:
                "Commit modified symbol behavior (normalized AST changed)",
            });
          } else if (cls === "signature") {
            evidence.push({
              kind: "signature_change",
              weight: classWeight,
              detail: "Commit modified symbol signature",
            });
          }
        }

        if (szzLinks.length > 0) {
          const totalBlamedLines = szzLinks.reduce(
            (sum, l) => sum + l.blamed_lines,
            0,
          );
          const szzWeight =
            0.4 * Math.min(1, szzLinks.length) +
            0.05 * Math.min(1, totalBlamedLines / 10);
          score += szzWeight;

          const fixOids = szzLinks
            .map((l) => l.fix_commit_oid.slice(0, 8))
            .slice(0, 3)
            .join(", ");
          evidence.push({
            kind: "szz_link",
            weight: Number(szzWeight.toFixed(4)),
            detail: `SZZ blamed ${totalBlamedLines} line(s) changed in later fix commit(s): ${fixOids}`,
          });

          const minFixSeq = Math.min(...szzLinks.map((l) => l.fix_commit_seq));
          const distance = Math.max(1, minFixSeq - v.commit_seq);
          const proxWeight = 0.15 / (1 + Math.log1p(distance));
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
          const commitSyms = /** @type {Array<{ symbol_id: number }>} */ (
            selectCommitSymbols.all(v.commit_seq)
          );
          let cochangedHits = 0;
          for (const cs of commitSyms) {
            if (cs.symbol_id !== sym.id && partnerIds.has(cs.symbol_id)) {
              cochangedHits += 1;
            }
          }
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

    if (batchRows.length > 0) {
      db.transaction(() => {
        for (let i = 0; i < batchRows.length; i += MAX_BATCH_ROWS) {
          const slice = batchRows.slice(i, i + MAX_BATCH_ROWS);
          for (const row of slice) {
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
      })();
    }
  }

  return { symbolsProcessed, suspectsWritten };
}

/**
 * Retrieve ranked regression suspects for a symbol, each with its evidence and "suspect" label.
 * @param {import("better-sqlite3").Database} db
 * @param {number} symbolId
 * @param {{ sinceOid?: string, sinceSeq?: number, limit?: number }} [options]
 * @returns {{ symbolId: number, label: 'suspect', suspects: SuspectEntry[] }}
 */
export function getSuspectsForSymbol(db, symbolId, options = {}) {
  const limit = Math.min(options.limit ?? 20, 100);
  let sinceSeq = options.sinceSeq ?? 0;

  if (options.sinceOid) {
    const commitRow = /** @type {{ seq: number }|undefined} */ (
      db.prepare("SELECT seq FROM commits WHERE oid = ?").get(options.sinceOid)
    );
    if (commitRow) {
      sinceSeq = Math.max(sinceSeq, commitRow.seq);
    }
  }

  const rows =
    /** @type {Array<{ symbol_id: number, commit_oid: string, commit_seq: number, score: number, rank: number, label: string, evidence_json: string, author_name: string|null, author_email: string|null, authored_at: number, message: string|null, change_class: string|null }>} */ (
      db
        .prepare(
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
        )
        .all(symbolId, sinceSeq, limit)
    );

  return {
    symbolId,
    label: "suspect",
    suspects: rows.map((row, idx) => ({
      symbolId: row.symbol_id,
      commitOid: row.commit_oid,
      commitSeq: row.commit_seq,
      authorName: row.author_name,
      authorEmail: row.author_email,
      authoredAt: row.authored_at,
      message: row.message,
      changeClass: row.change_class,
      score: row.score,
      rank: sinceSeq > 0 ? idx + 1 : row.rank,
      label: "suspect",
      evidence: JSON.parse(row.evidence_json),
    })),
  };
}
