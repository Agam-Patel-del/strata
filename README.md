# Strata

Strata reconstructs how a codebase came to be what it is. Git tells you what
changed in a file; Strata follows each **function, method and class** through
its history: when it was born, every change to it (and what kind of change),
renames and moves across files, splits and merges, what tends to change with
it, and which commits are the likely **suspects** for a regression.

The product and engineering specification, `STRATA.md`, is kept out of version
control; this README and the package READMEs describe what is built.

## Status

Strata is usable today on **JavaScript and TypeScript** repositories
(`.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`, `.cts`). Indexing,
incremental re-indexing, every CLI command, the HTTP API and the web UI work
end to end. Known limits are listed [below](#known-limits).

## Requirements

- Node.js 22 or newer
- pnpm 10
- Git 2.31 or newer on `PATH`
- Disk for the index: roughly 1-30x the size of the repository's `.git/objects`
  (React: 2 GB index for a 1.2 GB object store; small repositories have higher
  ratios)

## Install

```sh
git clone https://github.com/Agam-Patel-del/strata strata
cd strata
pnpm install
pnpm build          # builds the web UI; needed only for `strata serve`
```

The CLI is `packages/cli/src/bin.js`. To run it as `strata` from anywhere,
put a small launcher in a directory on your `PATH` (here `~/.local/bin`):

```sh
printf '#!/bin/sh\nexec node "%s/packages/cli/src/bin.js" "$@"\n' "$PWD" > ~/.local/bin/strata
chmod +x ~/.local/bin/strata
```

The launcher runs the clone, so `git pull` updates the command; rerun
`pnpm install` and `pnpm build` after pulling. Delete the file to uninstall.

## Quick start

```sh
# 1. Index a repository (first run reads all history; later runs add only new commits)
strata index ~/code/my-app

# 2. Pick any line inside a function and see that function's history
strata history ~/code/my-app src/server/routes.ts:42

# 3. What usually changes together with it
strata cochange ~/code/my-app src/server/routes.ts:42

# 4. Which commits are the likely suspects if it is broken now
strata suspects ~/code/my-app src/server/routes.ts:42

# 5. Browse every indexed repository in the web UI
strata serve                    # then open http://127.0.0.1:3141
```

The index is written to `<repo>/.strata/index.db`. Git will show `.strata/` as
untracked; ignore it locally with:

```sh
echo ".strata/" >> ~/code/my-app/.git/info/exclude
```

or keep the index elsewhere with `--db <path>` (pass the same `--db` to every
command).

## Commands

Every command accepts `--json` (machine-readable output on stdout). Progress
and messages go to stderr. Exit codes: `0` ok, `1` error, `2` invalid
arguments, `3` not found.

A `<path>:<line>` target is any line inside the symbol you mean, as of the
indexed HEAD. The path may be relative to the repository root
(`src/a.ts`, `./src/a.ts`) or absolute inside the repository.

### `strata index <repo>`

Builds or updates the index: history, symbols, lineage, then analysis
(change classes, co-change, imports, SZZ, suspects).

| Option                         | Meaning                                                              |
| ------------------------------ | -------------------------------------------------------------------- |
| `--db <path>`                  | Index file (default `<repo>/.strata/index.db`)                       |
| `--since <rev>`                | Start history after this revision (skip older history)               |
| `--history first-parent\|full` | Follow first-parent history (default) or every commit                |
| `--workers <n>`                | Parse worker count (default: automatic, sized to the memory budget)  |
| `--reindex`                    | Drop history, lineage and analysis and rebuild (parse cache is kept) |
| `--log-level <level>`          | JSON logs on stderr; `info` adds progress heartbeats every 5 s       |

- **Run it again after you pull or commit.** Only new commits are processed
  (express: 2 new commits in 0.3 s).
- **Interrupting is safe.** Ctrl-C stops at the next checkpoint; the next run
  continues from there. A killed process loses only the batch in progress.
- **History rewritten** (rebase, force-push)? Strata detects it and asks for
  `--reindex`.
- The run ends with a summary of issues it recorded (files it could not parse
  fully, skipped commits, and so on). They are expected on real repositories;
  see `strata status`.

### `strata status <repo>`

Indexed HEAD versus repository HEAD, stages not yet caught up, and recorded
issues by kind.

### `strata history <repo> <path>:<line>`

The symbol's versions, newest first, each with its change class and location.
`--limit <n>` (default 50), `--oldest-first`, and `--cursor <c>` to continue
from the `More: --cursor …` line a page prints.

```text
History for res.send (#7968, function), 2 of 36 versions, newest first:
  [behavior] af2961f4 lib/response.js:126-223 (res.send)
  [behavior] 9a34acf0 lib/response.js:126-222 (res.send)
  More: --cursor 3900:23539
```

### `strata cochange <repo> <path>:<line>`

Symbols that changed in the same commits, ranked by a recency-weighted score.
`support` is how many commits changed both; `conf` is the share of this
symbol's commits that also changed the partner. `--limit <n>` (default 25).

### `strata suspects <repo> <path>:<line>`

Commits ranked as likely sources of a regression in this symbol, each with the
evidence behind its score (recent behavior change, SZZ links from later bug
fixes, author churn, co-change activity). Recent commits that changed the
symbol's file but not the symbol follow its own changes, marked "Same file", and
a commit over the co-change file limit counts half as recent. `--since <rev>` keeps suspects at or
after a revision (a commit, tag, branch or `HEAD~n`); one git cannot resolve
exits 2, and one outside the indexed history exits 3. `--limit <n>` (default 20).

Suspects are **correlations, not proof**: use them to decide where to look
first, then confirm with `strata bisect`.

### `strata bisect <repo> --good <rev> --bad <rev> --cmd "<command>"`

Runs `git bisect run` in a temporary worktree (your working tree is never
touched) and reports the first commit where `<command>` exits non-zero.
`--timeout <ms>` per step (default 30000). This is the only command that says
a commit _introduced_ a failure.

```sh
strata bisect ~/code/my-app --good v2.3.0 --bad HEAD --cmd "npm test -- parser"
```

### `strata serve [repo]`

Starts the web UI and HTTP API for **every repository you have indexed**;
switch between them in the UI. With `<repo>`, the UI opens on that one.
`--port <n>` (default 3141), `--host <addr>` (default 127.0.0.1). Indexes are
opened read-only, so you can keep the server running and re-run
`strata index` in another terminal. If the port is taken (another
`strata serve` is still running), it says so and exits; stop the other one or
pass `--port`. An index that cannot be read (corrupt, or not a Strata index)
is reported at startup and listed as unavailable in the UI; if it is the
`<repo>` you named, or none can be read, `serve` exits with an error.

The server has no authentication: anyone who can reach it can read the source
of every served repository. It answers only requests addressed to an IP
address, `localhost` or the `--host` name, so a web page that points its own
domain at your machine (DNS rebinding) is refused. To reach it by another name,
pass `--allow-host <name>` (repeatable). A `--host` other machines can reach,
such as `0.0.0.0`, prints a warning.

The UI needs `pnpm build` once; without it, only the API is served.

### `strata repos`

Lists the repositories `strata index` has recorded (in `~/.strata/repos.json`,
or `$STRATA_HOME/repos.json`). `strata repos remove <path>` forgets one; its
index file is left in place.

### `strata eval`

Runs the evaluation harness on the synthetic corpus (for development).

## Web UI

Open `http://127.0.0.1:3141` after `strata serve`:

- **Repository switcher** (top left): every repository you have indexed.
  The URL keeps the repository, symbol and view, so links and the back button
  work.
- **Overview**: the repository's totals, its history of symbol changes month
  by month (stacked by change class), the most reworked symbols and the latest
  changes. Click any symbol to open it.
- **Search**: press Ctrl-K (Cmd-K on macOS) to find any function, class or
  file.
- **History**: the symbol's _timeline_: one row per version, newest on top,
  each marked with its change class and size change. The top suspects carry a
  numbered badge; renames, moves, splits and merges are tagged.
  Pick a version (or use arrow keys / j and k) to see its commit, why Strata
  linked it to the previous version, and a diff between any two versions.
- **Replay**: press the Replay button in the timeline (or `p`) to watch
  the function evolve from its birth to today, one version at a time, at ½× to
  4× speed. Switch the diff to **Typing** to watch each change being typed:
  the cursor moves to it, selects and deletes what went away and types what
  came in. Press `?` for every keyboard shortcut.
- **Source**, **Co-change** (what changes with it) and **Imports** (its file's
  importers and imports, as of the selected version's commit).
- **Suspects** (right column): ranked commits, each with the evidence behind
  its score.
- **More room**: hide the files panel with `[` and the suspects with `]` (or
  the arrow in each panel's header); a slim strip brings each one back.
- **Data badge** (top right): says when what you are looking at is partial and
  why; click it for the index's health.

The HTTP endpoints are listed in [packages/server/README.md](./packages/server/README.md).

## Reading the results

**Change classes** (one per version):

| Class       | Meaning                                                     |
| ----------- | ----------------------------------------------------------- |
| `add`       | The symbol first appears                                    |
| `behavior`  | The code changed in a way that can change behavior          |
| `signature` | Only the parameters or return type changed                  |
| `format`    | Whitespace, comments or formatting only                     |
| `refactor`  | Restructured: split, merged, or locals renamed consistently |
| `rename`    | Same code under a new name                                  |
| `move`      | Same code in a different file                               |
| `delete`    | The symbol was removed                                      |

**Lineage links** carry a type (`modified`, `renamed`, `moved`, `split`,
`merged`), a score, and a human-readable reason, shown in the UI's evidence
panel and in `--json` output. On hand-labeled commits from express, ky and zod,
links are 100% precise and find 97.6% of the true transitions.

Symbols without a declared name get stable synthetic names: functions assigned
to a path use the path (`app.listen`, `Foo.prototype.bar`), test callbacks use
the call and string (`describe("parse").it("rejects empty input")`), and other
anonymous functions are numbered within their parent (`<anon@parent:1>`).

## Configuration

Optional `<repo>/strata.config.json`; every value has a default. Common ones:

```json
{
  "history": { "mode": "first-parent", "since": null },
  "limits": {
    "maxBlobBytes": 1048576,
    "maxFilesPerCommitForSymbols": 5000,
    "memoryBudgetMb": 1024
  },
  "analysis": {
    "bugFixKeywords": [
      "fix",
      "fixes",
      "fixed",
      "bug",
      "regression",
      "hotfix",
      "patch",
      "defect",
      "crash"
    ]
  },
  "exclude": [
    "node_modules/**",
    "dist/**",
    "build/**",
    "**/*.min.js",
    "**/package-lock.json",
    "**/pnpm-lock.yaml",
    "**/yarn.lock",
    "**/bun.lockb"
  ]
}
```

The values above are the defaults. Every setting, with its default and allowed
range, is in [packages/core/src/config/index.js](./packages/core/src/config/index.js).
Changing a lineage setting rebuilds lineage on the next `strata index` (no
re-parsing); changing history settings asks for `--reindex`.

## Known limits

- **Languages:** JavaScript and TypeScript only.
- **Memory:** on small machines, lower `limits.memoryBudgetMb` or `--workers`.
- **Skipped input:** files over 1 MiB, binary, minified and vendored files,
  and commits touching over 5,000 files are not parsed. They are recorded as
  issues (`strata status`) and flagged in the UI, never silently dropped.
- **Unparseable or heavily rewritten code:** lineage keeps the last good
  version and shows a score; heavily rewritten functions may start a new
  history instead of linking to the old one.
- **Suspects** rank evidence; they do not prove a cause. Only `strata bisect`
  does that.
- **Branches:** history follows first parents by default (merged branches
  appear as their merge commit).

## Troubleshooting

- **`index` says history was rewritten:** run `strata index <repo> --reindex`.
- **`history` finds no symbol at a line:** the line is outside any function or
  class at the indexed HEAD; run `strata index` first if you have new commits.
- **`serve` warns that the UI is not built:** run `pnpm build` in the Strata
  checkout.
- **`serve` says the port is already in use:** another `strata serve` is still
  running. Stop it (Ctrl-C in its terminal) or use `--port`.
- **A repository is missing from the UI's repo list:** run `strata index` on it
  once (repositories indexed before the list existed are not in it yet).
- **Many `parse_partial` issues:** files with syntax the grammar cannot fully
  parse; their other symbols are still indexed.
- **`szz_git_error` issues:** usually old submodule paths that `git blame`
  cannot read; harmless.
- **Slow or memory-heavy run:** use `--log-level info` to watch progress and
  memory per stage; reduce `--workers` or `limits.memoryBudgetMb`. `strata`
  runs Node with a 4096 MiB heap (set `STRATA_HEAP_MB` to change it, or pass
  `--max-old-space-size` in `NODE_OPTIONS`).
- **An error with no detail:** set `STRATA_DEBUG=1` to print the stack trace.
- **`serve` says it cannot read an index:** the file is damaged or is not a
  Strata index. Delete it and run `strata index <repo>` to rebuild it.
- **`serve` answers 403 "Host not allowed":** open it by IP address or
  `localhost`, or start it with `--allow-host <name>`.

## Development

```sh
pnpm install
pnpm check          # typecheck, lint, format check, all tests
pnpm eval:check     # synthetic lineage and analysis evaluation vs baselines
pnpm eval:real      # real-repository lineage and SZZ evaluations
node bench/real.js react --write   # real-repository benchmark
```

The workspace has `core`, `lineage`, `analysis`, `server`, `cli` and `web`
packages, with dependencies in one direction:
`web -> server -> analysis -> lineage -> core`. Plain JavaScript (ESM) with
JSDoc types; no build step except the web UI. Read
[IMPLEMENTATION_PLAN.md](./IMPLEMENTATION_PLAN.md) and the package READMEs
before changing anything.
