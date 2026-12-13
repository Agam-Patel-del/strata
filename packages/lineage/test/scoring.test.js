import { describe, expect, it } from "vitest";
import { parseConfig } from "@strata/core";
import {
  baseName,
  computeLineageConfigHash,
  decodeSketch,
  encodeSketch,
  estimateContainment,
  estimateMinhashJaccard,
  parentContext,
  positionProximity,
  scoreSymbolPair,
  signatureSimilarity,
  splitIdentifierTokens,
} from "../src/index.js";

/**
 * @param {number} offset
 * @returns {number[]}
 */
function makePatternSketch(offset) {
  return Array.from({ length: 64 }, (_, index) => index + offset);
}

describe("lineage scoring primitives", () => {
  it("encodes and decodes 64-element MinHash sketches losslessly", () => {
    const sketch = Array.from(
      { length: 64 },
      (_, index) => (index * 2654435761) >>> 0,
    );
    const encoded = encodeSketch(sketch);
    expect(encoded).toHaveLength(256);
    expect(decodeSketch(encoded)).toEqual(sketch);
  });

  it("estimates MinHash Jaccard and containment", () => {
    const sketchA = makePatternSketch(0);
    const sketchB = sketchA.map((val, idx) => (idx < 32 ? val : val + 1000));

    expect(estimateMinhashJaccard(sketchA, sketchA)).toBe(1);
    expect(estimateMinhashJaccard(sketchA, sketchB)).toBe(0.5);

    const containment = estimateContainment(sketchB, 40, sketchA, 100);
    expect(containment.jaccard).toBe(0.5);
    expect(containment.containment).toBeCloseTo(1, 2);
  });

  it("extracts parent context, base names, and identifier subtokens", () => {
    expect(parentContext("greet")).toBe("");
    expect(parentContext("User.greet")).toBe("User");
    expect(parentContext("App.User.greet")).toBe("App.User");
    expect(parentContext("<anon@values:1>")).toBe("values");
    expect(parentContext("<anon@<module>:1>")).toBe("");

    expect(baseName("User.greet")).toBe("greet");
    expect(baseName("greet")).toBe("greet");
    expect(baseName("<anon@values:1>")).toBe("<anon@values:1>");

    expect(splitIdentifierTokens("calculateTaxAmount")).toEqual([
      "calculate",
      "tax",
      "amount",
    ]);
    expect(splitIdentifierTokens("parse_HTTP_header")).toEqual([
      "parse",
      "http",
      "header",
    ]);
  });

  it("scores signature similarity, position proximity, and combined similarity", () => {
    const config = parseConfig({});
    const baseSketch = makePatternSketch(10);
    const oldSym = {
      qualifiedName: "OrderService.calculateTax",
      kind: "method",
      startLine: 10,
      endLine: 25,
      signatureHash: "sig-1",
      bodyHash: "body-1",
      normalizedHash: "norm-1",
      sketch: baseSketch,
      tokenCount: 40,
    };
    const sameSig = { ...oldSym };
    expect(signatureSimilarity(oldSym, sameSig)).toBe(1);

    const movedSameName = {
      ...oldSym,
      qualifiedName: "BillingService.calculateTax",
      signatureHash: "sig-2",
    };
    expect(signatureSimilarity(oldSym, movedSameName)).toBe(0.6);

    const renamed = {
      ...oldSym,
      qualifiedName: "OrderService.computeTax",
      signatureHash: "sig-3",
      bodyHash: "body-2",
      normalizedHash: "norm-2",
      startLine: 14,
    };
    expect(signatureSimilarity(oldSym, renamed)).toBeGreaterThan(0.1);
    expect(positionProximity(oldSym, renamed, 100, 100)).toBeCloseTo(0.96, 2);

    const sameFileScore = scoreSymbolPair(
      oldSym,
      renamed,
      config.lineage.weights,
      {
        crossFile: false,
        oldMaxLine: 100,
        newMaxLine: 100,
      },
    );
    expect(sameFileScore.bodySimilarity).toBe(1);
    expect(sameFileScore.score).toBeGreaterThan(0.8);

    const crossFileScore = scoreSymbolPair(
      oldSym,
      renamed,
      config.lineage.weights,
      {
        crossFile: true,
      },
    );
    expect(crossFileScore.positionProximity).toBe(0);
    expect(crossFileScore.score).toBeGreaterThan(0.8);
  });

  it("produces deterministic config hashes that change when lineage config changes", () => {
    const a = computeLineageConfigHash(parseConfig({}));
    const b = computeLineageConfigHash(parseConfig({}));
    const c = computeLineageConfigHash(
      parseConfig({ lineage: { similarityThreshold: 0.75 } }),
    );
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});

describe("qualified name splitting", () => {
  it("ignores dots inside brackets and quoted callback labels", () => {
    expect(baseName('describe("a.b").it("uses x.y")')).toBe('it("uses x.y")');
    expect(parentContext('describe("a.b").it("uses x.y")')).toBe(
      'describe("a.b")',
    );
    expect(baseName('it("say \\"a.b\\"")')).toBe('it("say \\"a.b\\"")');
    expect(parentContext("Ky.#fetch")).toBe("Ky");
    expect(baseName("<anon@delay:1>.handleAbort")).toBe("handleAbort");
    expect(parentContext("<anon@delay:1>.handleAbort")).toBe("<anon@delay:1>");
    expect(parentContext("<anon@create.result:1>")).toBe("create.result");
    expect(baseName("<anon@create.result:1>")).toBe("<anon@create.result:1>");
  });
});
