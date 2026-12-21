import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  indexRepository,
  indexSymbols,
  openDatabase,
  openReadOnlyDatabase,
  parseConfig,
} from "@strata/core";
import { buildLineage, resolveSymbolAtLocation } from "@strata/lineage";
import { analyzeRepository } from "@strata/analysis";
import {
  checkIndexReadable,
  createApp,
  createHostCheck,
  isLoopbackHost,
  startServer,
} from "../src/index.js";

/** @type {string[]} */
const tempDirs = [];

/** @param {string} prefix */
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * @param {string} repoDir
 * @param {Record<string, string>} files
 * @param {string} message
 * @param {number} ts
 * @returns {string}
 */
function commitFiles(repoDir, files, message, ts) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(repoDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, "utf8");
  }
  execFileSync("git", ["add", "-A"], { cwd: repoDir });
  const env = {
    ...process.env,
    GIT_AUTHOR_DATE: `${ts} +0000`,
    GIT_COMMITTER_DATE: `${ts} +0000`,
  };
  execFileSync("git", ["commit", "-m", message], { cwd: repoDir, env });
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoDir,
    encoding: "utf8",
  }).trim();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("HTTP query API server", () => {
  it("serves all endpoints, validates inputs, paginates results, enforces budgets, and meets latency targets", async () => {
    const repoDir = makeTempDir("strata-srv-repo-");
    const dbDir = makeTempDir("strata-srv-db-");
    const dbPath = join(dbDir, "index.db");

    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Server Test"], {
      cwd: repoDir,
    });
    execFileSync("git", ["config", "user.email", "srv@example.com"], {
      cwd: repoDir,
    });

    const t0 = 1_720_000_000;
    const c1 = commitFiles(
      repoDir,
      {
        "src/a.js": "export function compute(x) {\n  return x + 1;\n}\n",
        "src/b.js": "export function helper(x) {\n  return x * 2;\n}\n",
      },
      "feat: initial",
      t0,
    );
    const c2 = commitFiles(
      repoDir,
      {
        "src/a.js": "export function compute(x) {\n  return x + 2;\n}\n",
        "src/b.js": "export function helper(x) {\n  return x * 3;\n}\n",
      },
      "feat: change 2",
      t0 + 3600,
    );
    const c3 = commitFiles(
      repoDir,
      {
        "src/a.js": "export function compute(x) {\n  return x + 3;\n}\n",
        "src/b.js": "export function helper(x) {\n  return x * 4;\n}\n",
      },
      "fix: adjust compute (#7)",
      t0 + 7200,
    );

    const config = parseConfig({ cochange: { minSupport: 2 } });
    const rwDb = openDatabase(dbPath);
    try {
      await indexRepository(rwDb, repoDir, config);
      await indexSymbols(rwDb, repoDir, config);
      buildLineage(rwDb, config);
      await analyzeRepository(rwDb, repoDir, config);

      // Seed import_edges for dependency graph endpoint test
      rwDb
        .prepare(
          "INSERT INTO import_edges (from_path, to_path, resolved, added_seq, removed_seq) VALUES (?, ?, 1, ?, NULL)",
        )
        .run("src/a.js", "src/b.js", 3);
    } finally {
      rwDb.close();
    }

    const handle = await startServer({ dbPath, repoPath: repoDir, port: 0 });
    const baseUrl = `http://127.0.0.1:${handle.port}`;

    try {
      // 1. Status
      const statusRes = await fetch(`${baseUrl}/api/status`);
      expect(statusRes.status).toBe(200);
      const statusBody = await statusRes.json();
      expect(statusBody.commitCount).toBe(3);
      expect(statusBody.headOid).toBe(c3);

      // 2. Symbol resolution (valid, 404, 400)
      const symRes = await fetch(
        `${baseUrl}/api/symbol?path=${encodeURIComponent("src/a.js")}&line=1`,
      );
      expect(symRes.status).toBe(200);
      const symBody = await symRes.json();
      const symbolId = symBody.symbol.symbolId;
      expect(symBody.symbol.qualifiedName).toBe("compute");

      const sym404 = await fetch(
        `${baseUrl}/api/symbol?path=${encodeURIComponent("src/missing.js")}&line=1`,
      );
      expect(sym404.status).toBe(404);

      const sym400 = await fetch(`${baseUrl}/api/symbol?path=src/a.js&line=0`);
      expect(sym400.status).toBe(400);

      // 3. Symbol history pagination
      const histPage1 = await fetch(
        `${baseUrl}/api/symbol/${symbolId}/history?cursor=0&limit=2`,
      );
      expect(histPage1.status).toBe(200);
      const hp1 = await histPage1.json();
      expect(hp1.versions).toHaveLength(2);
      expect(hp1.hasMore).toBe(true);
      // Keyset cursor "<commit_seq>:<version_id>" of the last returned version.
      expect(hp1.nextCursor).toBe(
        `${hp1.versions[1].commit_seq}:${hp1.versions[1].id}`,
      );
      expect(hp1.totalVersions).toBe(3);

      const histPage2 = await fetch(
        `${baseUrl}/api/symbol/${symbolId}/history?cursor=${hp1.nextCursor}&limit=2`,
      );
      expect(histPage2.status).toBe(200);
      const hp2 = await histPage2.json();
      expect(hp2.versions).toHaveLength(1);
      expect(hp2.hasMore).toBe(false);
      expect(hp2.nextCursor).toBeNull();

      // Newest first, same versions in reverse.
      const desc = await (
        await fetch(
          `${baseUrl}/api/symbol/${symbolId}/history?limit=10&order=desc`,
        )
      ).json();
      expect(desc.versions.map((/** @type {any} */ v) => v.id)).toEqual(
        [...hp1.versions, ...hp2.versions]
          .map((/** @type {any} */ v) => v.id)
          .reverse(),
      );
      expect(
        (await fetch(`${baseUrl}/api/symbol/${symbolId}/history?cursor=bogus`))
          .status,
      ).toBe(400);

      // Invalid & missing symbol IDs
      expect((await fetch(`${baseUrl}/api/symbol/abc/history`)).status).toBe(
        400,
      );
      expect((await fetch(`${baseUrl}/api/symbol/999999/history`)).status).toBe(
        404,
      );

      // 4. Co-change
      const coRes = await fetch(`${baseUrl}/api/symbol/${symbolId}/cochange`);
      expect(coRes.status).toBe(200);
      const coBody = await coRes.json();
      expect(coBody.items.length).toBe(1);
      expect(coBody.items[0].path).toBe("src/b.js");

      // 5. Suspects
      const susRes = await fetch(`${baseUrl}/api/symbol/${symbolId}/suspects`);
      expect(susRes.status).toBe(200);
      const susBody = await susRes.json();
      expect(susBody.label).toBe("suspect");
      expect(susBody.suspects.length).toBeGreaterThan(0);
      expect(susBody.suspects[0].label).toBe("suspect");
      expect(susBody.suspects[0].evidence.length).toBeGreaterThan(0);

      // `since` is any revision; one git or the index does not know is an error.
      /** @param {string} since */
      const suspectsSince = (since) =>
        fetch(
          `${baseUrl}/api/symbol/${symbolId}/suspects?since=${encodeURIComponent(since)}`,
        );
      const sinceHead = await suspectsSince("HEAD");
      expect(sinceHead.status).toBe(200);
      const sinceHeadOids = (await sinceHead.json()).suspects.map(
        (/** @type {any} */ s) => s.commitOid,
      );
      expect(sinceHeadOids).toEqual([c3]);
      expect(
        (await (await suspectsSince(c3.slice(0, 8))).json()).suspects.map(
          (/** @type {any} */ s) => s.commitOid,
        ),
      ).toEqual([c3]);
      expect((await suspectsSince("no-such-rev")).status).toBe(400);
      expect((await suspectsSince("0".repeat(40))).status).toBe(400);

      // 6. Commit detail
      const commitRes = await fetch(`${baseUrl}/api/commit/${c1}`);
      expect(commitRes.status).toBe(200);
      const commitBody = await commitRes.json();
      expect(commitBody.commit.oid).toBe(c1);
      expect((await fetch(`${baseUrl}/api/commit/bad`)).status).toBe(400);
      expect(
        (await fetch(`${baseUrl}/api/commit/${"0".repeat(40)}`)).status,
      ).toBe(404);

      // 7. Dependency graph & commits & symbol diff
      const depRes = await fetch(
        `${baseUrl}/api/graph/dependencies?commit=${c3}`,
      );
      expect(depRes.status).toBe(200);
      const depBody = await depRes.json();
      expect(depBody.edges).toEqual([
        { from: "src/a.js", to: "src/b.js", resolved: true, sinceSeq: 3 },
      ]);
      expect(depBody.nodes).toEqual(["src/a.js", "src/b.js"]);

      const commitsRes = await fetch(
        `${baseUrl}/api/commits?cursor=0&limit=10`,
      );
      expect(commitsRes.status).toBe(200);
      const commitsBody = await commitsRes.json();
      expect(commitsBody.commits).toHaveLength(3);

      const latestVersionId = hp2.versions[0].id;
      const firstVersionId = hp1.versions[0].id;
      const diffRes = await fetch(
        `${baseUrl}/api/symbol/${symbolId}/diff?toVersion=${latestVersionId}`,
      );
      expect(diffRes.status).toBe(200);
      const diffBody = await diffRes.json();
      expect(diffBody.beforeSource).toContain("x + 2");
      expect(diffBody.afterSource).toContain("x + 3");

      // Arbitrary 2-version diff (v1 -> v3)
      const diffAnyRes = await fetch(
        `${baseUrl}/api/symbol/${symbolId}/diff?fromVersion=${firstVersionId}&toVersion=${latestVersionId}`,
      );
      expect(diffAnyRes.status).toBe(200);
      const diffAnyBody = await diffAnyRes.json();
      expect(diffAnyBody.beforeSource).toContain("x + 1");
      expect(diffAnyBody.afterSource).toContain("x + 3");

      // Files & file content endpoints
      const filesRes = await fetch(`${baseUrl}/api/files`);
      expect(filesRes.status).toBe(200);
      const filesBody = await filesRes.json();
      expect(
        filesBody.items.some(
          (/** @type {{ path: string }} */ f) => f.path === "src/a.js",
        ),
      ).toBe(true);

      const fileRes = await fetch(
        `${baseUrl}/api/file?path=${encodeURIComponent("src/a.js")}`,
      );
      expect(fileRes.status).toBe(200);
      const fileBody = await fileRes.json();
      expect(fileBody.content).toContain("compute");
      expect(fileBody.symbols.length).toBeGreaterThanOrEqual(1);

      // 8. Query latency check (p95 well under 200ms / 300ms targets)
      const histLatencies = [];
      const coLatencies = [];
      for (let i = 0; i < 30; i++) {
        const t1 = performance.now();
        await fetch(`${baseUrl}/api/symbol/${symbolId}/history`);
        histLatencies.push(performance.now() - t1);

        const t2 = performance.now();
        await fetch(`${baseUrl}/api/symbol/${symbolId}/cochange`);
        coLatencies.push(performance.now() - t2);
      }
      histLatencies.sort((a, b) => a - b);
      coLatencies.sort((a, b) => a - b);
      const p95Hist = histLatencies[Math.floor(histLatencies.length * 0.95)];
      const p95Co = coLatencies[Math.floor(coLatencies.length * 0.95)];
      expect(p95Hist).toBeLessThan(200);
      expect(p95Co).toBeLessThan(300);

      // Confirm c2 OID was valid
      expect(c2).toMatch(/^[0-9a-f]{40}$/);
    } finally {
      await handle.close();
    }

    // 9. Verify response size cap & time budget set partial: true
    const roDb = openReadOnlyDatabase(dbPath);
    try {
      const resolved = resolveSymbolAtLocation(roDb, {
        path: "src/a.js",
        line: 1,
      });
      const symId = resolved.symbol?.symbolId ?? 1;
      const app = createApp({
        db: roDb,
        queryBudgetMs: -1,
        maxResponseBytes: 300,
      });
      /** @type {import("node:http").Server} */
      const srv = await new Promise((res) => {
        const s = app.listen(0, "127.0.0.1", () => res(s));
      });
      try {
        const port = /** @type {import("node:net").AddressInfo} */ (
          srv.address()
        ).port;
        const res = await fetch(
          `http://127.0.0.1:${port}/api/symbol/${symId}/history`,
        );
        const body = await res.json();
        expect(body.partial).toBe(true);

        // An expired budget stops every list query before its first row: the
        // answer says so and its cursor resumes where it stopped.
        const headOid = /** @type {{ oid: string }} */ (
          roDb
            .prepare("SELECT oid FROM commits ORDER BY seq DESC LIMIT 1")
            .get()
        ).oid;
        for (const path of [
          `/api/symbol/${symId}/cochange`,
          `/api/symbol/${symId}/suspects`,
          `/api/commit/${headOid}`,
          "/api/graph/dependencies?cursor=0",
          "/api/commits?cursor=0&limit=5",
          `/api/file?path=src/a.js`,
        ]) {
          const r = await fetch(`http://127.0.0.1:${port}${path}`);
          expect(r.status, path).toBe(200);
          expect((await r.json()).partial, path).toBe(true);
        }
        const commitsPage = await fetch(
          `http://127.0.0.1:${port}/api/commits?cursor=0&limit=5`,
        ).then((r) => r.json());
        expect(commitsPage.commits).toEqual([]);
        expect(commitsPage.hasMore).toBe(true);
        expect(commitsPage.nextCursor).toBe("0");
      } finally {
        await /** @type {Promise<void>} */ (
          new Promise((res) => srv.close(() => res()))
        );
      }

      // With time to spare, complete answers are not labeled partial, and a
      // response over the byte cap keeps the longest list prefix that fits.
      const roomy = createApp({ db: roDb, queryBudgetMs: 60_000 });
      const capped = createApp({
        db: roDb,
        queryBudgetMs: 60_000,
        maxResponseBytes: 400,
      });
      /** @type {import("node:http").Server[]} */
      const servers = await Promise.all(
        [roomy, capped].map(
          (a) =>
            new Promise((res) => {
              const s = a.listen(0, "127.0.0.1", () => res(s));
            }),
        ),
      );
      try {
        const [roomyPort, cappedPort] = servers.map(
          (s) =>
            /** @type {import("node:net").AddressInfo} */ (s.address()).port,
        );
        for (const path of [
          `/api/symbol/${symId}/cochange`,
          `/api/symbol/${symId}/suspects`,
          "/api/graph/dependencies?cursor=0",
          "/api/commits?cursor=0&limit=5",
          `/api/file?path=src/a.js`,
        ]) {
          const r = await fetch(`http://127.0.0.1:${roomyPort}${path}`);
          expect((await r.json()).partial, path).toBe(false);
        }
        const full = await fetch(
          `http://127.0.0.1:${roomyPort}/api/commits?cursor=0&limit=50`,
        ).then((r) => r.json());
        const cappedRes = await fetch(
          `http://127.0.0.1:${cappedPort}/api/commits?cursor=0&limit=50`,
        );
        const cappedText = await cappedRes.text();
        const cappedBody = JSON.parse(cappedText);
        expect(Buffer.byteLength(cappedText, "utf8")).toBeLessThanOrEqual(400);
        expect(cappedBody.truncated).toBe(true);
        expect(cappedBody.partial).toBe(true);
        const kept = cappedBody.commits.length;
        expect(kept).toBeGreaterThan(0);
        expect(kept).toBeLessThan(full.commits.length);
        expect(cappedBody.commits).toEqual(full.commits.slice(0, kept));
        // One more commit would not have fit.
        const oneMore = JSON.stringify({
          ...cappedBody,
          commits: full.commits.slice(0, kept + 1),
        });
        expect(Buffer.byteLength(oneMore, "utf8")).toBeGreaterThan(400);
      } finally {
        await Promise.all(
          servers.map(
            (s) =>
              /** @type {Promise<void>} */ (
                new Promise((res) => s.close(() => res()))
              ),
          ),
        );
      }
    } finally {
      roDb.close();
    }
  });
});

