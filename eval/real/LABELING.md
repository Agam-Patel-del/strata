# Labeling the held-out lineage set

The development set (`eval/ground-truth/real-*.json`) was labeled by the people who
built the matcher, and its cases guided the fixes, so its scores are optimistic. The
held-out set (`eval/ground-truth/heldout-*.json`) measures accuracy on commits nobody
tuned against. It is only independent if it is labeled by someone who did not work on
the matcher, **without looking at Strata's output first**.

## Rules for the labeler

- Do not run `node eval/real/run.js --draft`, the web UI or `strata history` on a
  sampled commit before its labels are finished. Strata's answer anchors yours.
- Label what the developer did, from the diff. When unsure, mark the transition
  `"optional": true` and say why in `note`; do not skip it.
- Never edit the sampled commits or paths. To change the sample, delete the file and
  run `node eval/real/sample.js <repo> --count N --seed S` with a new seed.

## What to label

Each scope is one commit, compared with its first parent, and the listed files (new
paths). List **every symbol in those files that the commit changed**: its body, its
signature, its name or its file. Symbols are what the extractor records: functions,
methods, classes, exported variables, functions and arrow functions bound to names,
TypeScript interfaces (members as `I.member`), type aliases, enums and namespaces, and
anonymous functions and callbacks (including test callbacks such as
`it("parses", () => ...)`). Nested symbols count separately from their parents.

For each changed symbol, add one of the following:

- A **transition** `{ "from": "<path>:<line>", "to": "<path>:<line>", "type": ... }`:
  - `from` is where the symbol's declaration starts in the parent commit.
  - `to` is where it starts in the commit.
  - Lines are 1-based. When two symbols start on the same line, `path:line+1` is the
    second (outermost first).
- A **birth** `"<path>:<line>"`, for a symbol with no predecessor (new code).

Pick the transition `type` by what the developer did:

| type | when |
| --- | --- |
| `moved` | the file path changed (a renamed file, or code moved to another file) |
| `renamed` | same file, and the symbol's own declared name changed. Anonymous functions and call-named callbacks are never renamed. |
| `modified` | the same symbol otherwise: body edits, reformatting, or a new name only because its parent was renamed |
| `split` | one symbol's code now lives in several (one transition per piece) |
| `merged` | several symbols' code now lives in one (one transition per source) |

A symbol that was only deleted needs nothing.

Use `"optional": true` in two cases:
- A symbol whose code did not change but whose position-based name did, such as an
  anonymous function that moved past another one.
- A genuine judgement call.

Drawing an optional link is never counted against Strata; drawing a wrong one is.

To read a scope, use the bare clone that `sample.js` and `run.js` maintain:

```sh
R=.cache/bench-repos/<repo>.git
git -C $R show --first-parent -M <commit> -- <paths>   # the diff
git -C $R show <commit>^:<path> | cat -n               # parent version, numbered
git -C $R show <commit>:<path> | cat -n                # new version, numbered
```

When a scope is complete, set `"labeled": true` on it. Set `labeledBy` at the top of
the file to who labeled it, and when.

## Scoring

```sh
node eval/real/run.js --held-out
```

This scores the labeled scopes only. It has no baseline and no `--check`: the held-out
set measures accuracy, and must never be used to tune the matcher or gate changes. If
a held-out miss leads to a fix, move that scope into the development set and sample a
replacement.

The output lists:
- **FN** (a labeled transition that Strata missed or typed differently).
- **FP** (a link that isn't in the labels).
- **Extra versions:** symbols Strata saw change that the labels do not list. Recheck
  these against the diff. When the labels are right, an extra version is an extractor
  or matcher error, not a labeling one.
