---
name: analysis-evaluation
description: "Use when implementing or reviewing Strata change classification, co-change mining, refactor attribution, SZZ regression suspects, evaluation data, or matching/scoring experiments."
---

# Analysis and Evaluation

Use [STRATA.md](../../STRATA.md), especially sections 8, 9, 11, and 12. Strata reports evidence and association; it must not claim causation outside the specified bisect workflow.

## Procedure

1. Identify the analysis output and its input contracts before changing classification, co-change, attribution, or suspect ranking.
2. Keep aggregation bounded and stream results into SQLite or process bounded chunks. Exclude mass format/rename commits and over-cap commits as specified.
3. Preserve support, directional confidence, weight, and the evidence items needed to explain a result.
4. Call regression results “suspects”; ignore formatting/comment-only changes and pure refactors for SZZ attribution where required.
5. Add deterministic tests for both positive cases and exclusions, and update evaluation labels only with pinned, reproducible evidence.
6. Run the evaluation runner for heuristic/scoring changes and report metric deltas and any limitations.

## Review checklist

- Is the output evidence-backed and labeled without causal overstatement?
- Are aggregation bounds and exclusions covered by tests?
- Can the evaluation be reproduced from pinned inputs?
- Do reported metrics distinguish edge types and suspect top-k performance?
