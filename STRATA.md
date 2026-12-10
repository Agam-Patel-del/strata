# Strata

> Reconstruct the story of a codebase: how every function, class and module came to be what it is.

Git tells you _what changed_. Strata tells you _how the architecture evolved_: select a symbol and see when it was born, who changed its behavior, which refactors shaped it, what changed alongside it, and which commits are likely suspects for a regression.

This file is the source of truth for the project. Humans and coding agents must read it before changing anything. If code and this document disagree, fix one of them in the same change.

---

## 1. Goals and non-goals

### Goals

1. **Accurate symbol lineage.** Track a function/method/class across edits, renames, moves, splits and merges, with a measured precision/recall.
2. **Explainable output.** Every relationship Strata reports (lineage edge, co-change link, regression suspect) carries the evidence that produced it.
3. **Never crash, never hang on large repos.** Bounded memory, bounded time per unit of work, resumable indexing, graceful degradation. A repo with 500k commits must index to completion on a laptop.
4. **Fast queries.** Symbol history in under 200 ms on an indexed repo of 100k commits.
5. **Honest analysis.** Correlation is never presented as causation (see section 9).

### Non-goals (for v1)

- Multi-language support beyond TypeScript/JavaScript (designed for, built later).
- Hosting/SaaS, auth, multi-user features.
- Real-time watching of working-tree changes.
- Replacing `git blame`; Strata builds on top of git.

---

## 2. Engineering principles (hard rules)

These are invariants. Violating one is a bug, even if tests pass.

1. **Stream everything.** Never load full git history, a full diff, or a full file list into memory. Process commit-by-commit through async iterators with backpressure.
2. **Never use `child_process.exec`/`execSync` for git.** Use `spawn` with streamed stdout. `exec` has a `maxBuffer` and will crash on large output.
3. **Every unit of work is bounded.** Per-blob size cap, per-file parse timeout, per-commit file cap, per-query time limit. Over-limit work is _skipped and recorded_, never fatal.
4. **One bad input must never kill the run.** Unparseable file, binary blob, corrupt object, weird encoding, submodule, LFS pointer: catch, log structured warning, record in `index_issues`, continue.
5. **Indexing is resumable and idempotent.** Progress is checkpointed. Re-running after a crash or Ctrl-C continues from the last checkpoint and produces identical results.
6. **Determinism.** Same repo + same config + same version = byte-identical index. No dependence on iteration order of hash maps, timestamps, or thread scheduling. Sort before writing.
7. **Explain every edge.** Lineage edges store `reason` and `score`. Co-change stores support/confidence. Suspects store an evidence list.
8. **Measure, don't guess.** Any change to matching or scoring heuristics must be validated against the evaluation corpus (section 11) and report the metric delta.
9. **Cache by content hash.** Parse results are keyed by blob OID (plus grammar/extractor version). A blob appearing in 500 commits is parsed once.
10. **No native-addon fragility where avoidable.** Prefer WASM (`web-tree-sitter`) over native tree-sitter bindings. `better-sqlite3` is the one accepted native dependency.

---

## 3. Tech stack

| Concern         | Choice                                                                           | Why                                                                                           |
| --------------- | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Runtime         | Node.js 20+ LTS, ESM only                                                        | Stable worker_threads, fetch, test runner                                                     |
| Language        | Plain JavaScript (ESM) + JSDoc type comments, checked with `// @ts-check`        | No build step, easy to learn; JSDoc still gives editor autocomplete and catches type mistakes |
| Package manager | pnpm workspaces                                                                  | Monorepo, fast installs                                                                       |
| Git access      | Git CLI via `spawn` (+ one long-lived `git cat-file --batch`)                    | Robust, fast, no libgit2 build pain                                                           |
| Storage         | SQLite via `better-sqlite3`, WAL mode                                            | Zero setup, single-file index per repo, recursive CTEs for lineage                            |
| Parsing         | `web-tree-sitter` (WASM grammars)                                                | Error-tolerant, fast, handles broken historical files                                         |
| Parallelism     | `worker_threads` via `piscina`                                                   | Parsing is CPU-bound                                                                          |
| API             | Express + zod validation                                                         | Familiar, simple; zod validates request inputs                                                |
| CLI             | `commander`                                                                      | Standard                                                                                      |
| UI              | React + Vite, visx/d3 (timeline), Cytoscape.js or Sigma.js (graphs), Monaco diff | Rich visualization                                                                            |
| Tests           | Vitest                                                                           | Fast, works with plain JS                                                                     |
| Logging         | `pino` (JSON logs)                                                               | Structured, low overhead                                                                      |
| Lint/format     | ESLint + Prettier                                                                | Consistency                                                                                   |

