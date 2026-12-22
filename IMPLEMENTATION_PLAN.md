# Strata Implementation Plan

This plan turns the product and engineering requirements in `STRATA.md` (kept out of version control) into reviewable delivery stages. Keep each change set focused on one stage or a clearly bounded slice of it. A stage is complete only when its exit checks pass; do not move downstream by treating missing evidence or degraded output as success.

## Stage 1 — Project foundation and data contracts

**Status: Complete**

**Build:** Establish the pnpm workspace and package boundaries, JavaScript/ESM and JSDoc checking, shared configuration, logging, test/lint conventions, SQLite connection setup, initial schema and migration runner.

**Review together:** Workspace/package manifests, config validation and defaults, database schema/migrations, and a minimal vertical test proving a configured database can be opened and migrated.

**Exit check:** Dependency direction matches STRATA.md; migrations are repeatable and versioned; baseline checks run; no later stage depends on undocumented setup.

**Verification:** `pnpm run check` passes (JSDoc typecheck, ESLint, Prettier, and Vitest). The foundation test verifies config defaults/rejection, schema creation, foreign keys, and idempotent migration application.

## Stage 2 — Git history extraction and resumable storage (M1)

**Status: Implemented; M1's 500 MB target is a known limit**

**Build:** Stream NUL-delimited Git output through `spawn`, parse commits and file changes incrementally, persist in batches, checkpoint progress, and handle root/merge/shallow history, unusual paths, timeouts, and Git failures.

**Review together:** Git process lifecycle and parser, commit/file-change persistence, issue recording, checkpoint/resume behavior, and deterministic fixture repositories.

**Exit check:** Fixture coverage includes unusual filenames and merges; interrupted and uninterrupted runs produce equivalent index data; a representative large-repository run measures memory use against the M1 target.

**Verification:** `pnpm run check` passes JSDoc typecheck, ESLint, Prettier, and Vitest. Real temporary-repository tests cover rename detection, newline-containing filenames, incremental indexing, file-limit skipping, and history-rewrite detection. Property tests (fast-check) check that arbitrary byte streams never crash the parser and that generated commits are stored exactly at any chunk boundary. M1's React target (under 500 MB RSS) is **not met**: `pnpm bench:real` measured 1,564 MB on React, then 1,131 MB after the parse-worker work (Stage 3). The symbol pass now stays under `limits.memoryBudgetMb` (default 1024; React peaked at 999 MB there); the remaining peak is in later stages. One parse worker alone needs 350-600 MB of process RSS (V8 and allocator overhead that freed workers do not return), so 500 MB is not reachable with in-process workers. **Known limit (2026-12-15):** M1's 500 MB on React is not pursued. History extraction alone stays far below it (the history pass streams `git log` into batched transactions), but the same `strata index` process then runs the symbol pass, and one in-process parse worker needs 350-600 MB of RSS on its own; meeting 500 MB for the whole run would need parse workers in child processes, a redesign of the worker pool and its memory budget. The limit that holds is the 2 GB peak RSS target, met on every benchmarked repository (React 1,381 MB full).

## Stage 3 — Symbol extraction and blob cache (M2)

**Status: Implemented; memory acceptance pending**

**Build:** Add the long-lived `git cat-file --batch` reader, supported-file and size checks, TypeScript/JavaScript extraction using WASM tree-sitter, worker isolation/timeouts, hashes and similarity sketches, and the versioned blob-symbol cache.

**Review together:** Blob protocol and stream bounds, extractor output contract, worker cleanup/recycling, cache invalidation, and per-input failure recording.

**Exit check:** Extraction tests cover supported symbol forms and malformed/oversized/binary inputs; repeated indexing reuses cached results; a scale run checks worker/WASM memory behavior.

