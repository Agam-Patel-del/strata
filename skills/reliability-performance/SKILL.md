---
name: reliability-performance
description: "Use when implementing or reviewing Strata backpressure, memory/time limits, worker recycling, crash recovery, incremental indexing, fault injection, or large-repository benchmarks."
---

# Reliability and Performance

Treat the “does not crash” contract in [STRATA.md](../../STRATA.md) section 8 and the performance targets in section 13 as requirements, not aspirations.

## Procedure

1. Identify the resource or failure mode and the affected pipeline stage; review existing config, issue records, checkpoints, and tests.
2. Establish explicit bounds for queues, caches, blob/file/commit size, parse/query duration, and in-flight work. Ensure producers apply backpressure.
3. Define observable degradation: record issues, preserve resumability, and expose partial data where relevant. Never substitute silent success.
4. Add deterministic fault-injection or scale tests for the changed limit, timeout, worker, checkpoint, or recovery path.
5. Measure the relevant resource or latency against a named target. Keep benchmark inputs pinned and comparable.
6. Document changed limits and user-visible degradation in the relevant project documentation.

## Review checklist

- Can memory or time still grow with repository size without a configured bound?
- Does worker/Git/process failure leave the index resumable and diagnosable?
- Are cleanup and signal paths covered?
- Do measurements demonstrate the claimed improvement or acceptance target?
