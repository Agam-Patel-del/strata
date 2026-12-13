import { describe, expect, it } from "vitest";
import { classifySymbolVersion } from "../src/classify.js";

/** @param {Partial<import("../src/classify.js").VersionRow>} over */
const version = (over) =>
  /** @type {import("../src/classify.js").VersionRow} */ ({
    id: 2,
    symbol_id: 1,
    commit_oid: "b",
    commit_seq: 2,
    path: "a.js",
    qualified_name: "f",
    kind: "function",
    start_line: 1,
    end_line: 3,
    signature_hash: "sig-new",
    body_hash: "body",
    normalized_hash: "norm-new",
    body_normalized_hash: "bnorm",
    change_class: null,
    ...over,
  });

describe("signature vs behavior classification", () => {
  const prev = version({
    id: 1,
    commit_oid: "a",
    commit_seq: 1,
    signature_hash: "sig-old",
    normalized_hash: "norm-old",
  });
  const edge = [
    { from_version: 1, to_version: 2, type: "modified", score: 0.9 },
  ];
  const priors = new Map([[1, prev]]);

  it("is signature when only the signature changed", () => {
    expect(classifySymbolVersion(version({}), edge, priors)).toBe("signature");
  });

  it("is behavior when the body changed along with the signature", () => {
    expect(
      classifySymbolVersion(
        version({ body_normalized_hash: "bnorm-changed" }),
        edge,
        priors,
      ),
    ).toBe("behavior");
  });

  it("keeps the previous rule for versions without a body hash", () => {
    expect(
      classifySymbolVersion(
        version({ body_normalized_hash: null }),
        edge,
        priors,
      ),
    ).toBe("signature");
  });
});

describe("classification rules version", () => {
  it("reclassifies every version when the rules changed", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { indexRepository, openDatabase, parseConfig } =
      await import("@strata/core");
    const { buildLineage } = await import("@strata/lineage");
    const { classifyChanges } = await import("../src/classify.js");
    const { FixtureRepoBuilder } =
      await import("../../../fixtures/build-lineage-fixtures.js");
    const repo = mkdtempSync(join(tmpdir(), "strata-classify-"));
    const db = openDatabase(":memory:");
    try {
      const builder = new FixtureRepoBuilder(repo);
      builder.write("a.js", "export function f(a) {\n  return a + 1;\n}\n");
      builder.commit("c1");
      builder.write("a.js", "export function f(a) {\n  return a + 2;\n}\n");
      builder.commit("c2");
      const config = parseConfig({});
      await indexRepository(db, repo, config);
      buildLineage(db, config);
      classifyChanges(db, config);
      const classes = () =>
        db
          .prepare("SELECT change_class FROM symbol_versions ORDER BY id")
          .all()
          .map((/** @type {any} */ r) => r.change_class);
      const expected = classes();
      expect(expected).toEqual(["add", "behavior"]);

      // An index classified under older rules.
      db.prepare("UPDATE symbol_versions SET change_class = 'format'").run();
      db.prepare(
        "UPDATE meta SET value = '1' WHERE key = 'analysis_classify_version'",
      ).run();
      classifyChanges(db, config);
      expect(classes()).toEqual(expected);
    } finally {
      db.close();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("identifier-only edits (M2)", () => {
  it("classes a changed reference as behavior and a consistent local rename as refactor", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { indexRepository, openDatabase, parseConfig } =
      await import("@strata/core");
    const { buildLineage } = await import("@strata/lineage");
    const { classifyChanges } = await import("../src/classify.js");
    const { FixtureRepoBuilder } =
      await import("../../../fixtures/build-lineage-fixtures.js");
    const steps = [
      "export function f(a, b, c) {\n  const s = a + b;\n  return g(s);\n}\n",
      "export function f(a, b, c) {\n  const s = a + c;\n  return g(s);\n}\n",
      "export function f(a, b, c) {\n  const s = a + c;\n  return h(s);\n}\n",
      "export function f(a, b, c) {\n  const t = a + c;\n  return h(t);\n}\n",
      "export function f(a, b, c) {\n  const t = a + c; // sum\n  return h( t );\n}\n",
    ];
    const repo = mkdtempSync(join(tmpdir(), "strata-m2-"));
    const db = openDatabase(":memory:");
    try {
      const builder = new FixtureRepoBuilder(repo);
      for (const [i, src] of steps.entries()) {
        builder.write("f.js", src);
        builder.commit(`step ${i}`);
      }
      const config = parseConfig({});
      await indexRepository(db, repo, config);
      buildLineage(db, config);
      classifyChanges(db, config);
      expect(
        db
          .prepare(
            "SELECT change_class FROM symbol_versions ORDER BY commit_seq",
          )
          .all()
          .map((/** @type {any} */ r) => r.change_class),
      ).toEqual(["add", "behavior", "behavior", "refactor", "format"]);
    } finally {
      db.close();
      rmSync(repo, { recursive: true, force: true });
    }
  });
});