### Required system dependencies

- Git >= 2.30 on PATH.
- No other system dependencies.

---

## 4. Repository layout

```
strata/
├── STRATA.md                  # this file
├── AGENTS.md                  # short pointer: "read STRATA.md first"
├── package.json
├── pnpm-workspace.yaml
├── jsconfig.json              # turns on type checking of JSDoc in the editor
├── packages/
│   ├── core/                  # git extraction, storage, indexing pipeline
│   │   ├── src/git/           # spawn wrappers, log parser, cat-file batch client
│   │   ├── src/db/            # schema, migrations, prepared statements, batch writers
│   │   ├── src/parse/         # tree-sitter loader, per-language extractors, hashing
│   │   ├── src/pipeline/      # orchestrator, checkpointing, backpressure, worker pool
│   │   └── src/config/        # limits and defaults
│   ├── lineage/               # symbol matching and lineage graph construction
│   ├── analysis/              # change classification, co-change, SZZ, suspects, bisect
│   ├── server/                # Express API
│   ├── cli/                   # `strata` command
│   └── web/                   # React app
├── fixtures/                  # tiny synthetic git repos built by scripts (for tests)
├── eval/
│   ├── corpus.json            # list of eval repos and pinned commit SHAs
│   ├── ground-truth/          # hand-labeled lineage per repo
│   └── run.js                 # computes precision/recall, compares baselines
├── bench/                     # performance and memory benchmarks
└── docs/                      # design notes, ADRs
```

Package dependency direction: `web -> server -> analysis -> lineage -> core`. `core` depends on nothing internal. No cycles.

---

## 5. System architecture

```
Git repository
   │
   ▼
[1] Git History Extractor      spawn: git log --raw -z ...   (streamed)
   │  commits, file_changes
   ▼
[2] Symbol Indexer             git cat-file --batch  →  worker pool (tree-sitter)
   │  symbol_versions (cached by blob OID)
   ▼
[3] Lineage Builder            tiered matching per commit
   │  symbols, lineage_edges
   ▼
[4] Analysis Engine            classification, co-change, SZZ, suspects
   │  cochange, change_class, suspects
   ▼
[5] Query API (Express) + CLI
   ▼
[6] React UI: timeline, diff view, co-change graph, dependency explorer
```

Stages 1 to 3 run as a **pipeline of bounded queues**: each stage pulls from the previous through an async iterator with a fixed-size buffer, so a slow stage applies backpressure upstream instead of ballooning memory.

---

## 6. Data model (SQLite)

Identity vs. snapshot is the core idea: a **symbol** is a stable identity across time; a **symbol_version** is what it looked like at one commit.

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- schema_version, extractor_version, repo_path, head_oid, last_indexed_oid, config_hash

CREATE TABLE commits (
  oid TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE,      -- topological order index, drives resumability
  author_name TEXT, author_email TEXT,
  authored_at INTEGER NOT NULL,
  committed_at INTEGER NOT NULL,
  message TEXT,
  is_merge INTEGER NOT NULL DEFAULT 0,
  file_count INTEGER NOT NULL DEFAULT 0,
  skipped_reason TEXT               -- e.g. 'too_many_files'
);
CREATE TABLE commit_parents (commit_oid TEXT, parent_oid TEXT, ord INTEGER,
  PRIMARY KEY (commit_oid, ord));

