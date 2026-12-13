# @strata/analysis

Stage 4 / M4 analysis engine for Strata:

- **Change classification** (`classifyChanges`, `classifySymbolVersion`, `getCommitChangeSummary`): classifies `symbol_versions` into `add`, `format`, `signature`, `behavior`, `rename`, `move`, or `refactor` (plus `delete` summaries) using normalized AST hashes and lineage edges.
- **Bounded co-change mining** (`mineCochange`, `getCochangeForSymbol`, `getCochangeForFile`): streams commits into SQLite in bounded batches, excludes commits exceeding `maxFilesPerCommitForCochange` and mass format/rename commits, and computes recency-decayed `support`, `confidence_ab`, `confidence_ba`, and `weight`.
- **Refactor attribution** (`getRefactorAttribution`): walks a symbol's lineage and ranks structural commits by lines moved, symbols touched, and split/merge edges.
- **SZZ & regression suspects** (`runSzz`, `computeSuspects`, `getSuspectsForSymbol`): improved SZZ via bounded `spawn("git", ...)` ignoring whitespace/comment/format/refactor commits and following renames, combined with behavior, proximity, churn, and co-change signals. Ranking answers "what caused the regression I see now": recency leads (it is the best predictor on the real-repository corpus) and the other evidence orders older changes. Every result is explicitly labeled `"suspect"` with structured `evidence`.
