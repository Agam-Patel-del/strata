// @ts-check

import {
  collectWithBudget,
  createQueryBudget,
  runStepsSync,
} from "@strata/core";

/** Most symbol versions classified per page (and per transaction). */
const PAGE_ROWS = 5_000;

/**
 * @typedef {'add'|'format'|'signature'|'behavior'|'rename'|'move'|'refactor'|'delete'} ChangeClass
 */

/**
 * @typedef {object} VersionRow
 * @property {number} id
 * @property {number} symbol_id
 * @property {string} commit_oid
 * @property {number} commit_seq
 * @property {string} path
 * @property {string} qualified_name
 * @property {string} kind
 * @property {number} start_line
 * @property {number} end_line
 * @property {string} signature_hash
 * @property {string} body_hash
 * @property {string} normalized_hash
 * @property {string|null} [body_normalized_hash] NULL for versions indexed before
 *   migration 008
 * @property {string|null} [exact_token_hash] NULL before migration 009
 * @property {string|null} [alpha_hash] NULL before migration 009
 * @property {string|null} change_class
 */

/**
 * Version of the classification rules; a change reclassifies every version.
 *   2: a signature change that also changed the body is `behavior`; `signature`
 *      means only the signature changed (needs body_normalized_hash).
 *   3: identifier-only edits are no longer `format`: a changed reference
 *      (`a + b` -> `a + c`, `g()` -> `h()`) is `behavior`, a consistent rename of
 *      locals is `refactor` (needs exact_token_hash and alpha_hash).
 */
export const CLASSIFIER_VERSION = 3;

/**
 * @typedef {object} IncomingEdgeRow
 * @property {number|null} from_version
 * @property {number} to_version
 * @property {string} type
 * @property {number} score
 */

/**
 * Classify a symbol version deterministically from its hashes and incoming lineage edges.
 * @param {VersionRow} version
 * @param {IncomingEdgeRow[]} incomingEdges
 * @param {Map<number, VersionRow>} priorVersions
 * @returns {ChangeClass}
 */
export function classifySymbolVersion(version, incomingEdges, priorVersions) {
  if (incomingEdges.length === 0) {
    return "add";
  }

  for (const edge of incomingEdges) {
    if (edge.type === "split" || edge.type === "merged") {
      return "refactor";
    }
  }

  // Pick primary incoming edge deterministically
  const sortedEdges = [...incomingEdges].sort(
    (a, b) =>
      b.score - a.score || (a.from_version ?? 0) - (b.from_version ?? 0),
  );
  const primary = sortedEdges[0];
  if (primary.from_version === null) {
    return "add";
  }

  const prev = priorVersions.get(primary.from_version);
  if (!prev) {
    return "add";
  }

  const sameNormalized = version.normalized_hash === prev.normalized_hash;
  const sameSignature = version.signature_hash === prev.signature_hash;
  const sameBody = version.body_hash === prev.body_hash;

  if (sameNormalized) {
    // The normalized hash maps every identifier to one token; the identifier
    // hashes tell what changed among identifiers (unknown for older versions).
    const identifiersKnown =
      version.exact_token_hash != null && prev.exact_token_hash != null;
    const identifiersChanged =
      identifiersKnown && version.exact_token_hash !== prev.exact_token_hash;
    if (identifiersChanged && version.alpha_hash !== prev.alpha_hash) {
      return "behavior";
    }
    if (primary.type === "moved" || version.path !== prev.path) {
      return "move";
    }
    if (
      primary.type === "renamed" ||
      version.qualified_name !== prev.qualified_name
    ) {
      return "rename";
    }
    if (!sameSignature) {
      return "signature";
    }
    if (identifiersChanged) {
      // Locals or parameters renamed consistently: same structure and references.
      return "refactor";
    }
    if (!sameBody) {
      return "format";
    }
    return "format";
  }

  if (!sameSignature && primary.type === "modified" && primary.score >= 0.75) {
    // A changed signature with a changed body is a behavior change that also
    // changed the signature; `signature` is kept for the signature alone.
    const bodyKnown =
      version.body_normalized_hash != null && prev.body_normalized_hash != null;
    if (
      bodyKnown &&
      version.body_normalized_hash !== prev.body_normalized_hash
    ) {
      return "behavior";
    }
    return "signature";
  }
  if (primary.type === "moved" && primary.score >= 0.85) {
    return "move";
  }
  if (primary.type === "renamed" && primary.score >= 0.85) {
    return "rename";
  }

  const prevLines = prev.end_line - prev.start_line;
  const curLines = version.end_line - version.start_line;
  if (primary.score < 0.75 && Math.abs(curLines - prevLines) >= 10) {
    return "refactor";
  }

  return "behavior";
}

/**
 * Classify symbol_versions in seq order with checkpointed batches.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number, pageRows?: number }} [options]
 * @returns {{ versionsClassified: number, countsByClass: Record<string, number>, lastSeq: number }}
 */