**Verification:** `pnpm run check` passes. Workers have a heap cap (`limits.parseWorkerHeapMb`, default 512); an overflow is recorded as `worker_out_of_memory`. `.ts` files use the TypeScript grammar, other JS/TS files the TSX grammar; interfaces, type aliases, enums and namespaces are symbols. A temporary 50,000-blob run parsed all blobs with no failures or partial results; the second run parsed zero blobs. Sampled process RSS was 64.3 MiB at start, 929.5 MiB peak, and 529.2 MiB at completion. Workers were recycled every 5,000 parses, but the process-wide RSS measurement does not isolate WASM memory, so the no-WASM-growth acceptance criterion remains unconfirmed.

Worker memory (Phase F): each worker's young generation is capped at 16 MB (V8 gave it 64 MB); symbol token streams are slices of one leaf list per file instead of four subtree walks per symbol (extraction about 2x faster, worker heap about halved, output byte-identical on 26,851 real blobs, so `EXTRACTOR_VERSION` is unchanged); workers receive transferred blob bytes and return compressed cache rows; and the pool is sized to `limits.memoryBudgetMb` (starts at what fits at 200 MB per worker, grows while measured RSS leaves room). A probe of a single worker on 3,000 React blobs kept WASM memory at its initial 32 MB (largest blob 322 KB). Peak RSS in `pnpm bench:real`: ky 1,291 to 689 MB, express 897 to 766 MB, zod 1,684 to 1,124 MB, React 1,564 to 1,131 MB.

## Stage 4 — Symbol identity and lineage (M3)

**Status: Complete**

**Build:** Implement the checkpointed current-symbol state and tiered matching for unchanged/modified symbols, identical bodies, similarity, file/cross-file moves, splits, and merges. Persist scored, reasoned lineage edges deterministically.

**Review together:** Candidate generation and limits, each matching tier, identity inheritance, checkpoint/resume, and edge evidence.

**Exit check:** Deterministic fixtures cover edits, renames, moves, splits, merges, and delete/re-add; evaluation reports precision/recall/F1 and rename/move results against the baseline.

**Verification:** `pnpm run check` passes JSDoc typecheck, ESLint, Prettier, and all Vitest tests (including deterministic fixtures, checkpoint/resume equivalence, candidate-limit fallback, failed-blob preservation, recursive CTE cycle guard/depth bounds, and evaluation assertions). `pnpm eval` across 4 pinned synthetic corpus repos (110 labeled transitions, 57 rename/move transitions) reports overall Precision 1.000 / Recall 0.991 / F1 0.995 and Rename/Move Precision 1.000 / Recall 0.982 / F1 0.991, beating `git log -L` (overall recall 0.782, rename/move recall 0.614) and `git log --follow` (overall recall 0.809, rename/move recall 0.632) with 0 delete/re-add false links. The synthetic corpus was built alongside the matcher, so `pnpm eval:real` also scores hand-labeled commits from express, ky and zod (123 transitions, `eval/ground-truth/real-*.json`): Precision 1.000 / Recall 0.976 / F1 0.988 (120 of 123; the 3 misses are `modified` edges in express), rename/move F1 1.000. The name-evidence tier raised F1 from 0.929 to 0.955 and rename/move F1 from 0.880 to 1.000; breaking merge-target ties by pair score and linking helpers inlined into a caller as merges brought it to 0.988 (`eval/results/baseline-real.json`). These labels are a development set. A held-out set of 30 commits (10 per repository, sampled from git facts alone by `eval/real/sample.js`, `eval/ground-truth/heldout-*.json`) awaits labels from someone who did not work on the matcher (`eval/real/LABELING.md`); `node eval/real/run.js --held-out` scores it and keeps no baseline.

## Stage 5 — Change analysis and evaluation (M4)

**Status: Complete**

**Build:** Add change classification, bounded co-change aggregation, refactor attribution, SZZ-based regression suspects with evidence, and the reproducible evaluation corpus/runner.

**Review together:** Classification rules, co-change exclusions and confidence, suspect evidence and wording, and before/after metrics for heuristic changes.

**Exit check:** Mass changes are excluded as specified; every suspect includes evidence and is labeled as a suspect; evaluation and top-k suspect metrics are reproducible and reported.

