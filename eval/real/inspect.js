// @ts-check

// Labeling aid for the real-repository lineage evaluation.
//
//   node eval/real/inspect.js <repo.git> <index.db> <path> <qualifiedName>
//
// Prints, for one symbol at HEAD, the evidence a labeler needs to write its true
// history: Strata's version chain (commit, path, name, edge type), the commits
// `git log -L :<name>:<path> --first-parent` reports, and the first-parent commits
// that add or remove the name anywhere (pickaxe), which is where moves and renames
// across files show up. Disagreements must be settled by reading the diffs; the
// labels go into eval/real/<repo>.json.

import { spawnSync } from "node:child_process";
import { openReadOnlyDatabase } from "../../packages/core/src/index.js";

const [repo, dbPath, path, name] = process.argv.slice(2);
if (!repo || !dbPath || !path || !name) {
  console.error(
    "usage: inspect.js <repo.git> <index.db> <path> <qualifiedName>",
  );
  process.exit(2);
}

/** @param {string[]} args */
function git(args) {
  const res = spawnSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return res.status === 0 ? res.stdout : `(git failed: ${res.stderr.trim()})`;
}

const db = openReadOnlyDatabase(dbPath);
const state = /** @type {{ symbol_id: number }|undefined} */ (
  db
    .prepare(
      "SELECT symbol_id FROM lineage_state WHERE path = ? AND qualified_name = ?",
    )
    .get(path, name)
);
console.log(`# ${path} ${name}`);
if (!state) {
  console.log("Strata: no symbol at HEAD with that path and name");
} else {
  const rows = db
    .prepare(
      `SELECT sv.id, c.oid, c.seq, sv.path, sv.qualified_name,
              (SELECT group_concat(e.type, ',') FROM lineage_edges e WHERE e.to_version = sv.id) AS types
       FROM symbol_versions sv JOIN commits c ON c.oid = sv.commit_oid
       WHERE sv.symbol_id = ? ORDER BY c.seq`,
    )
    .all(state.symbol_id);
  console.log(`Strata symbol ${state.symbol_id}: ${rows.length} versions`);
  for (const r of /** @type {any[]} */ (rows)) {
    console.log(
      `  ${r.oid.slice(0, 10)} seq=${r.seq} ${r.path} ${r.qualified_name} [${r.types ?? "birth"}]`,
    );
  }
}

const shortName = name.split(".").at(-1) ?? name;
console.log(`\ngit log -L :${shortName}:${path} --first-parent`);
const logL = git([
  "log",
  "--first-parent",
  "--format=%h %ad %s",
  "--date=short",
  "--no-patch",
  `-L:${shortName}:${path}`,
]);
console.log(
  logL
    .split("\n")
    .filter((l) => /^[0-9a-f]{7,} /.test(l))
    .map((l) => `  ${l}`)
    .join("\n"),
);

console.log(`\npickaxe -S${shortName} (first-parent, JS/TS files)`);
const pick = git([
  "log",
  "--first-parent",
  "--format=%h %ad %s",
  "--date=short",
  "--name-status",
  `-S${shortName}`,
  "--",
  "*.js",
  "*.ts",
  "*.mjs",
]);
console.log(
  pick
    .split("\n")
    .filter(Boolean)
    .slice(0, 80)
    .map((l) => `  ${l}`)
    .join("\n"),
);
