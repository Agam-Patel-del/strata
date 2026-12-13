// @ts-check

// Sample commits for the held-out lineage set.
//
//   node eval/real/sample.js <repo> [--count N] [--seed S]
//
// Writes eval/ground-truth/heldout-<repo>.json: unlabeled scopes (commit, paths,
// subject) for someone who did not work on the matcher to label by hand, following
// eval/real/LABELING.md. `node eval/real/run.js --held-out` scores the scopes marked
// labeled. The file is never overwritten, so labels are not lost.
//
// The choice uses git alone, never Strata's output, so it is not biased toward cases
// Strata handles. Candidates are first-parent commits of the pinned SHA, compared
// with their first parent (rename detection on), that change 1 to 4 JS/TS source
// files and 4 to 150 lines in them, and that are not in the development set
// (real-*.json). Half are drawn from commits that rename a source file and half from
// commits that both add and delete lines, each shuffled with a seeded generator: the
// same repo, count and seed always give the same sample.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { git, pinnedRepos, prepareRepo } from "../../bench/repos.js";

const groundTruthDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "ground-truth",
);
const SOURCE = /\.(?:[cm]?jsx?|[cm]?tsx?)$/;
const EXCLUDED = /(?:^|\/)(?:node_modules|dist|build)\/|\.min\.js$|\.d\.ts$/;
const MAX_FILES = 4;
const MIN_LINES = 4;
const MAX_LINES = 150;

/**
 * The new path of a numstat path field: `a => b`, or `pre{a => b}post`.
 * @param {string} field
 * @returns {{ path: string, renamed: boolean }}
 */