**Verification:** `pnpm run check` passes (JSDoc typecheck, ESLint, Prettier, and all Vitest tests including analysis unit/integration tests, checkpoint/resume equivalence, and M4 evaluation assertions). `pnpm eval` reports M3 Lineage F1 0.995 (no regression) and M4 Analysis: Classification 7/7 (100.0%), Mass Exclusions 1/1, Suspect Labels 7/7 labeled `suspect` with evidence, and Suspect Hit Rate Top-1 1.000 / Top-3 1.000 / Top-5 1.000 across the 3 deterministic suspect repos, each ranked at the fix's parent (`eval/results/baseline-m4.json`). On 42 real cases from express, ky, zod and React (`eval/real/szz.js`; React indexed from 2023), suspects reach Top-1 0.52 / Top-3 0.74 / Top-5 0.79, against 0.50 / 0.71 / 0.74 for `git log -L` recency. The 13 reverts are easy (0.92 top-1); on the 29 regressions suspects reach 0.34 / 0.62 / 0.69 against recency's 0.31 / 0.62 / 0.62. 9 regressions were introduced in a different symbol from the one fixed; same-file suspects bring 2 of them into the top 5 (zod).

## Stage 6 — CLI and query API (M5)

**Status: Complete**

**Build:** Deliver CLI commands first, followed by the Express API: indexing/status/history/co-change/suspects/bisect/eval, validated request inputs, pagination, JSON output, meaningful exit codes, and query/time/result budgets.

**Review together:** Command/API contracts, validation and error reporting, read-only API database access, pagination, and temporary-worktree lifecycle for bisect.

**Exit check:** Command and endpoint tests cover successful and invalid requests; list results are capped/paginated; query latency is measured against the documented targets on a representative index.

**Verification:** `pnpm run check` passes (JSDoc typecheck, ESLint, Prettier, and all Vitest tests including Express API endpoint/pagination/budget/latency tests and CLI/bisect worktree-cleanup tests). Query latency p95 on the representative index was well below the 200 ms history and 300 ms co-change targets. `pnpm eval` passes with no regressions.

## Stage 7 — Web interface (M6)

**Status: Complete**

**Build:** Add the symbol timeline and diff, co-change graph, dependency explorer, evidence display, and partial-data indicators using the query API.

**Review together:** One coherent end-to-end symbol-history flow, data loading/error states, long-history virtualization, graph caps, and evidence/partial-data presentation.

**Exit check:** UI behavior is verified against indexed sample data; 10k-commit histories remain responsive; graph limits and partial-data indicators are tested.

**Verification:** `pnpm --filter @strata/web build` produces the Vite bundle cleanly. `pnpm run check` passes (JSDoc typecheck, ESLint, Prettier, and all Vitest tests including 10,000-commit timeline virtualization, graph node-cap enforcement, symbol-only line diff, partial-data badge rendering, and end-to-end rendering against live query API data). `pnpm eval` passes with no regressions.

Life chart and overview lists (2026-12-22). Each symbol's header has a Life chart: the symbol's size over real time, one stepped layer per version in its change class's color, with the top five suspects, lineage events, the selected version and the compared range marked. Click selects, dragging compares a period, the compared period can be zoomed into, and arrow keys step. It shares hover and the class and author filters with the timeline through a small store (`web/src/lens.js`), so pointing does not re-render the diff, and it grows as Replay plays. The overview's activity axis labels every year of a long history; Most reworked and Latest changes leave out test code unless their Tests switch is on; latest changes are grouped by commit; authors are grouped by name. The server sends the latest changes as at most 16 rows for each of the 12 newest commits, with each commit's details once (zod overview 53 KB). Checked in headless Chrome in both themes, at 1100 and 1600 px, with reduced motion, on zod and React; real mouse and keyboard input still needs a manual check. Spec in DESIGN.md sections 8.3 and 8.4.

## Stage 8 — Reliability, incremental operation, and scale (M7)

**Status: Reliability complete; scale targets not met**

**Build:** Close robustness gaps with fault injection, resource monitoring/backpressure, crash and signal handling, incremental indexing and history-rewrite detection, query/memory benchmarks, and documented degradation behavior.

