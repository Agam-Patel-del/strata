// @ts-check

import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";

/**
 * Run a deterministic git command in a fixture repo.
 * @param {string} repo
 * @param {string[]} args
 * @param {Record<string, string>} [extraEnv]
 * @returns {string}
 */
export function runFixtureGit(repo, args, extraEnv = {}) {
  const result = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...extraEnv,
    },
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

/**
 * Helper to build deterministic Git repositories with fixed timestamps and authors.
 */
export class FixtureRepoBuilder {
  /** @param {string} repoPath */
  constructor(repoPath) {
    this.repoPath = repoPath;
    this.tick = 1_700_000_000;
    /** @type {string[]} */
    this.commits = [];

    mkdirSync(repoPath, { recursive: true });
    runFixtureGit(repoPath, ["init", "-q", "-b", "main"]);
    runFixtureGit(repoPath, ["config", "user.name", "Strata Fixture"]);
    runFixtureGit(repoPath, ["config", "user.email", "fixture@strata.example"]);
  }

  /**
   * @param {string} relPath
   * @param {string} content
   */
  write(relPath, content) {
    const target = join(this.repoPath, relPath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content, "utf8");
  }

  /**
   * @param {string} fromRel
   * @param {string} toRel
   */
  rename(fromRel, toRel) {
    const target = join(this.repoPath, toRel);
    mkdirSync(dirname(target), { recursive: true });
    renameSync(join(this.repoPath, fromRel), target);
  }

  /** @param {string} relPath */
  remove(relPath) {
    rmSync(join(this.repoPath, relPath), { force: true });
  }

  /**
   * @param {string} message
   * @returns {string}
   */
  commit(message) {
    this.tick += 60;
    const date = `${this.tick} +0000`;
    runFixtureGit(this.repoPath, ["add", "-A"]);
    runFixtureGit(this.repoPath, ["commit", "-q", "-m", message], {
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    });
    const oid = runFixtureGit(this.repoPath, ["rev-parse", "HEAD"]);
    this.commits.push(oid);
    return oid;
  }
}

/**
 * Build a deterministic repo covering edits, reformatting, and unchanged line shifts.
 * @param {string} repoPath
 */
export function buildEditsAndReformatFixture(repoPath) {
  const builder = new FixtureRepoBuilder(repoPath);
  builder.write(
    "math.js",
    [
      "export function add(a, b) {",
      "  return a + b;",
      "}",
      "",
      "export function multiply(x, y) {",
      "  const product = x * y;",
      "  return product;",
      "}",
    ].join("\n") + "\n",
  );
  const c1 = builder.commit("initial math functions");

  // Reformat multiply (comments + whitespace only) and keep add untouched
  builder.write(
    "math.js",
    [
      "// top comment shifting lines",
      "// second line",
      "export function add(a, b) {",
      "  return a + b;",
      "}",
      "",
      "export function multiply(firstNum, secondNum) {",
      "  // compute product",
      "  const total = firstNum * secondNum;",
      "  return total;",
      "}",
    ].join("\n") + "\n",
  );
  const c2 = builder.commit("reformat multiply and rename params");

  // Behavioral edit to add only
  builder.write(
    "math.js",
    [
      "// top comment shifting lines",
      "// second line",
      "export function add(a, b) {",
      "  if (a === undefined || b === undefined) return 0;",
      "  return a + b;",
      "}",
      "",
      "export function multiply(firstNum, secondNum) {",
      "  // compute product",
      "  const total = firstNum * secondNum;",
      "  return total;",
      "}",
    ].join("\n") + "\n",
  );
  const c3 = builder.commit("guard undefined in add");

  return { repoPath, commits: [c1, c2, c3] };
}

/**
 * Build a deterministic repo covering in-file renames, file renames, and cross-file moves.
 * @param {string} repoPath
 */
