import { describe, expect, it } from "vitest";
import { runAnalysisEvaluation } from "../../../eval/run.js";

describe("analysis evaluation baseline (M4)", () => {
  it("achieves high top-k suspect hit rates, excludes mass commits, and attaches evidence to every suspect", async () => {
    const report = await runAnalysisEvaluation({
      writeResult: false,
      printTable: false,
    });

    expect(report.suspectCases).toBe(3);
    expect(report.hitRate.top1).toBe(1);
    expect(report.hitRate.top3).toBe(1);
    expect(report.hitRate.top5).toBe(1);

    expect(report.invariants.totalSuspectRows).toBeGreaterThan(0);
    expect(report.invariants.suspectsLabeledSuspect).toBe(
      report.invariants.totalSuspectRows,
    );
    expect(report.invariants.suspectsWithEvidence).toBe(
      report.invariants.totalSuspectRows,
    );
    expect(report.invariants.decoyRank1Violations).toBe(0);

    expect(report.classification.accuracy).toBe(1);
    expect(report.cochangeExclusions.excluded).toBe(
      report.cochangeExclusions.expected,
    );
  });
});
