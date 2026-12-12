import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { indexRepository, openDatabase, parseConfig } from "@strata/core";
import { buildLineage } from "@strata/lineage";
import { FixtureRepoBuilder } from "../../../fixtures/build-lineage-fixtures.js";
import { startServer } from "../src/index.js";

/** @type {Array<() => Promise<void>|void>} */
const cleanups = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("GET /api/file at a historical commit (H7)", () => {
  it("returns symbol ranges for that commit's content, not HEAD's", async () => {
    const repo = mkdtempSync(join(tmpdir(), "strata-srv-file-"));
    const dbDir = mkdtempSync(join(tmpdir(), "strata-srv-file-db-"));
    cleanups.push(() => rmSync(repo, { recursive: true, force: true }));
    cleanups.push(() => rmSync(dbDir, { recursive: true, force: true }));

    const builder = new FixtureRepoBuilder(repo);
    builder.write("lib.js", "export function stay(y) {\n  return y * 2;\n}\n");
    const c1 = builder.commit("c1");
    builder.write(
      "lib.js",
      "export function added() {\n  return 0;\n}\nexport function stay(y) {\n  return y * 2;\n}\n",
    );
    const c2 = builder.commit("c2: prepend a function");

    const dbPath = join(dbDir, "index.db");
    const db = openDatabase(dbPath);
    const config = parseConfig({});
    await indexRepository(db, repo, config);
    buildLineage(db, config);
    db.close();

    const handle = await startServer({ dbPath, repoPath: repo, port: 0 });
    cleanups.push(() => handle.close());
    const base = `http://127.0.0.1:${handle.port}`;

    const atC1 = await (
      await fetch(`${base}/api/file?path=lib.js&commit=${c1}`)
    ).json();
    expect(atC1.content).toBe(
      "export function stay(y) {\n  return y * 2;\n}\n",
    );
    expect(
      atC1.symbols.map((/** @type {any} */ s) => [
        s.qualifiedName,
        s.startLine,
        s.endLine,
      ]),
    ).toEqual([["stay", 1, 3]]);

    const atC2 = await (
      await fetch(`${base}/api/file?path=lib.js&commit=${c2}`)
    ).json();
    expect(
      atC2.symbols.map((/** @type {any} */ s) => [
        s.qualifiedName,
        s.startLine,
        s.endLine,
      ]),
    ).toEqual([
      ["added", 1, 3],
      ["stay", 4, 6],
    ]);

    const missing = await fetch(
      `${base}/api/file?path=lib.js&commit=${"a".repeat(40)}`,
    );
    expect(missing.status).toBe(404);
  });
});
