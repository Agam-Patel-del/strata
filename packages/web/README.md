# @strata/web

Plain-ESM React + Vite UI for Strata, served by `strata serve`. Build it with
`pnpm build` (or run `pnpm --filter @strata/web dev` against a running
`strata serve` on port 3141).

## Layout

- **Top bar**: repository switcher (every repository `strata index` recorded),
  symbol search (Ctrl/Cmd-K), data-completeness badge (opens the index health
  drawer), the shortcut sheet and one light/dark toggle (picking the system's
  theme follows the system again).
- **File rail**: indexed files as a nested folder tree (single-folder chains
  shown as one row, explorer-style arrow keys), filtered on the server by path;
  the open file is revealed and expands to its symbols.
- **Overview** (no symbol open): the repository's totals, its activity
  chart (symbol changes per month stacked by change class), the most reworked
  live symbols, the latest changes grouped by commit, and the most active
  authors. The two symbol lists leave out test code unless their Tests switch
  is on.
- **Life** (in every symbol's header): the symbol's size over real time, one
  stepped layer per version in its change class's color, with the top five
  suspects, moves and renames marked. Click to select a version, drag across a
  period to diff it, zoom into that period; it shares the pointer and the
  filters with the timeline, and grows as Replay plays.
- **Symbol** views:
  - **History**: the _timeline_, one row per version, newest on top: the date,
    a node in the change class's color on one rail, the commit subject, class,
    hash and size change, and a numbered badge on the top five suspects;
    renames, moves, splits and merges carry a tag. Virtualized, so
    10,000-version histories stay responsive; filter by class or author; arrow
    keys or j/k move between versions. The selected version
    shows its commit, lineage evidence (edge type, score, reason) and a
    symbol-only diff between any two versions (From A, To B), with file line
    numbers, folded unchanged runs and a whitespace toggle.
  - **Source**: the file at the indexed HEAD with symbol extents in the gutter;
    click a line to open the symbol around it.
  - **Co-change**: a constellation (closer = changes together more often,
    larger = more shared commits; capped at 25 nodes, "Show more" up to 150)
    beside the ranked partner list.
  - **Imports**: the file's importers and imports as of the selected version's
    commit, so it moves through time with the history.
- **Suspects** (right column): ranked commit cards with a stacked bar of the
  evidence behind each score and the evidence itself on demand, labelled
  "Ranked by evidence. Not proof of cause."; below, structural events
  (renames, moves, splits, merges) from refactor attribution.

Both side panels collapse (the sidebar button in their header, or `[` for the files
and `]` for the suspects) to a slim strip that names the panel and reopens it;
the choice is remembered, and on a narrow window the suspects start collapsed.
Their edges, and the seam between the timeline and the change, can be dragged
to resize them (arrow keys on a focused handle; double-click resets); the
widths are remembered too.

**Typing** (the Diff / Typing switch above the diff) plays a change as
editing: the cursor goes to each change, selects and deletes only the part of
a line that went away, opens new lines with their indentation and types the
rest, with a blinking caret, selections and the cursor's line and column.
`src/typing.js` turns the line diff into these frames; a property test checks
on thousands of random pairs that playback always ends exactly on the new
version with the cursor inside the text, and the view also checks the result
against the new version when it finishes. In Typing mode a replay waits for
each version to finish typing before the next.

**Replay** (the button in the timeline, or `p`) plays the symbol's history
from its oldest loaded version to the newest at ½× to 4×: the selection climbs
the timeline, the diff animates each step, and a header shows the date and
progress; it scrolls the name and statistics away while it plays, keeping
the Life chart in view. `?` lists every
shortcut. The overview's activity chart grows in when a repository opens.

A symbol scrolls as one page: its header (name, path, vital statistics)
scrolls away, the tab bar stays pinned and shows a compact name once the
header is gone, and the timeline stays pinned beside the diff.

Motion explains what changed: a symbol's timeline rows rise in when it
opens, the overview's numbers count up and its bars grow, suspects
cascade in with their evidence bars filling, co-change partners travel out
from the symbol, import curves draw themselves, and the theme switches with a circular reveal from
the toggle. All of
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
  themes (Graphite dark, Paper light) and the change-class colors.
- Cytoscape (about 450 KB, more than half the code) is loaded with `import()`
  the first time the co-change graph draws, so the first page load does not
  carry it; keep it out of static imports.
- `src/virtualize.js`, `src/graph.js` (graph node caps), `src/diff.js`,
  `src/fileTree.js` (the rail's folder tree), `src/layout.js` (pane widths),
  `src/highlight.js`, `src/search.js`: logic with unit tests in `test/`.
