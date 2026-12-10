---
name: symbol-lineage
description: "Use when implementing or reviewing TypeScript/JavaScript symbol extraction, tree-sitter workers, blob caching, hashes, symbol identity, or Strata lineage matching and scoring."
---

# Symbol Extraction and Lineage

Follow [STRATA.md](../../STRATA.md), especially sections 2, 6, 7, 8, 11, and 16. The extractor and lineage output are durable data contracts; changes to them require explicit versioning and evaluation.

## Procedure

1. Confirm which stage is changing: parsing/cache (M2) or identity/matching (M3). Read the applicable schema and existing fixtures.
2. For parsing changes, preserve bounded blob reads, parse timeouts, worker isolation, and `tree.delete()` cleanup. Keep workers away from SQLite writes.
3. For extractor-output changes, update the extractor version and add tests for expected output and cache behavior.
4. For matching changes, preserve the tier order, bound candidate generation, use stored sketches, and provide a score and human-readable evidence for every edge.
5. Keep state checkpointed and output ordering deterministic. Record limit-driven fallbacks as index issues.
6. Add fixture cases for the affected behavior, then run the evaluation corpus and report metric deltas for lineage/scoring changes.

## Review checklist

- Does exact identity remain distinct from a symbol version snapshot?
- Are similarity candidates bounded and compared only where appropriate?
- Are rename, move, split, and merge decisions evidenced rather than inferred silently?
- Are changes to schema or extractor output versioned and migrations handled?
- Does evaluation show whether precision/recall changed?