export function buildRenamesAndMovesFixture(repoPath) {
  const builder = new FixtureRepoBuilder(repoPath);
  builder.write(
    "helpers.js",
    [
      "export function formatCurrency(amount, currency) {",
      "  const rounded = Math.round(amount * 100) / 100;",
      "  const fixed = rounded.toFixed(2);",
      "  return `${currency} ${fixed}`;",
      "}",
      "",
      "export function computeDiscount(price, rate) {",
      "  if (rate <= 0) return 0;",
      "  const raw = price * rate;",
      "  const capped = Math.min(raw, price);",
      "  return Math.round(capped * 100) / 100;",
      "}",
      "",
      "export function clampRange(value, min, max) {",
      "  if (value < min) return min;",
      "  if (value > max) return max;",
      "  return value;",
      "}",
    ].join("\n") + "\n",
  );
  const c1 = builder.commit("add helper functions");

  // Tier 2 identical-body in-file rename + Tier 3 similarity in-file rename
  builder.write(
    "helpers.js",
    [
      "export function renderMoney(amount, currency) {",
      "  const rounded = Math.round(amount * 100) / 100;",
      "  const fixed = rounded.toFixed(2);",
      "  return `${currency} ${fixed}`;",
      "}",
      "",
      "export function calculateDiscount(price, rate) {",
      "  if (rate <= 0) return 0;",
      "  if (price <= 0) return 0;",
      "  const raw = price * rate;",
      "  const capped = Math.min(raw, price);",
      "  return Math.round(capped * 100) / 100;",
      "}",
      "",
      "export function clampRange(value, min, max) {",
      "  if (value < min) return min;",
      "  if (value > max) return max;",
      "  return value;",
      "}",
    ].join("\n") + "\n",
  );
  const c2 = builder.commit("rename formatCurrency and calculateDiscount");

  // Tier 4 cross-file move: move renderMoney out of helpers.js into money.js (not a whole-file git rename!)
  builder.write(
    "helpers.js",
    [
      "export function calculateDiscount(price, rate) {",
      "  if (rate <= 0) return 0;",
      "  if (price <= 0) return 0;",
      "  const raw = price * rate;",
      "  const capped = Math.min(raw, price);",
      "  return Math.round(capped * 100) / 100;",
      "}",
      "",
      "export function clampRange(value, min, max) {",
      "  if (value < min) return min;",
      "  if (value > max) return max;",
      "  return value;",
      "}",
    ].join("\n") + "\n",
  );
  builder.write(
    "money.js",
    [
      "export function renderMoney(amount, currency) {",
      "  const rounded = Math.round(amount * 100) / 100;",
      "  const fixed = rounded.toFixed(2);",
      "  return `${currency} ${fixed}`;",
      "}",
    ].join("\n") + "\n",
  );
  const c3 = builder.commit("extract renderMoney to money.js");

  // Tier 5 file rename: money.js -> billing/currency.js with small edit
  builder.remove("money.js");
  builder.write(
    "billing/currency.js",
    [
      "export function renderMoney(amount, currency) {",
      "  const safeAmount = Number(amount) || 0;",
      "  const rounded = Math.round(safeAmount * 100) / 100;",
      "  const fixed = rounded.toFixed(2);",
      "  return `${currency} ${fixed}`;",
      "}",
    ].join("\n") + "\n",
  );
  const c4 = builder.commit("move money.js to billing/currency.js");

  return { repoPath, commits: [c1, c2, c3, c4] };
}

/**
 * Build a deterministic repo covering symmetric splits, extract-function splits,
 * symmetric merges, and absorb merges.
 * @param {string} repoPath
 */
