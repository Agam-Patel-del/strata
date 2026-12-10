# Strata Agent Guidelines

Read [STRATA.md](./STRATA.md) before making any project changes. It is the source of truth for goals, architecture, data model, robustness requirements, and acceptance criteria. If implementation and specification disagree, resolve the disagreement in the same change.

Use [IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) to keep work aligned to reviewable project stages. Read the relevant package README when one exists.

## Project-wide rules

- Keep changes cohesive, small enough to review, and tied to a plan stage. Avoid unrelated refactors.
- Preserve the dependency direction `web -> server -> analysis -> lineage -> core`; `core` must not depend on other project packages.
- Use plain JavaScript with ESM and JSDoc types. Do not introduce TypeScript files or a build step.
- Stream Git history and blob data with `spawn`; never use `child_process.exec`/`execSync` for Git or load complete histories, diffs, or file lists into memory.
- Bound time, memory, queues, and result sizes. Skip and record over-limit or malformed inputs instead of failing the whole index.
- Keep indexing resumable, idempotent, and deterministic. Batch SQLite writes in transactions, use prepared statements, and make schema changes through numbered migrations.
- Record parse, Git, and worker failures as structured index issues. Do not hide failures behind silent defaults or success-shaped results.
- Every lineage edge and regression suspect must expose its evidence. Describe correlations as suspects, never causes; only `strata bisect` may identify an introduced failure.
- Do not add a native-build dependency without discussing it first. `better-sqlite3` is the project’s documented exception.
- For pipeline changes, explain how memory and time stay bounded and how interruption/resume behaves.

## Verification

- Run the relevant tests, lint, and `pnpm typecheck` when those commands and project files are available; add tests for new behavior.
- Changes to lineage, scoring, or analysis must be evaluated against the corpus and include metric comparisons.
- Treat the applicable milestone acceptance criteria in [STRATA.md](./STRATA.md) as the definition of done. Do not claim a target has passed without measuring it.