export function classifyChanges(db, config, options = {}) {
  return runStepsSync(classifyChangesSteps(db, config, options));
}

/**
 * `classifyChanges` as a generator that yields after each committed chunk.
 * @param {import("better-sqlite3").Database} db
 * @param {import("@strata/core/config").StrataConfig} config
 * @param {{ rebuild?: boolean, stopAfterSeq?: number, pageRows?: number }} [options]
 * @returns {Generator<void, { versionsClassified: number, countsByClass: Record<string, number>, lastSeq: number }, void>}
 */
export function* classifyChangesSteps(db, config, options = {}) {
  const getMeta = db.prepare("SELECT value FROM meta WHERE key = ?");
  const setMeta = db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  );

  const storedVersion = /** @type {{ value: string }|undefined} */ (
    getMeta.get("analysis_classify_version")
  )?.value;
  // Rules changed since these versions were classified (or they predate the
  // version key): classify them again.
  const rulesChanged = storedVersion !== String(CLASSIFIER_VERSION);
  if (options.rebuild || rulesChanged) {
    db.transaction(() => {
      db.prepare("UPDATE symbol_versions SET change_class = NULL").run();
      db.prepare(
        "DELETE FROM meta WHERE key = 'analysis_classify_last_seq'",
      ).run();
    })();
  }
  setMeta.run("analysis_classify_version", String(CLASSIFIER_VERSION));

  const lastSeqRow = /** @type {{ value: string }|undefined} */ (
    getMeta.get("analysis_classify_last_seq")
  );
  let lastSeq = lastSeqRow ? Number.parseInt(lastSeqRow.value, 10) : 0;
  const stopAfterSeq = options.stopAfterSeq ?? null;
  const pageRows = options.pageRows ?? PAGE_ROWS;

  // The last commit this run covers; versions are read up to it.
  const targetSeq = /** @type {{ seq: number|null }} */ (
    db
      .prepare(
        "SELECT MAX(seq) AS seq FROM commits WHERE ? IS NULL OR seq <= ?",
      )
      .get(stopAfterSeq, stopAfterSeq)
  ).seq;

  // Versions are read in pages of at most `pageRows`, keyed by (commit_seq, id),
  // so one commit with many changed symbols does not load an unbounded chunk.
  const selectVersionPage = db.prepare(`
    SELECT id, symbol_id, commit_oid, commit_seq, path, qualified_name, kind,
           start_line, end_line, signature_hash, body_hash, normalized_hash,
           body_normalized_hash, exact_token_hash, alpha_hash, change_class
    FROM symbol_versions
    WHERE (commit_seq, id) > (?, ?) AND commit_seq <= ?
    ORDER BY commit_seq ASC, id ASC
    LIMIT ?
  `);
  const selectIncomingEdges = db.prepare(`
    SELECT e.from_version, e.to_version, e.type, e.score
    FROM json_each(?) AS j
    JOIN lineage_edges e ON e.to_version = j.value
    ORDER BY e.to_version ASC, e.from_version ASC, e.type ASC
  `);
  const selectVersionsById = db.prepare(`
    SELECT p.id, p.symbol_id, p.commit_oid, p.commit_seq, p.path, p.qualified_name, p.kind,
           p.start_line, p.end_line, p.signature_hash, p.body_hash, p.normalized_hash,
           p.body_normalized_hash, p.exact_token_hash, p.alpha_hash, p.change_class
    FROM json_each(?) AS j
    JOIN symbol_versions p ON p.id = j.value
  `);
  const updateClass = db.prepare(
    "UPDATE symbol_versions SET change_class = ? WHERE id = ?",
  );

  let versionsClassified = 0;
  /** @type {Record<string, number>} */
  const countsByClass = {};
  let cursorSeq = lastSeq;
  let cursorId = Number.MAX_SAFE_INTEGER;

  while (targetSeq !== null && lastSeq < targetSeq) {
    const versions = /** @type {VersionRow[]} */ (
      selectVersionPage.all(cursorSeq, cursorId, targetSeq, pageRows)
    );
    const complete = versions.length < pageRows;

    const ids = versions.map((v) => v.id);
    const edges = /** @type {IncomingEdgeRow[]} */ (
      ids.length === 0 ? [] : selectIncomingEdges.all(JSON.stringify(ids))
    );
    /** @type {Map<number, IncomingEdgeRow[]>} */
    const edgesByTo = new Map();
    /** @type {Set<number>} */
    const priorIds = new Set();
    for (const edge of edges) {
      let list = edgesByTo.get(edge.to_version);
      if (!list) {
        list = [];
        edgesByTo.set(edge.to_version, list);
      }
      list.push(edge);
      if (edge.from_version !== null) priorIds.add(edge.from_version);
    }
    /** @type {Map<number, VersionRow>} */
    const priorMap = new Map();
    if (priorIds.size > 0) {
      for (const pv of /** @type {VersionRow[]} */ (
        selectVersionsById.all(JSON.stringify([...priorIds]))
      )) {
        priorMap.set(pv.id, pv);
      }
    }

    // A full page may end inside a commit: the checkpoint covers only commits
    // before the page's last one, and a resumed run classifies that commit again
    // (the same classes, written again).
    const last = versions[versions.length - 1];
    const checkpointSeq = complete
      ? targetSeq
      : Math.max(lastSeq, last.commit_seq - 1);

    db.transaction(() => {
      for (const v of versions) {
        const cls = classifySymbolVersion(
          v,
          edgesByTo.get(v.id) ?? [],
          priorMap,
        );
        updateClass.run(cls, v.id);
        countsByClass[cls] = (countsByClass[cls] ?? 0) + 1;
      }
      lastSeq = checkpointSeq;
      setMeta.run("analysis_classify_last_seq", String(lastSeq));
    })();

    versionsClassified += versions.length;
    if (last) {
      cursorSeq = last.commit_seq;
      cursorId = last.id;
    }
    yield;
  }

  return { versionsClassified, countsByClass, lastSeq };
}

