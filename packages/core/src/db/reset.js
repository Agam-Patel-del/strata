// @ts-check

/**
 * Meta keys written by the lineage builder and the analysis passes. Clearing them
 * makes every derived stage start again from `seq` 0 on its next run.
 */
const DERIVED_META_KEY_PATTERNS = ["lineage\\_%", "analysis\\_%"];

/** Meta keys written by Git history extraction. */
const HISTORY_META_KEYS = [
  "last_indexed_oid",
  "head_oid",
  "config_hash",
  "is_shallow",
  "repo_path",
  "history_config",
  "symbols_last_seq",
  "imports_last_seq",
  "imports_graph_key",
];

/**
 * Delete everything derived from `symbol_versions` and `symbols`: lineage edges and
 * state, analysis outputs (classification checkpoint, co-change, SZZ, suspects), and
 * their issues and checkpoints. Analysis rows reference symbol IDs, so they must be
 * cleared together with lineage or foreign keys and stale IDs break the next run.
 * The parse cache (`blob_symbols`) and Git history tables are kept.
 * Runs in one transaction.
 * @param {import("better-sqlite3").Database} db
 */
export function resetDerivedData(db) {
  db.transaction(() => {
    db.prepare("DELETE FROM suspects").run();
    db.prepare("DELETE FROM szz_links").run();
    db.prepare("DELETE FROM cochange").run();
    db.prepare("DELETE FROM cochange_pairs").run();
    db.prepare("DELETE FROM cochange_counts").run();
    db.prepare("DELETE FROM files").run();
    db.prepare("DELETE FROM lineage_edges").run();
    db.prepare("DELETE FROM lineage_state").run();
    db.prepare("DELETE FROM symbol_versions").run();
    db.prepare("DELETE FROM symbols").run();
    db.prepare(
      "DELETE FROM index_issues WHERE stage IN ('lineage', 'analysis')",
    ).run();
    const deleteMeta = db.prepare(
      "DELETE FROM meta WHERE key LIKE ? ESCAPE '\\'",
    );
    for (const pattern of DERIVED_META_KEY_PATTERNS) deleteMeta.run(pattern);
  })();
}

/**
 * Drop the indexed Git history (commits, parents, file changes) and everything
 * derived from it, so the next `indexRepository` run starts from scratch. Used by
 * `strata index --reindex`, e.g. after a force-push or rebase.
 * The content-keyed parse cache is kept, so re-indexing does not re-parse blobs.
 * Symbol-index issues describe blobs, not commits: they are kept with their commit
 * reference cleared, because lineage still reads them to explain skipped blobs.
 * Runs in one transaction.
 * @param {import("better-sqlite3").Database} db
 */
export function resetHistoryIndex(db) {
  db.transaction(() => {
    resetDerivedData(db);
    db.prepare(
      "UPDATE index_issues SET commit_oid = NULL WHERE stage = 'symbol-index'",
    ).run();
    db.prepare("DELETE FROM index_issues WHERE stage <> 'symbol-index'").run();
    db.prepare("DELETE FROM import_edges").run();
    db.prepare("DELETE FROM file_changes").run();
    db.prepare("DELETE FROM commit_parents").run();
    db.prepare("DELETE FROM commits").run();
    const deleteMeta = db.prepare("DELETE FROM meta WHERE key = ?");
    for (const key of HISTORY_META_KEYS) deleteMeta.run(key);
  })();
}
