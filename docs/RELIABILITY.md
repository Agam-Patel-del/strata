# Strata Reliability & Degradation Policy

This document describes Strata's failure isolation, bounded-resource guarantees, resume paths, and measured scale benchmarks.

## Degradation Order

When limits or faults are encountered, Strata degrades in strict order and always records an `index_issues` row (never silently producing complete-looking results):

1. **Skip file / blob**: oversized blobs (`> maxBlobBytes`), binary blobs (NUL in first 8 KiB), LFS pointers, missing/corrupt Git objects (`missing_blob`), and parse timeouts (`parse_timeout`) are recorded in `index_issues` and skipped.
2. **Skip commit symbol indexing**: commits exceeding `maxFilesPerCommitForSymbols` (default 300) store commit and file-change metadata with `skipped_reason = 'too_many_files'` and are excluded from symbol parsing and co-change.
3. **Reduce lineage to Tiers 1 & 2**: files exceeding `maxCandidatePairsPerFile` (default 200,000) fall back to exact identity and identical-body matching and record a `lineage` issue.
4. **Abort with resumable error**: if V8 heap remains above 80% of its limit after flushing batches and recycling workers (`ResumablePipelineError: MEMORY_PRESSURE`) or a stage stalls past its heartbeat timeout (`STAGE_STUCK`), the run aborts cleanly with the last committed batch checkpoint intact.

## Failure Matrix

| Failure / Hazard                    | Detection                                | Recorded Issue / Behavior                                             | Resume / Recovery                               |
| ----------------------------------- | ---------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------- |
| Corrupt or missing blob             | `git cat-file --batch` reports `missing` | `index_issues` (`blob_read_failed`), `blob_symbols.status = 'failed'` | Skipped on subsequent runs via cache            |
| Parse timeout / malformed syntax    | Worker timeout or tree-sitter error      | `parse_timeout` or `partial` symbols kept                             | Cached by `(blob_oid, extractor_version)`       |
| Invalid UTF-8 bytes                 | `TextDecoder("utf-8", { fatal: false })` | Decoded with U+FFFD replacement                                       | Non-fatal                                       |
| Git process hang / error            | Inactivity timer + `close` exit code     | Structured error with stderr tail                                     | Re-run resumes from `last_indexed_oid`          |
| History rewrite (rebase/force-push) | `git merge-base --is-ancestor` fails     | Clear error requiring `--reindex`                                     | Run `strata index --reindex`                    |
| `SIGINT` / `SIGTERM`                | `createSignalCoordinator`                | Drains in-flight work, flushes batch, writes checkpoint               | Re-run `strata index` continues from checkpoint |

## Measured Benchmark (`bench/run.js`)

Measured on a 1,500-commit synthetic repository (3,000 file changes, full history + symbols + lineage + analysis):

- **Full index throughput**: 158.6 commits/sec (8,826.9 ms for 1,400 commits)
- **Incremental index (100 commits)**: 677.5 ms (target: < 10,000 ms)
- **Peak RSS**: 794.34 MiB (target: < 2,048 MiB)
- **DB size**: 9,208 KiB
- **Symbol history query**: p50 = 35.24 ms, p95 = 35.76 ms (target: < 200 ms)
- **Co-change query**: p50 = 0.24 ms, p95 = 0.28 ms (target: < 300 ms)
