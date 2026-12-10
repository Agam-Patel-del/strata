---
name: git-history-extraction
description: "Use when implementing or reviewing Strata Git history extraction, streamed git log parsing, cat-file access, commit/file-change storage, checkpoints, or resume behavior."
---

# Git History Extraction

Implement and review the Git-facing history pipeline in accordance with [STRATA.md](../../STRATA.md), especially sections 2, 6, 7, and 8.

## Procedure

1. Read the relevant requirements and check the current package boundaries and tests before editing.
2. Keep Git I/O on `spawn` with streamed stdout/stderr. Never use `exec`/`execSync`, buffer complete history, or split a full output string.
3. Parse NUL-delimited records incrementally and preserve arbitrary path bytes/characters; handle root, merge, shallow, empty, submodule, and symlink cases.
4. Apply file and time limits. Surface Git process errors and inactivity timeouts; record skipped or malformed inputs as structured issues.
5. Persist using prepared statements and batched transactions. Make checkpoints and writes resumable, idempotent, and deterministic.
6. Add fixture and failure-path tests for the behavior changed. Verify an interrupted run against an uninterrupted run where practical.
7. Report measured memory and throughput for scale claims; do not claim a target passed without a benchmark.

## Review checklist

- Are stdout and stderr drained and process `error`/`close` events handled?
- Can a large commit or unusual path break parsing or exceed configured bounds?
- Are checkpoint boundaries consistent with durable batch writes?
- Are skips and errors visible instead of silently omitted?
