// @ts-check

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  indexRepository,
  openDatabase,
  openReadOnlyDatabase,
  parseConfig,
} from "../packages/core/src/index.js";
import {
  buildLineage,
  getSymbolHistory,
  resolveSymbolAtLocation,
} from "../packages/lineage/src/index.js";
import {
  analyzeRepository,
  getCochangeForSymbol,
} from "../packages/analysis/src/index.js";

/**
 * Feed commits into a git repo via `git fast-import` for fast deterministic scale benchmarks.
 * @param {string} repoDir
 * @param {number} startIdx
 * @param {number} count
 * @param {boolean} [fromExisting]
 */
function fastImportCommits(repoDir, startIdx, count, fromExisting = false) {
  const lines = [];
  const baseTs = 1_700_000_000;
  for (let i = 0; i < count; i++) {
    const idx = startIdx + i;
    const ts = baseTs + idx * 60;
    const mod = idx % 10;
    const bodyA = `export function compute${mod}(x) {\n  return x + ${idx};\n}\nexport function helper${mod}(y) {\n  return y * ${(idx % 7) + 1};\n}\n`;
    const bodyB = `export function util${mod}(z) {\n  return z - ${idx};\n}\n`;

    lines.push(`commit refs/heads/main`);
    lines.push(`mark :${idx + 1}`);
    lines.push(`author Bench Bot <bench@strata.local> ${ts} +0000`);
    lines.push(`committer Bench Bot <bench@strata.local> ${ts} +0000`);
    const msg =
      idx % 15 === 0
        ? `fix: adjust compute${mod} (#${idx})`
        : `feat: update module ${mod} step ${idx}`;
    lines.push(`data ${Buffer.byteLength(msg)}`);
    lines.push(msg);
    if (i === 0 && fromExisting) {
      lines.push(`from refs/heads/main^0`);
    }
    lines.push(`M 100644 inline src/mod${mod}.js`);
    lines.push(`data ${Buffer.byteLength(bodyA)}`);
    lines.push(bodyA);
    lines.push(`M 100644 inline src/util${mod}.js`);
    lines.push(`data ${Buffer.byteLength(bodyB)}`);
    lines.push(bodyB);
  }

  const res = spawnSync("git", ["fast-import", "--quiet"], {
    cwd: repoDir,
    input: lines.join("\n") + "\n",
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`git fast-import failed: ${res.stderr}`);
  }
}

/**
 * @param {number[]} values
 * @param {number} p
 */
function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

async function runBenchmark() {
  const tempRoot = mkdtempSync(join(tmpdir(), "strata-bench-"));
  const repoDir = join(tempRoot, "repo");
  const dbPath = join(tempRoot, "index.db");

  try {
    execFileSync("git", ["init", "-b", "main", repoDir]);
    fastImportCommits(repoDir, 0, 1_400, false);

    const config = parseConfig({ cochange: { minSupport: 3 } });
    let peakRssBytes = process.memoryUsage().rss;
    const sampleTimer = setInterval(() => {
      const rss = process.memoryUsage().rss;
      if (rss > peakRssBytes) peakRssBytes = rss;
    }, 100);
    sampleTimer.unref();

    const db = openDatabase(dbPath);
    const fullStart = performance.now();
    try {
      await indexRepository(db, repoDir, config);
      buildLineage(db, config);
      await analyzeRepository(db, repoDir, config);
    } finally {
      clearInterval(sampleTimer);
      const finalRss = process.memoryUsage().rss;
      if (finalRss > peakRssBytes) peakRssBytes = finalRss;
    }
    const fullElapsedMs = performance.now() - fullStart;
    const commitsPerSec = 1_400 / (fullElapsedMs / 1000);

    // Incremental 100-commit benchmark
    fastImportCommits(repoDir, 1_400, 100, true);
    const incStart = performance.now();
    await indexRepository(db, repoDir, config);
    buildLineage(db, config);
    await analyzeRepository(db, repoDir, config);
    const incElapsedMs = performance.now() - incStart;
    db.close();

    const dbSizeBytes = statSync(dbPath).size;

    // Query latency benchmark on read-only DB
    const roDb = openReadOnlyDatabase(dbPath);
    const histLatencies = [];
    const coLatencies = [];
    try {
      const resolved = resolveSymbolAtLocation(roDb, {
        path: "src/mod0.js",
        line: 1,
      });
      const symId = resolved.symbol?.symbolId ?? 1;

      for (let i = 0; i < 50; i++) {
        const t1 = performance.now();
        getSymbolHistory(roDb, symId);
        histLatencies.push(performance.now() - t1);

        const t2 = performance.now();
        getCochangeForSymbol(roDb, symId);
        coLatencies.push(performance.now() - t2);
      }
    } finally {
      roDb.close();
    }

    const report = {
      commitsIndexed: 1_500,
      fullIndexMs: Number(fullElapsedMs.toFixed(1)),
      commitsPerSec: Number(commitsPerSec.toFixed(1)),
      incremental100CommitsMs: Number(incElapsedMs.toFixed(1)),
      peakRssMb: Number((peakRssBytes / 1_048_576).toFixed(2)),
      dbSizeKb: Number((dbSizeBytes / 1024).toFixed(1)),
      historyQueryMs: {
        p50: Number(percentile(histLatencies, 0.5).toFixed(3)),
        p95: Number(percentile(histLatencies, 0.95).toFixed(3)),
      },
      cochangeQueryMs: {
        p50: Number(percentile(coLatencies, 0.5).toFixed(3)),
        p95: Number(percentile(coLatencies, 0.95).toFixed(3)),
      },
    };

    console.log("Strata Scale & Latency Benchmark:");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

await runBenchmark();
