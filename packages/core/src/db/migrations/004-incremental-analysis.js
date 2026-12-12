// @ts-check

/**
 * - Index SZZ links by fix commit, for finding links added since the last suspects pass.
 * - Store co-change decayed support as a log2 sum against a fixed anchor
 *   (`decayed_log2`) instead of a linear sum against the first run's newest commit,
 *   which made results depend on how indexing was split across runs. Existing co-change
 *   data is cleared and re-mined by the next `analyze` pass.
 * @param {import("better-sqlite3").Database} db
 */
export function up(db) {
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_szz_fix_seq ON szz_links(fix_commit_seq);

    DELETE FROM cochange;
    DELETE FROM cochange_counts;
    DELETE FROM cochange_pairs;
    ALTER TABLE cochange_pairs RENAME COLUMN decayed_support TO decayed_log2;
    DELETE FROM meta WHERE key IN (
      'analysis_cochange_last_seq',
      'analysis_cochange_config_hash',
      'analysis_cochange_ref_ts',
      'analysis_suspects_seq'
    );
  `);
}
