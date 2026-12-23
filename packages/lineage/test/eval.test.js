import { describe, expect, it } from "vitest";
import { runEvaluation } from "../../../eval/run.js";

describe("lineage evaluation baseline", () => {
  // Runs the whole evaluation twice, which can pass the local 15 s default when the
  // full suite loads the machine; 60 s is the limit CI already uses.
  it("beats git log -L on rename/move recall and produces deterministic metrics", async () => {
    const first = await runEvaluation({
      writeResult: false,
      printTable: false,
    });
    const second = await runEvaluation({
      writeResult: false,
      printTable: false,
    });

    expect(first).toEqual(second);
    expect(first.totalTransitions).toBeGreaterThanOrEqual(100);
    expect(first.strata.overall.f1).toBeGreaterThanOrEqual(0.95);
    expect(first.strata.renameMove.recall).toBeGreaterThan(
      first.baselines.gitLogL.renameMoveRecall,
    );
    expect(first.strata.nonLinkChecks.violations).toBe(0);
  }, 60_000);
});
