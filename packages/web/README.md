# @strata/web

Plain-ESM React + Vite UI for Strata, served by `strata serve`. Build it with
`pnpm build` (or run `pnpm --filter @strata/web dev` against a running
`strata serve` on port 3141).

## Layout

- **Top bar**: repository switcher (every repository `strata index` recorded),
  symbol search (Ctrl/Cmd-K), data-completeness badge (opens the index health
  drawer), theme (Auto, Dark, Light).
- **File rail**: indexed files, filtered on the server by path; the open file
  expands to its symbols.
- **Overview** (no symbol open): the repository's totals, its _sediment
  record_ (symbol changes per month stacked by change class), the most reworked
  live symbols, the latest changes and the most active authors.
- **Symbol** views:
  - **History**: the _core sample_, one layer per version, newest on top. A
    layer's width is the symbol's size at that version (scaled between its own
    smallest and largest size) and its color the change class; suspects carry a
    red mark (numbered for the top five), renames, moves, splits and merges a
    tag. Virtualized, so 10,000-version histories stay responsive; filter by
    class or author; arrow keys or j/k move between layers. The selected layer
    shows its commit, lineage evidence (edge type, score, reason) and a
    symbol-only diff between any two versions (From A, To B), with file line
    numbers, folded unchanged runs and a whitespace toggle.
  - **Source**: the file at the indexed HEAD with symbol extents in the gutter;
    click a line to open the symbol around it.
  - **Co-change**: a constellation (closer = changes together more often,
    larger = more shared commits; capped at 25 nodes, "Show more" up to 150)
    beside the ranked partner list.
  - **Imports**: the file's importers and imports as of the selected layer's
    commit, so it moves through time with the history.
- **Suspects** (right column): ranked commits with a stacked bar of the
  evidence behind each score and the evidence itself on demand, labelled
  "Ranked by evidence. Not proof of cause."; below, structural events
  (renames, moves, splits, merges) from refactor attribution.

Both side panels collapse (the chevron in their header, or `[` for the files
and `]` for the suspects) to a slim strip that names the panel and reopens it;
the choice is remembered, and on a narrow window the suspects start collapsed.

**Typing** (the Diff / Typing switch above the diff) plays a change as
editing: the cursor goes to each change, selects and deletes only the part of
a line that went away, opens new lines with their indentation and types the
rest, with a blinking caret, selections and the cursor's line and column.
`src/typing.js` turns the line diff into these frames; a property test checks
on thousands of random pairs that playback always ends exactly on the new
version with the cursor inside the text, and the view also checks the result
against the new version when it finishes. In Typing mode a replay waits for
each version to finish typing before the next.

**Replay** (the button in the core sample, or `p`) plays the symbol's history
from its oldest loaded version to the newest at ½× to 4×: the selection climbs
the core, the diff animates each step, and a header shows the date and
progress; it scrolls the symbol header away while it plays. `?` lists every
shortcut. The overview's sediment record settles in when a repository opens.

A symbol scrolls as one page: its header (name, path, vital statistics)
scrolls away, the tab bar stays pinned and shows a compact name once the
header is gone, and the core sample stays pinned beside the diff.

Motion explains what changed: a symbol's layers settle into the core sample
when it opens, the overview's numbers count up and its bars grow, suspects
cascade in with their evidence bars filling, co-change partners travel out
from the symbol, import curves draw themselves, and themes cross-fade. All of
it is off under the system's reduced-motion setting, and every animation ends
on the real values.

The URL carries the repository, symbol and view (`?repo=&symbol=&view=`), so
links and the browser's back button work.

## Code

- `src/api.js`: API client; requests go to `/api/r/<repoId>/...` for the chosen
  repository.
- `src/App.js`: state, URL sync and layout. `initialData` renders preloaded
  data without fetching (used by tests).
- `src/components/`: one file per panel. `src/styles/tokens.css` holds the two
  themes (Basalt dark, Limestone light) and the change-class colors.
- `src/virtualize.js`, `src/graph.js` (graph node caps), `src/diff.js`,
  `src/highlight.js`, `src/search.js`: logic with unit tests in `test/`.