describe("several repositories in one server", () => {
  /**
   * An indexed one-commit repository.
   * @param {string} prefix
   * @param {string} source
   */
  async function indexedRepo(prefix, source) {
    const repoDir = makeTempDir(prefix);
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
    execFileSync("git", ["config", "user.name", "Multi Test"], {
      cwd: repoDir,
    });
    execFileSync("git", ["config", "user.email", "multi@example.com"], {
      cwd: repoDir,
    });
    const head = commitFiles(
      repoDir,
      { "src/a.js": source },
      "init",
      1_720_000_000,
    );
    const dbPath = join(makeTempDir(`${prefix}db-`), "index.db");
    const db = openDatabase(dbPath);
    try {
      const config = parseConfig({});
      await indexRepository(db, repoDir, config);
      buildLineage(db, config);
      await analyzeRepository(db, repoDir, config);
    } finally {
      db.close();
    }
    return { repoDir, dbPath, head };
  }

  it("lists the repositories, routes each one's API by ID, and answers /api for the default", async () => {
    const one = await indexedRepo(
      "strata-multi-one-",
      "export function one() {\n  return 1;\n}\n",
    );
    const two = await indexedRepo(
      "strata-multi-two-",
      "export function two() {\n  return 2;\n}\nexport function more() {\n  return 3;\n}\n",
    );
    const repos = [
      { id: "r1", name: "one", path: one.repoDir, dbPath: one.dbPath },
      { id: "r2", name: "two", path: two.repoDir, dbPath: two.dbPath },
      {
        id: "gone",
        name: "gone",
        path: "/nowhere",
        dbPath: join(makeTempDir("strata-multi-gone-"), "index.db"),
      },
    ];
    const handle = await startServer({ repos, defaultRepoId: "r2", port: 0 });
    const base = `http://127.0.0.1:${handle.port}`;
    try {
      const list = await (await fetch(`${base}/api/repos`)).json();
      expect(list.defaultRepoId).toBe("r2");
      expect(
        list.repos.map((/** @type {any} */ r) => [
          r.id,
          r.available,
          r.isDefault,
        ]),
      ).toEqual([
        ["r1", true, false],
        ["r2", true, true],
        ["gone", false, false],
      ]);
      expect(list.repos[0].commitCount).toBe(1);
      expect(list.repos[1].liveSymbols).toBe(2);

      const s1 = await (await fetch(`${base}/api/r/r1/status`)).json();
      const s2 = await (await fetch(`${base}/api/r/r2/status`)).json();
      expect(s1.headOid).toBe(one.head);
      expect(s2.headOid).toBe(two.head);
      const sDefault = await (await fetch(`${base}/api/status`)).json();
      expect(sDefault.headOid).toBe(two.head);

      const sym = await (
        await fetch(`${base}/api/r/r1/symbol?path=src/a.js&line=2`)
      ).json();
      expect(sym.symbol.qualifiedName).toBe("one");

      const unknown = await fetch(`${base}/api/r/nope/status`);
      expect(unknown.status).toBe(404);
      const missing = await fetch(`${base}/api/r/gone/status`);
      expect(missing.status).toBe(404);
      expect((await missing.json()).error).toMatch(/Index not found/);
      const badRoute = await fetch(`${base}/api/r/r1/nothing-here`);
      expect(badRoute.status).toBe(404);
    } finally {
      await handle.close();
    }
  });

  it("serves only requests addressed to a name it is known by", async () => {
    const one = await indexedRepo(
      "strata-multi-host-",
      "export function one() {\n  return 1;\n}\n",
    );
    const handle = await startServer({
      dbPath: one.dbPath,
      repoPath: one.repoDir,
      port: 0,
      allowedHosts: ["strata.test"],
    });
    /** @param {string} host */
    const statusWithHost = (host) =>
      new Promise((resolveStatus, reject) => {
        const req = http.get(
          {
            host: "127.0.0.1",
            port: handle.port,
            path: "/api/status",
            headers: { host },
          },
          (res) => {
            res.resume();
            resolveStatus(res.statusCode);
          },
        );
        req.on("error", reject);
      });
    try {
      expect(await statusWithHost(`127.0.0.1:${handle.port}`)).toBe(200);
      expect(await statusWithHost(`localhost:${handle.port}`)).toBe(200);
      expect(await statusWithHost(`[::1]:${handle.port}`)).toBe(200);
      expect(await statusWithHost(`strata.test:${handle.port}`)).toBe(200);
      // A rebinding page's own domain, resolved to 127.0.0.1.
      expect(await statusWithHost(`attacker.example:${handle.port}`)).toBe(403);
      expect(await statusWithHost("strata.test.attacker.example")).toBe(403);
    } finally {
      await handle.close();
    }
  });

  it("tells a readable index from a missing, corrupt or empty one", async () => {
    const one = await indexedRepo(
      "strata-multi-readable-",
      "export function one() {\n  return 1;\n}\n",
    );
    expect(checkIndexReadable(one.dbPath)).toBeNull();

    const dir = makeTempDir("strata-unreadable-");
    expect(checkIndexReadable(join(dir, "missing.db"))).toMatch(/not found/);
    const corrupt = join(dir, "corrupt.db");
    writeFileSync(corrupt, "not a database, just text\n".repeat(200));
    expect(checkIndexReadable(corrupt)).toMatch(/not a database/);
    const empty = join(dir, "empty.db");
    openDatabase(empty).close();
    // Migrated but never indexed has the tables: readable.
    expect(checkIndexReadable(empty)).toBeNull();
    // A valid SQLite file that is not a Strata index.
    const scratch = openDatabase(join(dir, "scratch.db"));
    const Database = /** @type {any} */ (scratch).constructor;
    scratch.close();
    const foreign = join(dir, "foreign.db");
    const other = new Database(foreign);
    other.exec("CREATE TABLE t (x)");
    other.close();
    expect(checkIndexReadable(foreign)).toMatch(/no such table/);
  });

  it("checks Host headers by name, port and binding", () => {
    const loopback = createHostCheck("127.0.0.1");
    expect(loopback("127.0.0.1:3141")).toBe(true);
    expect(loopback("LOCALHOST")).toBe(true);
    expect(loopback("app.localhost:3141")).toBe(true);
    expect(loopback("192.168.1.20:3141")).toBe(true);
    expect(loopback(undefined)).toBe(false);
    expect(loopback("")).toBe(false);
    expect(loopback("[::1")).toBe(false);
    expect(loopback(`${hostname()}:3141`)).toBe(false);
    expect(loopback("evil.example")).toBe(false);

    const everywhere = createHostCheck("0.0.0.0", ["dev.box"]);
    expect(everywhere(`${hostname()}:3141`)).toBe(true);
    expect(everywhere(`${hostname()}.local`)).toBe(true);
    expect(everywhere("dev.box:80")).toBe(true);
    expect(everywhere("evil.example")).toBe(false);

    expect(createHostCheck("studio.lan")("studio.lan:3141")).toBe(true);

    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("127.8.9.10")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(isLoopbackHost("192.168.1.20")).toBe(false);
  });

  it("rejects with a clear error when the port is already in use", async () => {
    const one = await indexedRepo(
      "strata-multi-port-",
      "export function one() {\n  return 1;\n}\n",
    );
    const first = await startServer({
      dbPath: one.dbPath,
      repoPath: one.repoDir,
      port: 0,
    });
    try {
      await expect(
        startServer({
          dbPath: one.dbPath,
          repoPath: one.repoDir,
          port: first.port,
        }),
      ).rejects.toThrow(/already in use/);
    } finally {
      await first.close();
    }
  });
});