export function numstatNewPath(field) {
  const braced = field.match(/^(.*)\{(.*) => (.*)\}(.*)$/);
  if (braced) {
    const path = `${braced[1]}${braced[3]}${braced[4]}`.replace(/\/\//g, "/");
    return { path, renamed: true };
  }
  const plain = field.split(" => ");
  return plain.length === 2
    ? { path: plain[1], renamed: true }
    : { path: field, renamed: false };
}

/**
 * Seeded generator (mulberry32).
 * @param {number} seed
 */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @template T
 * @param {T[]} items
 * @param {() => number} next
 */
function shuffle(items, next) {
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** @param {string} text */
function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

/**
 * @typedef {{ commit: string, subject: string, paths: string[], renamed: boolean, added: number, deleted: number, lines: number, sourceFiles: number, binary: boolean }} Candidate
 */

/**
 * Stream the first-parent log with numstat; one candidate per commit.
 * @param {string} repoDir
 * @param {string} sha
 * @returns {Promise<Candidate[]>}
 */
async function candidates(repoDir, sha) {
  const child = spawn(
    "git",
    [
      "log",
      "--first-parent",
      "--diff-merges=first-parent",
      "-M",
      "--numstat",
      "--format=%x00%H%x09%s",
      sha,
    ],
    { cwd: repoDir, stdio: ["ignore", "pipe", "inherit"] },
  );
  /** @type {Candidate[]} */
  const out = [];
  /** @type {Candidate|null} */
  let current = null;
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    if (line.startsWith("\u0000")) {
      if (current) out.push(current);
      const [commit, ...subject] = line.slice(1).split("\t");
      current = {
        commit,
        subject: subject.join("\t"),
        paths: [],
        renamed: false,
        added: 0,
        deleted: 0,
        lines: 0,
        sourceFiles: 0,
        binary: false,
      };
      continue;
    }
    if (!current || !line) continue;
    const [add, del, ...rest] = line.split("\t");
    const { path, renamed } = numstatNewPath(rest.join("\t"));
    if (!SOURCE.test(path) || EXCLUDED.test(path)) continue;
    current.sourceFiles += 1;
    if (add === "-" || del === "-") {
      current.binary = true;
      continue;
    }
    current.added += Number(add);
    current.deleted += Number(del);
    current.lines += Number(add) + Number(del);
    current.renamed ||= renamed;
    current.paths.push(path);
  }
  if (current) out.push(current);
  const code = await new Promise((resolve) => child.on("close", resolve));
  if (code !== 0) throw new Error(`git log failed with exit code ${code}`);
  return out;
}

async function main() {
  const args = process.argv.slice(2);
  const name = args[0];
  /** @param {string} flag @param {number} fallback */
  const option = (flag, fallback) => {
    const i = args.indexOf(flag);
    return i >= 0 ? Number(args[i + 1]) : fallback;
  };
  const count = option("--count", 10);
  const seed = option("--seed", 1);
  if (!name || !Number.isInteger(count) || count < 1) {
    console.error(
      "usage: node eval/real/sample.js <repo> [--count N] [--seed S]",
    );
    process.exit(2);
  }
  const repo = pinnedRepos().find((r) => r.name === name);
  if (!repo)
    throw new Error(`no pinned repo named ${name} in bench/repos.json`);
  const target = join(groundTruthDir, `heldout-${name}.json`);
  if (existsSync(target)) {
    console.error(`${target} exists; delete it first to sample again.`);
    process.exit(1);
  }

  /** Commits already in the development set. */
  const seen = new Set();
  for (const file of readdirSync(groundTruthDir)) {
    if (!file.startsWith("real-") || !file.endsWith(".json")) continue;
    const gt = JSON.parse(readFileSync(join(groundTruthDir, file), "utf8"));
    for (const scope of gt.scopes ?? []) seen.add(scope.commit);
  }

  const repoDir = prepareRepo(repo);
  const all = (await candidates(repoDir, repo.sha)).filter(
    (c) =>
      !seen.has(c.commit) &&
      !c.binary &&
      c.sourceFiles >= 1 &&
      c.sourceFiles <= MAX_FILES &&
      c.lines >= MIN_LINES &&
      c.lines <= MAX_LINES,
  );
  // Paths that exist in the commit (a deleted file has no new side to label).
  /** @param {Candidate} c */
  const livePaths = (c) =>
    c.paths.filter((path) => {
      try {
        git(["cat-file", "-e", `${c.commit}:${path}`], repoDir);
        return true;
      } catch {
        return false;
      }
    });
  const next = random(hash(`${name}:${seed}`));
  const renames = shuffle(
    all.filter((c) => c.renamed),
    next,
  );
  const rewrites = shuffle(
    all.filter((c) => !c.renamed && c.added > 0 && c.deleted > 0),
    next,
  );
  /** @type {Array<Candidate & { live: string[] }>} */
  const picked = [];
  /** @param {Candidate[]} pool @param {number} want */
  const take = (pool, want) => {
    for (const c of pool) {
      if (picked.length >= want) return;
      if (picked.some((p) => p.commit === c.commit)) continue;
      const live = livePaths(c);
      if (live.length > 0) picked.push({ ...c, live });
    }
  };
  take(renames, Math.ceil(count / 2));
  take(rewrites, count);
  take(renames, count); // too few rewrites: fill with renames

  const order = new Map(all.map((c, i) => [c.commit, i]));
  picked.sort(
    (a, b) => (order.get(b.commit) ?? 0) - (order.get(a.commit) ?? 0),
  );
  const file = {
    name,
    sha: repo.sha,
    labeledBy: null,
    sampled: {
      by: "eval/real/sample.js",
      seed,
      count,
      candidates: { renames: renames.length, rewrites: rewrites.length },
    },
    scopes: picked.map((c) => ({
      commit: c.commit,
      paths: c.live,
      note: c.subject,
      labeled: false,
      transitions: [],
      births: [],
    })),
  };
  writeFileSync(target, JSON.stringify(file, null, 2) + "\n");
  console.log(
    `${target}: ${picked.length} scopes (${picked.filter((c) => c.renamed).length} with a rename) from ${renames.length} rename and ${rewrites.length} rewrite candidates`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