export function buildSplitsAndMergesFixture(repoPath) {
  const builder = new FixtureRepoBuilder(repoPath);
  builder.write(
    "orders.js",
    [
      "export function processOrder(order, taxRate) {",
      "  if (!order || !Array.isArray(order.items) || order.items.length === 0) {",
      "    throw new Error('empty order');",
      "  }",
      "  for (const item of order.items) {",
      "    if (item.qty <= 0 || item.price < 0) {",
      "      throw new Error('invalid item');",
      "    }",
      "  }",
      "  let subtotal = 0;",
      "  for (const item of order.items) {",
      "    subtotal += item.qty * item.price;",
      "  }",
      "  const discount = order.coupon ? subtotal * 0.1 : 0;",
      "  const taxed = (subtotal - discount) * (1 + taxRate);",
      "  return Math.round(taxed * 100) / 100;",
      "}",
      "",
      "export function parseHeader(rawLine) {",
      "  const trimmed = rawLine.trim();",
      "  const sep = trimmed.indexOf(':');",
      "  if (sep === -1) return null;",
      "  return { key: trimmed.slice(0, sep).trim(), value: trimmed.slice(sep + 1).trim() };",
      "}",
      "",
      "export function parseFooter(rawLine) {",
      "  const clean = rawLine.trim();",
      "  if (!clean.startsWith('#')) return null;",
      "  const tag = clean.slice(1).trim();",
      "  return { footerTag: tag, length: tag.length };",
      "}",
    ].join("\n") + "\n",
  );
  const c1 = builder.commit("initial orders and parsers");

  // Commit 2: Symmetric split of processOrder into validateOrder + calculateOrderTotal,
  // and symmetric merge of parseHeader + parseFooter into parseRecord
  builder.write(
    "orders.js",
    [
      "export function validateOrder(order) {",
      "  if (!order || !Array.isArray(order.items) || order.items.length === 0) {",
      "    throw new Error('empty order');",
      "  }",
      "  for (const item of order.items) {",
      "    if (item.qty <= 0 || item.price < 0) {",
      "      throw new Error('invalid item');",
      "    }",
      "  }",
      "  return true;",
      "}",
      "",
      "export function calculateOrderTotal(order, taxRate) {",
      "  let subtotal = 0;",
      "  for (const item of order.items) {",
      "    subtotal += item.qty * item.price;",
      "  }",
      "  const discount = order.coupon ? subtotal * 0.1 : 0;",
      "  const taxed = (subtotal - discount) * (1 + taxRate);",
      "  return Math.round(taxed * 100) / 100;",
      "}",
      "",
      "export function parseRecord(rawLine) {",
      "  const trimmed = rawLine.trim();",
      "  if (trimmed.startsWith('#')) {",
      "    const tag = trimmed.slice(1).trim();",
      "    return { footerTag: tag, length: tag.length };",
      "  }",
      "  const sep = trimmed.indexOf(':');",
      "  if (sep === -1) return null;",
      "  return { key: trimmed.slice(0, sep).trim(), value: trimmed.slice(sep + 1).trim() };",
      "}",
    ].join("\n") + "\n",
  );
  const c2 = builder.commit("split processOrder and merge parsers");

  // Commit 3: Extract-function split from calculateOrderTotal -> extractDiscount (into discounts.js)
  builder.write(
    "orders.js",
    [
      "import { computeDiscountAmount } from './discounts.js';",
      "",
      "export function validateOrder(order) {",
      "  if (!order || !Array.isArray(order.items) || order.items.length === 0) {",
      "    throw new Error('empty order');",
      "  }",
      "  for (const item of order.items) {",
      "    if (item.qty <= 0 || item.price < 0) {",
      "      throw new Error('invalid item');",
      "    }",
      "  }",
      "  return true;",
      "}",
      "",
      "export function calculateOrderTotal(order, taxRate) {",
      "  let subtotal = 0;",
      "  for (const item of order.items) {",
      "    subtotal += item.qty * item.price;",
      "  }",
      "  const discount = computeDiscountAmount(order, subtotal);",
      "  const taxed = (subtotal - discount) * (1 + taxRate);",
      "  return Math.round(taxed * 100) / 100;",
      "}",
      "",
      "export function parseRecord(rawLine) {",
      "  const trimmed = rawLine.trim();",
      "  if (trimmed.startsWith('#')) {",
      "    const tag = trimmed.slice(1).trim();",
      "    return { footerTag: tag, length: tag.length };",
      "  }",
      "  const sep = trimmed.indexOf(':');",
      "  if (sep === -1) return null;",
      "  return { key: trimmed.slice(0, sep).trim(), value: trimmed.slice(sep + 1).trim() };",
      "}",
    ].join("\n") + "\n",
  );
  builder.write(
    "discounts.js",
    [
      "export function computeDiscountAmount(order, subtotal) {",
      "  const discount = order.coupon ? subtotal * 0.1 : 0;",
      "  return Math.round(discount * 100) / 100;",
      "}",
    ].join("\n") + "\n",
  );
  const c3 = builder.commit("extract computeDiscountAmount to discounts.js");

  return { repoPath, commits: [c1, c2, c3] };
}

/**
 * Build a deterministic repo covering delete and re-add across separate commits.
 * @param {string} repoPath
 */
export function buildDeleteAndReaddFixture(repoPath) {
  const builder = new FixtureRepoBuilder(repoPath);
  builder.write(
    "hash.js",
    "export function quickHash(text) {\n  return text.length * 31;\n}\n",
  );
  const c1 = builder.commit("add quickHash");

  builder.remove("hash.js");
  const c2 = builder.commit("remove hash.js");

  builder.write(
    "hash.js",
    "export function quickHash(text) {\n  return text.length * 31;\n}\n",
  );
  const c3 = builder.commit("re-add quickHash");

  return { repoPath, commits: [c1, c2, c3] };
}

/**
 * Build a deterministic repo with a non-fast-forward merge commit.
 * @param {string} repoPath
 */
export function buildMergeCommitFixture(repoPath) {
  const builder = new FixtureRepoBuilder(repoPath);
  builder.write(
    "service.js",
    [
      "export function fetchItem(id, store) {",
      "  if (!id) return null;",
      "  const record = store.get(id);",
      "  if (!record) return null;",
      "  return { id, name: record.name, loaded: true };",
      "}",
    ].join("\n") + "\n",
  );
  const c1 = builder.commit("initial service");

  runFixtureGit(repoPath, ["checkout", "-q", "-b", "feature"]);
  builder.write(
    "service.js",
    [
      "export function loadItem(id, store) {",
      "  if (!id) return null;",
      "  const record = store.get(id);",
      "  if (!record) return null;",
      "  return { id, name: record.name, loaded: true, cached: false };",
      "}",
    ].join("\n") + "\n",
  );
  const cBranch = builder.commit("rename fetchItem to loadItem on branch");

  runFixtureGit(repoPath, ["checkout", "-q", "main"]);
  builder.write("README.md", "# Service\n");
  const cMain = builder.commit("docs on main");

  builder.tick += 60;
  const date = `${builder.tick} +0000`;
  runFixtureGit(
    repoPath,
    ["merge", "--no-ff", "-q", "-m", "merge feature branch", "feature"],
    {
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
    },
  );
  const cMerge = runFixtureGit(repoPath, ["rev-parse", "HEAD"]);

  return { repoPath, commits: [c1, cMain, cMerge], branchCommit: cBranch };
}