CREATE TABLE file_changes (
  commit_oid TEXT NOT NULL, path TEXT NOT NULL, old_path TEXT,
  status TEXT NOT NULL,             -- A M D R C T
  similarity INTEGER, old_blob TEXT, new_blob TEXT,
  PRIMARY KEY (commit_oid, path)
);

CREATE TABLE blob_symbols (         -- parse cache, keyed by content
  blob_oid TEXT NOT NULL, extractor_version INTEGER NOT NULL,
  language TEXT NOT NULL, status TEXT NOT NULL,   -- ok | partial | skipped | failed
  symbols_json BLOB,                -- compressed list of extracted symbols
  PRIMARY KEY (blob_oid, extractor_version)
);

CREATE TABLE symbols (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL,
  first_commit_seq INTEGER NOT NULL, last_commit_seq INTEGER  -- NULL = alive at HEAD
);
CREATE TABLE symbol_versions (
  id INTEGER PRIMARY KEY, symbol_id INTEGER NOT NULL REFERENCES symbols(id),
  commit_oid TEXT NOT NULL, commit_seq INTEGER NOT NULL,
  path TEXT NOT NULL, qualified_name TEXT NOT NULL, kind TEXT NOT NULL,
  start_line INTEGER, end_line INTEGER,
  signature_hash TEXT, body_hash TEXT, normalized_hash TEXT,
  change_class TEXT                 -- format | signature | behavior | move | rename | refactor | add | delete
);
CREATE TABLE lineage_edges (
  from_version INTEGER, to_version INTEGER NOT NULL,
  type TEXT NOT NULL,               -- modified | renamed | moved | split | merged
  score REAL NOT NULL, reason TEXT NOT NULL,      -- human-readable evidence
  PRIMARY KEY (from_version, to_version, type)
);
CREATE TABLE cochange (
  a INTEGER, b INTEGER, level TEXT, -- 'symbol' | 'file'
  support INTEGER, confidence_ab REAL, confidence_ba REAL, weight REAL,
  PRIMARY KEY (a, b, level)
);
CREATE TABLE import_edges (commit_seq INTEGER, from_path TEXT, to_path TEXT);
CREATE TABLE index_issues (
  id INTEGER PRIMARY KEY, commit_oid TEXT, path TEXT, blob_oid TEXT,
  stage TEXT, kind TEXT, detail TEXT   -- e.g. parse_timeout, blob_too_large, binary
);

CREATE INDEX idx_sv_symbol ON symbol_versions(symbol_id, commit_seq);
CREATE INDEX idx_sv_path   ON symbol_versions(path, commit_seq);
CREATE INDEX idx_sv_commit ON symbol_versions(commit_seq);
CREATE INDEX idx_fc_path   ON file_changes(path);
```

Rules:

- All writes go through **batched transactions** (e.g. 500 commits or 50k rows per transaction). Never one transaction per row.
- Use **prepared statements** created once.
- Schema changes go through numbered migrations. Bumping `extractor_version` invalidates `blob_symbols` cache entries automatically (they are keyed by it).

---

## 7. Pipeline stages in detail

### Stage 1: Git History Extractor

Command (streamed, NUL-delimited to survive odd filenames):

```
git log --topo-order --first-parent? --raw -z --no-abbrev -M -C? \
  --format=%x00%H%x00%P%x00%an%x00%ae%x00%at%x00%ct%x00%s%x00%b%x00 <range>