/** Most versions and deleted symbols a commit summary lists. */
export const COMMIT_SUMMARY_MAX_ITEMS = 1_000;

/**
 * Summarize symbol changes (including deletions) for a specific commit. `byClass`
 * counts every change; the two lists hold at most `maxItems` entries each and stop
 * at `budget`. `truncated` is true when either list is incomplete; the totals give
 * the full counts.
 * @param {import("better-sqlite3").Database} db
 * @param {string} commitOid
 * @param {{ maxItems?: number, budget?: ReturnType<typeof createQueryBudget> }} [options]
 */
export function getCommitChangeSummary(db, commitOid, options = {}) {
  const commit = /** @type {{ oid: string, seq: number }|undefined} */ (
    db.prepare("SELECT oid, seq FROM commits WHERE oid = ?").get(commitOid)
  );
  if (!commit) return null;
  const maxItems = Math.max(
    0,
    Math.min(
      options.maxItems ?? COMMIT_SUMMARY_MAX_ITEMS,
      COMMIT_SUMMARY_MAX_ITEMS,
    ),
  );
  const budget = options.budget ?? createQueryBudget(Infinity);

  // Counts over the commit's index range (idx_sv_commit, idx_symbols_last_commit).
  const classRows =
    /** @type {Array<{ change_class: string|null, n: number }>} */ (
      db
        .prepare(
          `
          SELECT change_class, COUNT(*) AS n
          FROM symbol_versions
          WHERE commit_seq = ?
          GROUP BY change_class
        `,
        )
        .all(commit.seq)
    );
  const deletedTotal = /** @type {{ n: number }} */ (
    db
      .prepare("SELECT COUNT(*) AS n FROM symbols WHERE last_commit_seq = ?")
      .get(commit.seq)
  ).n;

  /** @type {Record<string, number>} */
  const byClass = {};
  let versionsTotal = 0;
  for (const row of classRows) {
    const cls = row.change_class ?? "unknown";
    byClass[cls] = (byClass[cls] ?? 0) + row.n;
    versionsTotal += row.n;
  }
  if (deletedTotal > 0) {
    byClass.delete = deletedTotal;
  }

  const versions =
    /** @type {{ rows: Array<{ id: number, symbol_id: number, path: string, qualified_name: string, kind: string, change_class: string|null }>, partial: boolean }} */ (
      collectWithBudget(
        db.prepare(
          `
          SELECT id, symbol_id, path, qualified_name, kind, change_class
          FROM symbol_versions
          WHERE commit_seq = ?
          ORDER BY path ASC, start_line ASC, id ASC
          LIMIT ?
        `,
        ),
        [commit.seq, maxItems],
        { maxRows: maxItems, budget },
      )
    ).rows;

  const deleted =
    /** @type {{ rows: Array<{ id: number, kind: string, first_commit_seq: number, last_commit_seq: number }>, partial: boolean }} */ (
      collectWithBudget(
        db.prepare(
          `
          SELECT id, kind, first_commit_seq, last_commit_seq
          FROM symbols
          WHERE last_commit_seq = ?
          ORDER BY id ASC
          LIMIT ?
        `,
        ),
        [commit.seq, maxItems],
        { maxRows: maxItems, budget },
      )
    ).rows;

  return {
    commitOid: commit.oid,
    commitSeq: commit.seq,
    byClass,
    versions,
    versionsTotal,
    deletedTotal,
    truncated: versions.length < versionsTotal || deleted.length < deletedTotal,
    deletedSymbols: deleted.map((d) => ({
      symbolId: d.id,
      kind: d.kind,
      firstCommitSeq: d.first_commit_seq,
      lastCommitSeq: d.last_commit_seq,
      changeClass: /** @type {const} */ ("delete"),
    })),
  };
}
