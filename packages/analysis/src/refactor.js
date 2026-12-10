// @ts-check

import { getSymbolHistory } from "@strata/lineage";

const REFACTOR_EDGE_TYPES = new Set(["renamed", "moved", "split", "merged"]);
const REFACTOR_CLASSES = new Set(["rename", "move", "refactor"]);

/**
 * @typedef {object} RefactorEvidence
 * @property {'lineage_edge'|'structural_scope'} kind
 * @property {string} detail
 */

/**
 * @typedef {object} RefactorAttributionEntry
 * @property {string} commitOid
 * @property {number} commitSeq
 * @property {string|null} authorName
 * @property {number} authoredAt
 * @property {string|null} message
 * @property {number} impactScore
 * @property {number} linesMoved
 * @property {number} symbolsTouched
 * @property {number} refactorEdgeCount
 * @property {number} filesTouched
 * @property {string[]} edgeTypes
 * @property {RefactorEvidence[]} evidence
 */

/**
 * Walk a symbol's lineage and rank commits that carry rename/move/split/merge or refactor changes
 * by how much structure changed (lines moved, symbols touched).
 * @param {import("better-sqlite3").Database} db
 * @param {number} symbolId
 * @param {{ limit?: number, maxDepth?: number }} [options]
 * @returns {RefactorAttributionEntry[]}
 */
export function getRefactorAttribution(db, symbolId, options = {}) {
  const limit = Math.min(options.limit ?? 50, 200);
  const history = getSymbolHistory(db, symbolId, {
    maxDepth: options.maxDepth ?? 100,
    limit: 500,
  });
  if (!history) return [];

  /** @type {Set<number>} */
  const candidateSeqs = new Set();
  /** @type {Map<number, Array<{ type: string, score: number, reason: string }>>} */
  const edgesBySeq = new Map();

  for (const v of history.versions) {
    if (v.change_class && REFACTOR_CLASSES.has(v.change_class)) {
      candidateSeqs.add(v.commit_seq);
    }
  }

  const selectVersionSeq = db.prepare(
    "SELECT commit_seq FROM symbol_versions WHERE id = ?",
  );

  for (const edge of history.edges) {
    if (!REFACTOR_EDGE_TYPES.has(edge.type)) continue;
    const toRow = /** @type {{ commit_seq: number }|undefined} */ (
      selectVersionSeq.get(edge.to_version)
    );
    if (!toRow) continue;
    candidateSeqs.add(toRow.commit_seq);
    let list = edgesBySeq.get(toRow.commit_seq);
    if (!list) {
      list = [];
      edgesBySeq.set(toRow.commit_seq, list);
    }
    list.push({ type: edge.type, score: edge.score, reason: edge.reason });
  }

  if (candidateSeqs.size === 0) return [];

  const selectCommit = db.prepare(
    "SELECT oid, seq, author_name, authored_at, message, file_count FROM commits WHERE seq = ?",
  );
  const selectSymbolCount = db.prepare(
    "SELECT COUNT(DISTINCT symbol_id) AS count FROM symbol_versions WHERE commit_seq = ?",
  );
  const selectRefactorEdgesInCommit = db.prepare(`
    SELECT DISTINCT sv.id AS version_id, sv.start_line, sv.end_line, e.type
    FROM symbol_versions sv
    JOIN lineage_edges e ON e.to_version = sv.id
    WHERE sv.commit_seq = ? AND e.type IN ('renamed', 'moved', 'split', 'merged')
  `);
  const selectCommitRefactorVersions = db.prepare(`
    SELECT id, start_line, end_line, change_class
    FROM symbol_versions
    WHERE commit_seq = ? AND change_class IN ('rename', 'move', 'refactor')
  `);

  /** @type {RefactorAttributionEntry[]} */
  const results = [];

  for (const seq of candidateSeqs) {
    const commit =
      /** @type {{ oid: string, seq: number, author_name: string|null, authored_at: number, message: string|null, file_count: number }|undefined} */ (
        selectCommit.get(seq)
      );
    if (!commit) continue;

    const symbolsTouched = /** @type {{ count: number }} */ (
      selectSymbolCount.get(seq)
    ).count;

    const edgeRows =
      /** @type {Array<{ version_id: number, start_line: number, end_line: number, type: string }>} */ (
        selectRefactorEdgesInCommit.all(seq)
      );

    /** @type {Map<number, number>} */
    const movedVersionLines = new Map();
    /** @type {Set<string>} */
    const edgeTypes = new Set();
    let hasSplitOrMerge = false;

    for (const row of edgeRows) {
      edgeTypes.add(row.type);
      if (row.type === "split" || row.type === "merged") {
        hasSplitOrMerge = true;
      }
      const span = Math.max(1, row.end_line - row.start_line + 1);
      movedVersionLines.set(row.version_id, span);
    }

    if (movedVersionLines.size === 0) {
      const classRows =
        /** @type {Array<{ id: number, start_line: number, end_line: number, change_class: string }>} */ (
          selectCommitRefactorVersions.all(seq)
        );
      for (const row of classRows) {
        const span = Math.max(1, row.end_line - row.start_line + 1);
        movedVersionLines.set(row.id, span);
      }
    }

    let linesMoved = 0;
    for (const span of movedVersionLines.values()) {
      linesMoved += span;
    }

    const refactorEdgeCount = Math.max(
      edgeRows.length,
      (edgesBySeq.get(seq) ?? []).length,
    );
    const impactScore =
      linesMoved +
      refactorEdgeCount * 10 +
      symbolsTouched * 2 +
      (hasSplitOrMerge ? 25 : 0);

    /** @type {RefactorEvidence[]} */
    const evidence = [];
    for (const e of edgesBySeq.get(seq) ?? []) {
      evidence.push({
        kind: "lineage_edge",
        detail: `${e.type} (score ${e.score.toFixed(2)}): ${e.reason}`,
      });
    }
    evidence.push({
      kind: "structural_scope",
      detail: `moved/reshaped ${linesMoved} line(s) across ${symbolsTouched} symbol(s) in ${commit.file_count} file(s)`,
    });

    results.push({
      commitOid: commit.oid,
      commitSeq: commit.seq,
      authorName: commit.author_name,
      authoredAt: commit.authored_at,
      message: commit.message,
      impactScore,
      linesMoved,
      symbolsTouched,
      refactorEdgeCount,
      filesTouched: commit.file_count,
      edgeTypes: [...edgeTypes].sort(),
      evidence,
    });
  }

  results.sort(
    (a, b) =>
      b.impactScore - a.impactScore ||
      b.commitSeq - a.commitSeq ||
      a.commitOid.localeCompare(b.commitOid),
  );

  return results.slice(0, limit);
}