```

Requirements:

- Parse the byte stream incrementally with a small state machine; never `split` the whole output.
- Default to **first-parent** history for lineage; make it a config option (`history.mode: first-parent | full`).
- For merge commits, diff against the first parent by default; configurable.
- Use git's `-M` rename detection (configurable threshold). Record similarity.
- `--topo-order` gives the stable ordering; assign `seq` incrementally.
- Handle: shallow clones (record the boundary), grafts, submodule entries (mode 160000: skip), symlinks (skip), empty commits, root commits (diff vs empty tree), octopus merges.
- Respect a **max files per commit** (default 300 for symbol indexing). Over the cap: store the commit and its file list, mark `skipped_reason = 'too_many_files'`, do not parse its blobs, and exclude it from co-change.
- Always attach an `error` handler and a `close` handler on the child process. A non-zero exit or stderr output is surfaced as a structured error with the last N stderr lines. A hung git process is killed after an inactivity timeout.

### Stage 2: Symbol Indexer

- Keep **one long-lived `git cat-file --batch`** process for content reads (and `--batch-check` to read sizes first). Spawning one process per blob is far too slow.
- Skip before reading: non-supported extensions, vendored paths (`node_modules/`, `dist/`, `build/`, minified files `*.min.js`, lockfiles), blobs over `maxBlobBytes` (default 1 MiB), binary content (NUL byte in the first 8 KB), LFS pointers.
- Dispatch parse jobs to a **piscina worker pool** (size = `min(cpus - 1, 8)` by default).
- In each worker: load the WASM grammar once, reuse one `Parser`, and **always call `tree.delete()`** in a `finally`. Leaking WASM trees is the #1 cause of memory blowups with `web-tree-sitter`.
- **Recycle workers** after N parses (default 5,000) or when RSS exceeds a threshold, to contain WASM heap growth.
- Per-parse timeout (default 5 s) using the parser's progress/timeout facility; on timeout record an issue and move on.
- Extract: functions, methods, classes, exported variables, arrow functions/function expressions bound to names. Anonymous functions get synthetic names (`<anon@parentName:ordinal>`).
- Per symbol compute:
  - `signature_hash`: name + parameters + return type annotation.
  - `body_hash`: hash of exact source text of the symbol.
  - `normalized_hash`: hash of the AST token stream with whitespace, comments and identifier names normalized. Separates formatting-only changes from behavioral changes.
  - Also store a compact **token multiset / MinHash sketch** of the normalized body for similarity scoring (do not recompute from source later).
- Cache result in `blob_symbols` keyed by `(blob_oid, extractor_version)`. Check the cache before reading the blob from git at all.
- Batch DB writes from the main thread only (SQLite single-writer). Workers return results via messages; they never touch the DB.

### Stage 3: Lineage Builder

For each commit in `seq` order, for each changed file, compare old-blob symbols vs. new-blob symbols and match in tiers. Each tier only considers symbols still unmatched.

1. **Exact identity:** same `qualified_name` + `kind` in the same file. Hashes equal means unchanged (no new version row); different means `modified`.
2. **Identical body:** unmatched pairs with the same `body_hash` are a rename or move within the file.
3. **Similarity:** remaining same-kind pairs scored by `0.6 * bodySimilarity + 0.2 * signatureSimilarity + 0.1 * positionProximity + 0.1 * parentContextMatch`. Match greedily by descending score above `threshold` (initial 0.7, tuned on the eval set). Use the stored sketches; never re-parse.
4. **Cross-file moves:** within the same commit, match deleted symbols from file A to added symbols in file B (by body hash, then similarity). This also covers moves git did not detect as a file rename.
5. **File renames:** when git pairs `old_path -> new_path`, run tiers 1 to 3 across that pair.
6. **Splits and merges:** if one old symbol has two or more candidates above threshold, record a `split`; the inverse is a `merged`. The best match inherits the `symbol_id`; others link via edges.
7. **Leftovers:** `added` (new `symbol`) or `deleted` (set `last_commit_seq`).

Each edge stores `score` and a `reason` string such as `"body similarity 0.91, same signature, moved a.ts -> b.ts"`.

Performance notes:

- Candidate generation must avoid O(n²) on large files: bucket by kind, pre-filter by token-count ratio and sketch overlap, then score only the survivors.
- Cap candidate pairs per file (config), and fall back to tiers 1 and 2 only when exceeded (record an issue).
- Maintain an in-memory **"current symbol state" map per path** that advances commit by commit and is checkpointed to disk, so lineage never needs to rebuild state from scratch after a restart.

### Stage 4: Analysis Engine

- **Change classification** from hashes plus edge types: `format` (body differs, normalized same), `signature`, `behavior` (normalized differs), `rename`, `move`, `refactor` (split/merge or large structural change), `add`, `delete`.
- **Co-change mining:** at symbol and file level. Exclude commits over the co-change file cap (default 30) and commits classified as mass format/rename. Apply recency decay. Store `support`, `confidence_ab`, `confidence_ba`, and a combined `weight`. Report confidence, never only raw counts.
- **Refactor attribution:** for a symbol, walk its lineage and rank commits that carry rename/move/split/merge edges by how much structure changed (lines moved, symbols touched).
- **Regression suspects:** see section 9.

### Stage 5: Query API

See section 12.

---

## 8. Robustness and scale: the "does not crash" contract

This section is a checklist. Every item must be implemented and have a test or benchmark.

### Memory

- Pipeline queues have fixed capacity (default: 2,000 commits between stages; 64 in-flight parse jobs per worker). Producers `await` when full.
- Run Node with a configured heap (`--max-old-space-size`, default 4096) and monitor `process.memoryUsage()` every N seconds. When heap use exceeds 80 percent of the limit: pause the producer, flush DB batches, trigger worker recycling, resume. If it still stays high, fail with a clear, resumable error instead of an OOM crash.
- No unbounded `Map`/`Set`/array that grows with repo size, except explicitly budgeted structures (e.g. the current symbol state map), each with a size metric.
- Use LRU caches with explicit byte or entry limits for in-memory blob and symbol caches.
- Co-change mining uses **streaming aggregation to SQLite** (or external-memory counting in chunks), never an in-memory pair map over the full history.

### Time and hangs

- Every external call has a timeout: git inactivity timeout, per-parse timeout, per-commit time budget, per-API-query time budget.
- Long-running stages emit progress heartbeats (commits/sec, ETA, RSS). A stage with no heartbeat for a configured period is considered stuck and aborted with diagnostics.

### Failure isolation

- Per-file, per-blob and per-commit try/catch boundaries. Failures become `index_issues` rows. A summary of issues is printed at the end of every run.
- Worker crash (OOM/exception/timeout) is caught by the pool: the job is marked failed and the worker is replaced. The run continues.
- Corrupt or missing objects (`git cat-file` reports `missing`) are recorded and skipped.
- Text decoding: decode as UTF-8 with replacement; never throw on bad bytes.

### Resumability

- Checkpoint after every committed DB batch: `meta.last_indexed_oid` and `commits.seq`. All stage outputs for `seq <= checkpoint` are durable.
- On startup, detect a partial run and resume from the checkpoint. Writes are idempotent (`INSERT OR IGNORE` / upserts keyed by natural keys).
- Handle `SIGINT`/`SIGTERM`: stop producers, drain in-flight work, flush the final batch, write the checkpoint, exit 0.
- **Incremental indexing:** a run with a new `HEAD` indexes only commits after `last_indexed_oid`. If history was rewritten (force-push, rebase), detect the divergence (`last_indexed_oid` not an ancestor of HEAD) and either reindex from the merge base or require `--reindex`, with a clear message.

### SQLite specifics

- WAL mode, `synchronous=NORMAL`, large `cache_size`, `temp_store=MEMORY` for builds. Batched transactions. Create secondary indexes **after** bulk loading where beneficial.
- Open the DB read-only for the API server; the indexer is the only writer.
- Run `PRAGMA optimize` and `ANALYZE` after indexing.
- Recursive CTE lineage queries must have a depth limit and a cycle guard.

### Input hazards to explicitly test

Huge files (10 MB+ generated code), minified bundles, 100k-file commits, 1,000-parent octopus merges, filenames with spaces/newlines/unicode, CRLF, BOMs, empty repo, single-commit repo, shallow clone, repo with submodules, repo with LFS, detached HEAD, bare repo, repo path with spaces, Windows paths, files that flip between file and directory.

### Degradation policy

When limits are hit, degrade in this order and always report it: (1) skip the file, (2) skip the commit's symbol indexing, keeping file-level data, (3) reduce lineage to tiers 1 and 2, (4) abort with a resumable error. Never silently produce wrong results; the UI shows a "partial data" badge where issues touch a symbol's history.

---

## 9. Regression analysis (honesty rules)

Strata never claims causation from correlation.

- **SZZ algorithm** (primary method): identify bug-fix commits (message heuristics such as `fix`, `bug`, `regression`, linked issue numbers; configurable). For each fix, take the lines it removed or changed and `git blame` them at the fix's parent to find candidate **bug-introducing commits**. Use the improved variants: ignore whitespace-only, comment-only and format-only changes, ignore commits that are pure refactors (using `normalized_hash` equality), and follow lines through renames.
- **Suspect ranking:** for a symbol, score commits using: classified as `behavior` change, SZZ links to later fixes, proximity to the fix, author churn on the symbol, co-change spikes. Output a ranked list where **each suspect shows its evidence items**.
- **Labels:** results are called **"suspects"**, never "causes".
- **`strata bisect`:** user supplies a command that exits non-zero on failure; Strata drives `git bisect run` in a **temporary worktree** (never the user's working tree), with a timeout per step and cleanup on exit/crash. This is the only feature allowed to say "this commit introduced the failure".

---

## 10. Product surface

### CLI (build this first)

```
strata index <repo> [--db path] [--since <rev>] [--history first-parent|full] [--workers N] [--reindex]
strata status <repo>                         # index health, issues summary
strata history <repo> <path>:<line>          # symbol history in the terminal
strata cochange <repo> <path>:<line>
strata suspects <repo> <path>:<line> [--since <rev>]
strata bisect <repo> --good <rev> --bad <rev> --cmd "<test command>"
strata serve <repo>                          # start API + UI
strata eval                                  # run the evaluation harness
```

Every command supports `--json`. Exit codes are meaningful. Progress goes to stderr; results to stdout.

### HTTP API (Express, zod-validated)

- `GET /api/symbol?path=&line=&commit=` resolve a selection to a symbol
- `GET /api/symbol/:id/history?cursor=&limit=` paginated
- `GET /api/symbol/:id/cochange`
- `GET /api/symbol/:id/suspects`
- `GET /api/commit/:oid`
- `GET /api/graph/dependencies?commit=` import graph at a commit
- `GET /api/status`

All list endpoints are **paginated** (cursor-based). All responses have a hard size cap. Queries have a time budget and return `partial: true` rather than hang.

### Web UI (build last)

- **Symbol timeline:** commits as marks, colored by change class, filterable by author and class. Click opens a symbol-only diff (Monaco diff). Virtualize rendering for long histories.
- **Co-change graph:** Cytoscape.js/Sigma.js; node cap with "show more" (never render 50k nodes).
- **Dependency explorer:** import graph with a time slider.
- **Evidence panel:** shows `reason`/`score` for every edge and suspect.
- Data issues badge when a history contains skipped/partial data.

---

## 11. Quality and evaluation

Quality is a deliverable, not a hope.

### Ground truth

- Hand-label lineage for **~100+ symbols across 3 to 4 real repos** of different sizes/styles (e.g. a small library, a mid-size app, a large framework). Cover: simple edits, renames, in-file moves, cross-file moves, splits, merges, reformat-only commits, delete-and-readd.
- Store as `eval/ground-truth/<repo>.json` with pinned commit SHAs so results are reproducible.

### Metrics

- Lineage edge **precision / recall / F1**, broken down by edge type.
- Rename/move detection accuracy specifically.
- Baselines to beat and report: `git log -L`, `git log --follow` (file level), plain `git blame`.
- Regression suspects: on repos with known bug-introducing commits (SZZ datasets or hand-picked), report hit rate at top-1, top-3, top-5.

### Process

- `strata eval` prints a table and writes `eval/results/<timestamp>.json`.
- Threshold and weight changes must include before/after metrics in the PR description.
- CI fails if F1 on the eval corpus drops by more than a set tolerance versus the stored baseline.

---

## 12. Testing strategy

- **Unit tests:** log parser (with adversarial byte streams), hashing/normalization, similarity scoring, each lineage tier, co-change math.
- **Fixture repos:** scripts in `fixtures/` build small deterministic git repos (with fixed dates/authors) for scenarios: rename, move, split, merge, reformat, delete-and-readd, merge commits, octopus, shallow, submodule. Assert exact lineage output.
- **Property tests (fast-check):** parser never throws on arbitrary bytes; indexing the same repo twice yields identical DBs; resume-after-kill yields the same DB as an uninterrupted run.
- **Crash/resume tests:** kill the indexer at random points (SIGKILL) and verify resume produces identical results.
- **Fault injection:** simulate git process death, corrupt objects, worker OOM, parse timeouts; assert the run completes and issues are recorded.
- **Scale tests (`bench/`):** index pinned large repos (e.g. `facebook/react`, `microsoft/vscode`, `torvalds/linux` for stress). Record commits/sec, peak RSS, DB size, query p50/p95. CI runs a reduced benchmark; the full one runs on demand.
- **Memory regression test:** indexing N commits must not grow RSS beyond a fixed ceiling; fail if peak RSS rises beyond tolerance versus baseline.

---

## 13. Performance targets

| Metric                              | Target                                                               |
| ----------------------------------- | -------------------------------------------------------------------- |
| Index throughput                    | >= 100k commits in under 15 minutes on an 8-core laptop (TS/JS repo) |
| Peak RSS while indexing             | < 2 GB regardless of repo size (default config)                      |
| Symbol history query                | p95 < 200 ms at 100k commits                                         |
| Co-change query                     | p95 < 300 ms                                                         |
| Incremental index (100 new commits) | < 10 s                                                               |
| DB size                             | track ratio to repo size; report in benchmarks                       |
| Crash rate on eval/bench corpus     | 0                                                                    |

Profile with `--cpu-prof`, `clinic`, and `0x`. Optimize only after measuring.

---

## 14. Configuration

`strata.config.json` (zod-validated, all values have defaults):

```json
{
  "history": { "mode": "first-parent", "since": null, "renameThreshold": 50 },
  "limits": {
    "maxBlobBytes": 1048576,
    "maxFilesPerCommitForSymbols": 300,
    "maxFilesPerCommitForCochange": 30,
    "parseTimeoutMs": 5000,
    "gitInactivityTimeoutMs": 60000,
    "maxCandidatePairsPerFile": 200000
  },
  "pipeline": {
    "workers": "auto",
    "queueCapacity": 2000,
    "batchCommits": 500,
    "workerRecycleAfter": 5000
  },
  "lineage": {
    "similarityThreshold": 0.7,
    "weights": {
      "body": 0.6,
      "signature": 0.2,
      "position": 0.1,
      "context": 0.1
    }
  },
  "cochange": { "recencyHalfLifeDays": 365, "minSupport": 3 },
  "exclude": [
    "node_modules/**",
    "dist/**",
    "build/**",
    "**/*.min.js",
    "**/package-lock.json"
  ]
}
```

The config hash is stored in `meta`; changing lineage-affecting config triggers a lineage rebuild (not a re-parse, since parse results are cached by blob).

---

## 15. Milestones and acceptance criteria

Each milestone is done only when its acceptance criteria pass.

**M1: History extractor.** Streamed `git log` parser, `commits` and `file_changes` tables, resumable.
_Accept:_ indexes `facebook/react` history with peak RSS < 500 MB; kill/resume gives identical DB; fixture tests for weird filenames and merges pass.

**M2: Symbol indexer.** cat-file batch client, worker pool, tree-sitter TS/JS extraction, three hashes, blob cache.
_Accept:_ no WASM memory growth over a 50k-blob run; parse failures recorded not fatal; second run is nearly all cache hits.

**M3: Lineage.** Tiered matcher, edges with reasons, checkpointed state.
_Accept:_ eval F1 baseline recorded; beats `git log -L` on rename/move recall; deterministic output.

**M4: Analysis.** Change classes, co-change, refactor attribution, SZZ suspects.
_Accept:_ co-change excludes mass commits; every suspect has evidence; top-k hit rates reported.

**M5: CLI + API.** All commands and endpoints, pagination, time budgets.
_Accept:_ p95 query targets met on the 100k-commit benchmark.

**M6: UI.** Timeline, diff, graphs, evidence panel.
_Accept:_ smooth with 10k-commit symbol history (virtualized); graphs capped and responsive.

**M7: Hardening.** Full fault-injection suite, large-repo benchmarks, incremental indexing, history-rewrite detection.
_Accept:_ zero crashes across the bench corpus; documented degradation behavior.

**M8 (stretch):** more languages via tree-sitter queries, VS Code extension, `bisect` integration polish.

---

## 16. Rules for agents working in this repo

1. Read this file and the relevant package README before editing.
2. Make small, reviewable changes tied to a milestone. Do not refactor unrelated code.
3. **Definition of done:** type check (`pnpm typecheck`, which runs `tsc --noEmit` over the JSDoc types) passes, lint passes, tests pass, new behavior has tests, and if you touched lineage/scoring/analysis, `strata eval` metrics are included and not regressed.
4. If you touch anything in the pipeline, check it against section 8 (the robustness contract) and say in the PR how it stays bounded in memory and time.
5. Never add a dependency that needs a native build without discussing it first.
6. Never use `exec`/`execSync` for git, never `readFileSync` on repo content in the indexing path, never hold full-history arrays in memory.
7. Never present correlation as causation in code, UI text, or docs.
8. Do not change the schema without a migration and a version bump. Do not change extractor output without bumping `extractor_version`.
9. Keep outputs deterministic: sort before writing, no wall-clock values in the index except commit timestamps.
10. When uncertain about a heuristic, build an experiment against the eval corpus rather than guessing.
11. Record non-obvious decisions as short ADRs in `docs/adr/`.
12. Write plain JavaScript (ESM, `import`/`export`) with JSDoc types on every exported function and on the data shapes in section 6. Do not add `.ts` files or a build/transpile step.

---

## 17. Known hard problems

- **Mass reformat commits** (Prettier/ESLint migrations): handled by `normalized_hash`; verify with fixtures.
- **Non-linear history:** first-parent default; branch-aware lineage is a later feature.
- **Unparseable historical files:** keep the last good symbol set, mark the gap, never invent changes.
- **Anonymous functions/arrow functions:** synthetic stable names; accept lower matching confidence.
- **Large functions that are heavily rewritten:** similarity matching is inherently uncertain; always expose the score and the evidence.
- **Generated code and vendored files:** exclude by default; make it configurable.
- **Correlation vs. causation:** see section 9.

---

## 18. Glossary

- **Symbol:** a stable identity (function, method, class, exported variable) across history.
- **Symbol version:** the state of a symbol at one commit.
- **Lineage edge:** a typed, scored, explained link between two symbol versions.
- **Normalized hash:** AST hash ignoring formatting, comments and identifier names.
- **Co-change:** symbols or files that frequently change in the same commit.
- **SZZ:** algorithm that traces bug fixes back to bug-introducing commits via blame.
- **Suspect:** a commit that evidence points to; never asserted as a cause.
