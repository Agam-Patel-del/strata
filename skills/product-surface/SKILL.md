---
name: product-surface
description: "Use when implementing or reviewing Strata CLI commands, Express query endpoints, pagination, bisect integration, or React timeline and graph experiences."
---

# CLI, API, and UI

Build the product surfaces in the sequence and with the contracts in [STRATA.md](../../STRATA.md), especially sections 5, 9, 10, and 12. The CLI is the first usable surface; the web UI is built last.

## Procedure

1. Read the command, endpoint, or UI contract and identify the upstream data it depends on. Do not invent unavailable behavior to fill gaps.
2. Implement CLI commands with meaningful exit codes, progress on stderr, results on stdout, and `--json` support.
3. Validate API input with zod; paginate list responses and enforce query time and response size budgets.
4. Keep API database connections read-only. Report partial results explicitly rather than hiding timeouts or truncation.
5. For bisect, use a temporary worktree, enforce per-step timeouts, and clean it up on normal and abnormal exits.
6. For UI work, show lineage evidence and partial-data warnings, virtualize long histories, and cap graph rendering.
7. Add focused tests for the changed surface and verify it against representative indexed data.

## Review checklist

- Are input validation failures and operational failures explicit?
- Are pagination, time limits, and output caps enforced on every list path?
- Is correlation presented as suspect evidence, not causation?
- Can long histories or large graphs stall or overwhelm the client?
