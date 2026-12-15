// @ts-check

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  listRegisteredRepos,
  registerRepo,
  registryPath,
  repoIdForPath,
  unregisterRepo,
} from "../src/index.js";

describe("repository registry", () => {
  /** @type {string} */
  let home;
  /** @type {string|undefined} */
  let previous;
  beforeEach(() => {
    previous = process.env.STRATA_HOME;
    home = mkdtempSync(join(tmpdir(), "strata-registry-"));
    process.env.STRATA_HOME = home;
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.STRATA_HOME;
    else process.env.STRATA_HOME = previous;
    rmSync(home, { recursive: true, force: true });
  });

  it("records each repository once, refreshed by a later index, sorted by name", () => {
    expect(listRegisteredRepos()).toEqual([]);
    registerRepo({
      repoPath: "/work/zeta",
      dbPath: "/work/zeta/.strata/index.db",
      indexedAt: new Date("2026-01-01T00:00:00Z"),
    });
    registerRepo({
      repoPath: "/work/alpha/",
      dbPath: "/idx/alpha.db",
      indexedAt: new Date("2026-01-02T00:00:00Z"),
    });
    registerRepo({
      repoPath: "/work/zeta",
      dbPath: "/work/zeta/.strata/index.db",
      indexedAt: new Date("2026-01-03T00:00:00Z"),
    });
    const repos = listRegisteredRepos();
    expect(repos.map((r) => [r.name, r.path, r.indexedAt])).toEqual([
      ["alpha", "/work/alpha", "2026-01-02T00:00:00.000Z"],
      ["zeta", "/work/zeta", "2026-01-03T00:00:00.000Z"],
    ]);
    expect(repos[0].id).toBe(repoIdForPath("/work/alpha"));
    expect(repoIdForPath("/work/alpha")).toBe(repoIdForPath("/work/alpha/"));
    expect(repoIdForPath("/work/alpha")).not.toBe(repoIdForPath("/work/zeta"));
  });

  it("removes by path or ID, and reports when nothing matched", () => {
    registerRepo({ repoPath: "/a", dbPath: "/a.db" });
    registerRepo({ repoPath: "/b", dbPath: "/b.db" });
    expect(unregisterRepo("/a")?.path).toBe("/a");
    expect(unregisterRepo(repoIdForPath("/b"))?.path).toBe("/b");
    expect(unregisterRepo("/missing")).toBeNull();
    expect(listRegisteredRepos()).toEqual([]);
  });

  it("treats an unreadable or malformed registry as empty", () => {
    writeFileSync(registryPath(), "{ not json");
    expect(listRegisteredRepos()).toEqual([]);
    writeFileSync(
      registryPath(),
      JSON.stringify({ repos: [{ id: 1 }, null, "x"] }),
    );
    expect(listRegisteredRepos()).toEqual([]);
    registerRepo({ repoPath: "/c", dbPath: "/c.db" });
    expect(listRegisteredRepos().map((r) => r.path)).toEqual(["/c"]);
  });
});