**Review together:** Failure matrix and issue records, all resume paths, bounded resource behavior, benchmark results, and operational documentation.

**Exit check:** Fault and scale suites meet the documented acceptance targets; interrupted runs resume correctly; degradation is visible and no failure silently yields complete-looking results.

**Verification:** `pnpm run check` passes (JSDoc typecheck, ESLint, Prettier, and all Vitest tests including `packages/core/test/reliability.test.js` covering empty/single-commit/detached/bare/space-path/file-dir-flip/invalid-UTF-8 hazards, missing-blob fault injection, `AbortSignal` resume equivalence, history-rewrite detection, memory pressure guard, and heartbeat stuck watchdog). `node bench/run.js` on 1,500 commits measured 158.6 commits/sec, 794.34 MiB peak RSS (< 2 GiB), 677.5 ms incremental 100-commit index (< 10 s), history p95 35.76 ms (< 200 ms), and co-change p95 0.28 ms (< 300 ms), documented in the local, untracked `docs/RELIABILITY.md`. `pnpm eval` passes with no regressions.

Added since: property tests for indexing determinism and resume (random histories, random aborts), SIGKILL-at-random-moments and Ctrl-C tests through the real CLI, fault injection (git dying mid-stream, worker out of memory, parse timeouts), and hazard fixtures (submodule, CRLF/BOM, minified bundle, 10 MB file, 100,000-file commit, unicode/newline paths). On real repositories (`pnpm bench:real`), the incremental +100 commits target (under 10 s) is met on ky, express and zod but **not on React (23.6 s)**, where SZZ dominates; **"100k commits in 15 min" is not met** (React's 15k commits took 29.6 min, 76% SZZ). Phase F: SZZ blames each changed file once for all of its hunks and keeps its git work running across commit chunks; output is unchanged (identical link and issue fingerprints on zod and express, identical link, suspect and issue counts on all four repos) and SZZ is 3-5x faster (React 1,490 to 487 s, zod 52 to 10 s). React's full index now takes 15.5 min (16.1 commits/s; 100k commits in 15 min would need about 111). Suspects count co-change partners from the partners' own histories instead of listing every symbol of each commit (identical suspects table on React, incremental and full; React suspects 16.5 to 5.9 s full, 9.8 to 2.3 s incremental). SZZ now blames a fix's files concurrently (at most 8 git processes in all, results applied in diff order) and blames all runs of lines that landed on filtered commits in one call; the symbol pass no longer scans the whole parse cache for rows of older extractor versions when the stored version already matches. Output is unchanged (React's full SZZ links byte-identical to the previous code; counts and issues identical on all four repos). React's full index takes 837 s (17.9 commits/s) and its incremental run 16.5 s: symbols 5.6 s, SZZ 5.1 s, suspects 2.6 s, lineage 2.0 s. The incremental target (10 s) is not met on React: 8 parse workers on this 6+8-core laptop need twice the CPU time of one worker for the same files, so the symbol pass alone stays near 4-5 s.

**Performance phase closed (2026-12-13).** Met: peak RSS under 2 GB on all four real repos (highest 1,071 MB), incremental +100 under 10 s on ky, express and zod, query p95 far under target, no crashes. Not met and deferred, with reasons:

- React incremental +100: 16.5 s. Each stage is near its floor on this machine; reaching 10 s needs stages to run concurrently (a pipeline redesign) or deferring SZZ and suspects to a later run.
- 100k commits in 15 min: React runs at 17.9 commits/s (about 111 needed). Needs the same redesign.
- M1's 500 MB on React: 1,061 MB. One in-process parse worker alone needs 350-600 MB; needs parse workers in child processes. Now recorded as a known limit (Stage 2).

Re-measured (2026-12-14) after the lineage name-evidence tier (extractor version 10, symbols store their identifiers): full index ky 6.1 s, express 23.1 s, zod 53.4 s, React 822 s (18.2 commits/s); incremental +100 ky 6.5 s, express 1.0 s, zod 5.1 s, React 13.8 s. No stage regressed by more than 15% (largest: zod full lineage 7.0 to 7.9 s). Peak RSS (full / incremental): ky 691 / 685 MB, express 724 / 363 MB, zod 1,106 / 739 MB, React 1,524 / 713 MB. React's peak rose from 1,061 MB; its symbol pass peaked at 1,067 MB, so the rest comes from a later stage. Databases grew 3-5% (React 1,860 to 1,955 MB); symbols fell 0.3-0.7% and lineage edges rose 0.2-0.5%.

Re-measured (2026-12-14) after commits up to 5,000 files are parsed (`8affc01`), the bounded lineage blob cache and the strict skipped-commit rule: full index ky 6.9 s, express 25.5 s, zod 53.1 s, React 997 s (15.1 commits/s); incremental +100 ky 6.9 s, express 0.8 s, zod 4.9 s, React 12.7 s. Peak RSS (full / incremental): ky 662 / 641 MB, express 819 / 349 MB, zod 1,102 / 724 MB, React 1,325 / 752 MB. React now has 117,958 symbols (+2.9%) and 16,737 issues (-17%). Its full index slowed because its symbol pass took 517 s instead of 339 s: the run ended with one parse worker after 107 over-budget samples. A direct A/B of that pass from an empty cache measured 319 s at the old 300-file cap and 346 s at 5,000 (+8.5% for 5.4% more blobs; final workers 7 and 5), so most of the slowdown is the worker budget, which keeps dropping workers while retained memory holds RSS over the budget. ky and express, whose indexed history did not change, moved 10-15%: machine variance.

Re-measured React (2026-12-15) after the worker pool stopped shrinking while RSS only stays up (`9a9eb64`), the byte-bounded lineage write batch (`eef5670`) and the merge tie-break (`e6e1b13`), on the performance power profile (it read balanced after the run; earlier runs were balanced): full index 675 s (11.3 min, 22.4 commits/s; was 997 s), symbol pass 292 s (517 s) ending with 7 workers (2 drops held, 40 over-budget samples, symbol-pass peak 1,044 MB), SZZ 310 s (387 s, untouched by these changes, so part of the gain is the profile); incremental +100 10.5 s (12.7 s: symbols 3.7 s, SZZ 3.9 s, suspects 1.6 s, lineage 0.9 s). Peak RSS 1,362 / 693 MB. Lineage edges 247,020 to 247,003 (tie-break).

Re-measured React (2026-12-15, performance profile, like the run above) after idle parse workers are kept alive (`05a266f`) and the benchmark ends with the CLI's statistics refresh (`d104cba`): full index 579 s (9.6 min; was 675 s), symbol pass 183 s (292 s; Piscina had ended every idle worker, so workers were respawned and reloaded tree-sitter throughout). Incremental +100 10.56 s (10.55 s): symbols 3.3 s (3.7 s, which included 0.75 s of re-analyzing tables that a CLI run never does), SZZ 4.0 s, suspects 1.6 s, lineage 1.0 s, co-change 0.5 s. The 10 s incremental target is still missed by 0.6 s. On the balanced profile the same code measured 693 s full and 12.9 s incremental.

Open risks to revisit before claiming "any repository size": no repository near 100k commits has been benchmarked. React's later-stage peak is lineage (909 MB alone in a fresh process; classify 451 MB, every other stage under 220 MB). Lineage's blob cache is now capped at 64 MiB of symbol JSON as well as 1,000 entries (React lineage 943 to 882 MB, zod 922 to 741 MB, output identical); its live heap is under 200 MB on React, and the rest is GC headroom and native memory.

Later-stage memory (2026-12-15). Each stage alone in a fresh process, React: lineage's live heap after full collections never passed 138 MB, but the heap grew to about 520 MB because the blob cache kept parsed symbols until they reached the old generation (70,874 blobs, 4.3 GB of JSON, 7.2 s of parsing). The cache now holds decompressed JSON bytes outside the V8 heap and parses on a hit. Lineage also compares its heap in use plus buffers with `limits.memoryBudgetMb` after every commit and, over it, writes its pending batch and empties the cache. Classification reads at most 5,000 versions per page instead of 500 commits of them. Peak RSS (VmHWM), old to new: React lineage 834-897 to 650 MB (72-77 to 87 s; the extra time is re-parsing cache hits, chosen by the user), zod lineage 723-734 to 620 MB; React classify 385-451 to 341 MB, zod 286 to 270 MB. Output identical: row digests of symbols, symbol_versions, lineage_edges, lineage_state, lineage issues and change classes on zod and React; real-repo and synthetic evaluations unchanged. The active symbol state stays an explicitly budgeted structure (63,842 symbols at React's HEAD).

Garbage after lineage (2026-12-22). On vscode's last 5,000 commits (`node bench/real.js vscode --last=5000`) the peak RSS varied between runs, from 1,437 to 2,694 MB. The high runs were not live data. Lineage returns with about 650 MB of heap, all of it garbage once it returns (9 MB after a full GC). V8 sets the size at which it next collects from the live size at its last collection, so classification, co-change and imports added their garbage on top: heap in use reached 1.7 GB and only fell during SZZ. A full collection when lineage returns (`collectGarbage` in core, run only above 256 MB of heap) resets that size. With the same index, the peak from lineage on fell from 2,496 to 1,307 MB. In the full benchmark the peak was 1,630 MB (it was 2,531 and 2,543 MB in the two runs before), and it is now set by lineage's own working memory. Output is unchanged, `pnpm eval:check` passes, and the full index took 1,117 s.

Parse workers kept busy (2026-12-22). The symbol pass alone on vscode's last 1,000 commits (performance power profile), with the memory budget bypassed and 3, 5 and 8 workers: 223, 175 and 143 s, so 2.7x the workers gave 1.56x the speed. Two causes. First, each parse is about 35% slower with 8 workers than with 3 (539 s of task time at 3, 730 s at 8), because this CPU has 6 fast and 8 slow cores; that is hardware. Second, with 8 workers they were busy only 62% of the time. The loop kept 4 files in flight per worker and waited for the oldest, so one slow file let the others empty the queue. At 16 files in flight per worker, workers were busy 90% of the time and the pass took 115 s, or 129 s under the default budget (171 s before). Output is byte-identical at every setting. In the full vscode benchmark the symbol pass went from 718 to 646 s and the whole index from 1,117 to 1,056 s; the power profile of the earlier run was not recorded. Peak RSS was 1,642 MB. The in-flight files hold at most 128 MB of content (16 x 8 workers x `limits.maxBlobBytes`), and the parse watchdog grows with the limit, from 27 to 87 s. The default budget still cuts the pool to 6 workers (129 against 115 s): the pass peaks at 1.1-1.3 GB, above `limits.memoryBudgetMb` (1,024). The default is now 1,536 MB (chosen by the user): the same pass keeps all 8 workers and takes 104 s, peak 1,356 MB, output identical. React's full benchmark under it: 628 s, peak 1,171 MB.

Incremental indexing (2026-12-22). React, +100 commits after a full-history index: 12.9 s (target under 10 s). Parse 2.8 s (328 blobs), SZZ 5.0 s, suspects 3.2 s, lineage 1.0 s. Rerun warm on the same index, SZZ takes 3.9-4.1 s for 46 fix commits and suspects 1.7 s. Suspects re-ranks 7,605 symbols: 3,584 the new commits changed, 4,074 of their co-change partners and 227 from new SZZ links. The partners are needed, because a symbol's ranking reads its partners' histories. Blame without `-C` was slower on React (4.5 s) and found fewer links (349 against 394), so `-C` stays. No change that keeps the output was found; the incremental target is not met.

## Stage 9 — Stretch capabilities (M8)

**Build only after the core stages are accepted:** Additional tree-sitter languages, VS Code extension integration, and bisect workflow polish.

**Review together:** Each capability as an independent, explicitly scoped change; preserve core package boundaries and avoid coupling optional features to indexing correctness.

**Exit check:** Each feature has its own tests and documentation and does not regress core performance, determinism, or robustness.
