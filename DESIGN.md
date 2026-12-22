# Strata Design System

The visual and interaction rules for Strata's web UI (`packages/web`) and its public site. Read this before building or changing any screen. Product behavior lives in `STRATA.md`; this file covers how it looks, reads, moves and feels.

This file describes the UI as built (the redesign of 2026-12-16, section 15). If a screen you are building is not covered here, extend the system in this file first, then build the screen. Tokens change only together with this file.

---

## 1. Design intent

Strata is an investigation tool. People use it to work out why code looks the way it does, often while something is broken. It should feel like an instrument built for one job: dense where it reads data, calm everywhere else, and trustworthy about what it does not know.

**The name is the concept.** Strata are layers of sediment, each a record of a period of time. The UI takes that literally:

- a symbol's history is a **timeline**: one row per version, newest on top, each node colored by the kind of change, ending at the version where the symbol was born;
- a repository's history is its **sediment record**: symbol changes per month, stacked by kind;
- the mark is four layers with the newest in the accent color.

### Principles

1. **Evidence over decoration.** Every element carries information or helps read it. Scores, reasons and evidence are first-class UI, never only in tooltips.
2. **Density with calm.** Lots on screen, achieved with alignment and rules, not boxes.
3. **Never only color.** Every change class has a color and a text label; suspects have a number or mark and the word "suspect" nearby.
4. **Honest about gaps.** Partial data, skipped commits and low-confidence links are visible and labelled. Suspects are never called causes.
5. **Motion explains.** Animation shows what changed or where something came from (rows settling, a change being typed, partners travelling out from a symbol). It never decorates, and every animation ends on the true values.
6. **Two designed themes.** Graphite (dark) and Paper (light) are each designed, not one inverted from the other. Both meet WCAG AA for text.
7. **Made by a person.** Specific choices, varied density, real content. See section 14.

---

## 2. Rules

### Banned

Anything here is a bug.

- **No emoji** anywhere: UI text, buttons, empty states, docs, placeholder content.
- **No three-equal-cards rows**, card-per-feature layouts or card dashboards. Use rules, lists and tables.
- **No purple-to-blue "AI" palette** and no indigo/violet accent.
- **No stock illustrations**, 3D blobs, floating abstract shapes, device mockups.
- **No fake social proof**: logo walls, user counters, testimonials.
- **No centered-everything hero** with a gradient headline and two buttons.
- **No spinner-only loading.** Show the layout with a busy state (`aria-busy`), or the thin progress line under the top bar.
- **No hard-coded colors or fonts in components.** Tokens only (section 4), with the scoped exceptions below.
- **No lorem ipsum or placeholder charts.** Develop against a real indexed repository.
- **No marketing filler words** in copy: "seamless", "supercharge", "unlock", "revolutionize", "powerful", "effortless", "next-generation", "leverage", "cutting-edge".
- **No motion without meaning**: no parallax, no looping decoration, no scroll-triggered reveals.

### Allowed only where listed

Each is allowed in exactly these places; adding another use needs an entry in section 15.

| Effect                                 | Where                                                                                                                                                                                                         | Why                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `backdrop-filter: blur`                | the top bar and overlay backdrops (palette, sheet, drawer). Pinned bars inside the stage are opaque, so code never ghosts                                                                                     | Overlays keep their context visible without competing with it                    |
| Colored glow (`box-shadow` in a color) | the typing caret, the selected timeline node and the selected node on the Life chart, the Replay button, the health and live dots, the theme reveal                                                           | Each marks something live or current; nothing static glows                       |
| Gradient                               | the faint accent wash behind the co-change rings; diagonal stripes on `format` bars in the activity chart and on the Life chart's unloaded-history band; the file tree's indent guides (a repeating hairline) | The wash marks the center of the constellation; stripes encode "formatting only" |
| Large radius                           | pills (`99px`) for chips, toggles, badges; `--radius-l` 12px for cards and panels; `--radius-xl` 16px for dialogs                                                                                             | One family of rounded, raised controls                                           |

---

## 3. Brand

- **Wordmark:** `strata`, lowercase, Inter 650, tracking -0.02em, 15px in the top bar, beside the mark.
- **Mark:** four horizontal bars of uneven width (11, 15, 13, 18 units in a 20-unit box), the top one in `--accent`, the others in falling ink. The same mark is the favicon (`index.html`). Works at 16px.
- **Voice:** plain, specific, a little dry. Say "commit", "symbol", "version". Suspects are "Ranked by evidence. Not proof of cause."

---

## 4. Design tokens

All styling flows from CSS custom properties in `packages/web/src/styles/tokens.css`. Components reference tokens only (exceptions: section 2).

### 4.1 Surfaces and ink

| Token           | Graphite (dark) | Paper (light) | Use                                                   |
| --------------- | --------------- | ------------- | ----------------------------------------------------- |
| `--bg`          | `#0e0f11`       | `#fbfbfa`     | Stage background                                      |
| `--bg-panel`    | `#121316`       | `#f6f6f4`     | Top bar, side panels, frame headers                   |
| `--bg-raised`   | `#17181c`       | `#ffffff`     | Cards, inputs, pressed segments                       |
| `--bg-overlay`  | `#1b1c21`       | `#ffffff`     | Menus, dialogs, the drawer, tooltips                  |
| `--bg-sunken`   | `#0a0b0c`       | `#f1f1ee`     | Wells, tracks, segmented groups                       |
| `--bg-code`     | `#0b0c0e`       | `#ffffff`     | Diff, source, typing                                  |
| `--line`        | 7.5% white      | 8.5% ink      | Hairlines                                             |
| `--line-strong` | 13% white       | 15% ink       | Card borders, input borders                           |
| `--ink`         | `#ededf0`       | `#17171a`     | Primary text                                          |
| `--ink-2`       | `#b3b4bc`       | `#4b4b53`     | Secondary text                                        |
| `--ink-3`       | `#8b8c96`       | `#6c6c75`     | Metadata and labels (AA on every surface)             |
| `--ink-4`       | `#55565f`       | `#a6a6ae`     | Decoration only: dividers, folder icons, line numbers |
| `--accent`      | `#ff6a3d`       | `#ea5a1c`     | Fills: Replay, selected nodes, active tab underline   |
| `--accent-text` | `#ff8a62`       | `#c2410c`     | Accent used as text (AA on the background)            |
| `--accent-soft` | 13% accent      | 9% accent     | Selected rows                                         |
| `--accent-ink`  | `#170802`       | `#ffffff`     | Text on accent fills                                  |
| `--focus`       | `#ff9d78`       | `#c2410c`     | Focus ring                                            |
| `--danger`      | `#ff5c57`       | `#dc2626`     | Suspects, errors (`--danger-text` for text)           |
| `--ok`          | `#4fd18b`       | `#16a34a`     | Complete data, "up to date"                           |
| `--warn`        | `#f6b94c`       | `#c27803`     | Partial data                                          |

Text never uses a raw class or accent color: `--accent-text`, `--danger-text`, and for change classes `--c-text` (the class color mixed toward the ink) keep it readable in both themes.

### 4.2 Change classes (data encoding)

Used on timeline nodes, activity columns, chips, legends, suspect metadata. Every use is paired with the class label.

| Class       | Label     | Graphite  | Paper     |
| ----------- | --------- | --------- | --------- |
| `behavior`  | Behavior  | `#f6b94c` | `#d98a06` |
| `signature` | Signature | `#ff8f5a` | `#ea6a1c` |
| `add`       | Born      | `#4fd18b` | `#18a957` |
| `refactor`  | Refactor  | `#7ea6ff` | `#3366e6` |
| `rename`    | Rename    | `#c39bff` | `#8b4fd8` |
| `move`      | Move      | `#45cfc2` | `#0e9488` |
| `format`    | Format    | `#7c7f8a` | `#a1a1aa` |
| `delete`    | Delete    | `#ff6b6b` | `#dc2f2f` |

Symbol kinds have their own small set (`--kind-function`, `--kind-method`, `--kind-class`, `--kind-other`) used only on the kind glyph boxes.

**Suspect** is not a class. On the timeline the top suspect is a solid red numbered badge, ranks 2-5 an outlined one, and the rest a short tick; elsewhere it is "Suspect #N".

### 4.3 Code

Diff tints `--diff-add-bg`/`--diff-add-gutter`/`--diff-add-ink` and the same for `del`; syntax colors `--tok-keyword`, `--tok-string`, `--tok-number`, `--tok-comment` (italic), `--tok-fn`, `--tok-punct`. Tabs render 2 columns wide; indentation shared by every visible line is not shown.

### 4.4 Shape, size, timing

- **Radius:** `--radius-xs` 4, `--radius-s` 6, `--radius-m` 8, `--radius-l` 12, `--radius-xl` 16; pills per section 2.
- **Layout:** `--bar-h` 52px, `--rail-w` 272px, `--side-w` 360px, `--strip-w` 44px (narrower below 1280px wide).
- **Elevation:** `--shadow-s` on cards and pressed segments, `--shadow-m` on hovered cards, `--shadow-pop` (shadow plus a 1px ring) on menus, dialogs, the drawer, tooltips and toasts.
- **Easing:** `--ease-out` `cubic-bezier(0.16, 1, 0.3, 1)` for entrances; `--ease-spring` for small toggles (the theme icon, switches); `--ease-in-out` for the progress sweep.

---

## 5. Typography

Two families, self-hosted through Fontsource.

| Role          | Family                | Use                                             |
| ------------- | --------------------- | ----------------------------------------------- |
| UI and titles | Inter (variable)      | Everything that is read as language (13px base) |
| Code and data | IBM Plex Mono 400/500 | Code, hashes, paths, line numbers, scores       |

Sizes in use:

| Element                    | Size                                               |
| -------------------------- | -------------------------------------------------- |
| Repository name (overview) | `clamp(36px, 4.2vw, 52px)`, 700, tracking -0.035em |
| Symbol name                | 30px mono 500; its parent path in `--ink-3`        |
| Overview numbers           | 30px Inter 650, tabular numerals                   |
| Commit subject (detail)    | 19px Inter 600                                     |
| Panel titles               | 13px Inter 600 with a count pill                   |
| Body                       | 13px Inter                                         |
| Code                       | 12.5px Plex Mono, line height 1.7                  |
| Labels                     | 11-12px sentence case; no uppercase tracking       |

Rules: numbers that change or line up use tabular numerals; hashes show 7 characters (full on copy); no text below 10.5px.

---

## 6. Themes

1. One icon button in the top bar (sun in dark, moon in light) switches to the other theme. Its name says where it goes ("Switch to light theme").
2. The choice is stored in `localStorage` (`strata.theme`); picking the theme the OS already prefers stores `system`, so the app follows the OS again. Every storage access is in `try/catch`.
3. The resolved theme sets `<html data-theme="light|dark">`; an inline script in `index.html` sets it before CSS paints (no flash).
4. The switch is a circular reveal from the button (View Transitions, 560ms). Without View Transitions it cross-fades; with reduced motion it is instant.
5. Cytoscape reads its colors from the tokens with `getComputedStyle` and rebuilds when the theme changes.
6. Both themes are checked on every changed screen (section 13).

---

## 7. Layout

### 7.1 App shell

```
┌──────────────────────────────────────────────────────────────────────┐
│ ≡ strata / C repo ⇕   [ Search symbols and files  Ctrl K ]   ● Complete | ⌨ ☀ │ 52px
├──────────┬────────────────────────────────────────────┬──────────────┤
│ Files    │ Stage                                      │ Suspects     │
│ 272px    │ overview, or the open symbol               │ 360px        │
│ [ or 44  │                                            │ ] or 44      │
└──────────┴────────────────────────────────────────────┴──────────────┘
```

- Three grid columns always. The suspects column exists only while a symbol is open.
- **Both side panels collapse** (sidebar icon in their header, `[` and `]`) to a 44px strip with the panel's icon, its name, a hint (the open file; the suspect count with a red dot) and its key. The grid animates the change. The state persists (`strata.panels`); below 1400px wide the suspects start collapsed.
- **Resizable:** the files panel, the suspects panel and, in History, the timeline beside the change each have a drag handle on their edge (an accent line appears on hover). Arrow keys move a focused handle by 16px (64px with Shift); a double click (or Enter) returns the pane to its default width. Widths persist (`strata.sizes`) and stay within bounds (files 200-640px, suspects 280-640px and at most a third of the window; the timeline at least 300px and always leaves the change 420px). Until a pane is dragged it follows the window width.
- A 2px accent line sweeps under the top bar while anything loads.
- **Below 1050px wide:** History stacks (the timeline on top, the detail below) and the search button drops its label.

### 7.2 Scrolling

The stage scrolls as one page. In a symbol:

- the header (breadcrumbs, name, vital statistics) scrolls away;
- the **tab bar stays pinned**, and once the name has scrolled off it shows a compact `KIND name`;
- in History, the timeline is pinned beside the detail column and scrolls its own rows (virtualized);
- the diff, the source and the imports flow with the page; the source's file line is pinned under the tabs.

Opening a different symbol starts at the top.

### 7.3 URL

`?repo=<id>&symbol=<id>&view=history|source|cochange|imports`. Links reopen the same view; back and forward work.

---

## 8. Views

### 8.1 Repository switcher

Top-left after the mark: a letter avatar and the current name with an up-down caret. The menu lists every indexed repository with its avatar, path, commits, live symbols and last commit age; the current one has a check. Unavailable ones are dimmed with the reason. Fully keyboard operable.

### 8.2 Files (left column)

"Files" with a count, a "Collapse folders" button, and a filter input with a clear button (filtered on the server by path). Below, the loaded files as a folder tree, like an editor's explorer: folders first, then files, each by name (numbers in natural order); a folder holding only one folder is shown as one row (`client/src`). Folder rows show a chevron, an open or closed folder icon, the name and, while closed, the number of loaded files below. File rows show a chevron, a language dot, the name and the symbol count; opening a file lists its symbols, each with a kind glyph box (`ƒ` function, `m` method, `C` class, `I` interface, `T` type, `E` enum, `N` namespace, `v` variable), leaf name and start line, and the open symbol is selected with an accent bar. Indent guides show on hover. The folders above the open file open by themselves; while a filter is typed every folder is open. Keyboard: ↑ ↓ move, → opens or steps in, ← closes or steps out to the parent, Home and End. "Load more files" fetches the next page (the tree is built from the pages loaded). Empty: "No indexed files yet." or "No indexed files match."

### 8.3 Overview (no symbol open)

Left-aligned, max 1180px.

1. Eyebrow "Repository", the name, the path, one sentence (history length, last commit age, how to start).
2. Five stat tiles: commits, live symbols, files, authors, history span (with first and last month).
3. **Activity**: one column per month, height the square root of that month's symbol changes, stacked by class (Born at the bottom). Below the columns, an axis that adapts to the span. Up to 18 months, every month is named, with the year where it starts. Up to three years, quarters. Beyond that, every year at its January (thinned past 14), and the first month always says where the axis starts. A legend of the classes present, and a tooltip (month, commits, changes per class).
4. Panels:
   - **Most reworked**: rank, kind glyph, name, path, a churn track, versions and authors.
   - **Latest changes**: one entry per commit, with its subject, age, hash, author and symbol count. The changed symbols are chips in their class color, and each opens its symbol. A name repeated within a commit is one chip with a count (`enableFlag ×7`), named symbols come before anonymous ones, and the rest is "+N more". Up to six commits.
   - **Most commits**: authors grouped by name, not email, so one person with several addresses is one row.

   Most reworked and Latest changes leave out test code by default (`*.test.*`, `*.spec.*`, and tests, `__tests__`, spec, e2e and fixtures folders), because tests churn when they are edited, not because they are risky. A **Tests** switch in each panel's header brings them back; the choice is remembered. When every row is test code, the rows stay.

### 8.4 Symbol header

Breadcrumb (`← overview / path:lines`), kind tag in accent, the name (parent path dimmed), vital statistics (born, last change, versions, behavior changes, authors, suspects in `--danger` when non-zero), the Life chart, and the tabs: History, Source, Co-change, Imports, with counts.

**Life.** The symbol's whole life on one 128px strip, so its shape reads before any row does. Real time runs across, from its first version to the repository's last commit; size in lines runs up, to a round top value that is labelled.

- **Layers.** Each version is a stepped layer that holds its size until the next one. The layer is filled in its class color at a quarter strength, with a neutral outline over all of them. A node in the class color marks the commit; `format` and unclassified nodes are rings.
- **Marks.** The top five suspects carry the same numbered badges as the timeline (rank 1 solid). Badges on nearby versions sit side by side, with leader lines. The selected version gets an accent cursor. A comparison wider than one step gets an accent band, marked A and B at the baseline. When older pages are not loaded, a hatched band at the left says so and the subtitle reads "loaded versions".
- **Ticks.** Years for three years or more, quarters down to nine months, months below that, with the new year named. They are thinned to fit the width.
- **Lineage events.** A move, rename, split or merge gets a small diamond on the baseline, in its tag color (as on the timeline).
- **Readout.** Above the strip, one line names the version under the pointer (on the strip or on the timeline), or else the selected one: date, class, size with its change, suspect rank, the lineage event ("Moved from src/v3/types.ts", "Renamed from parse") and the subject.
- **Linked with the timeline.** Pointing at a timeline row draws a solid line at that version on the strip. Pointing at the strip highlights the row and enlarges its node, when the row is in view. The timeline's class and author filters dim the nodes they hide; layers keep their true size.
- **Input.** Click selects the nearest version. Dragging across a period compares its first and last versions in the diff. Arrow keys, Home and End step through the versions when the strip has focus.
- **Zoom.** While a period is compared, "Zoom to A–B" (or a double-click) narrows the strip to it with a small margin. The ticks switch to months and the layers are cut at the edges. The button then names the window and returns to the whole life, as do Escape and another double-click.
- **Replay.** Replay scrolls the name and statistics away but keeps the strip in view. The strip grows up to the version shown, over a dashed outline of the life still to come.
- **Labels.** The top value sits at whichever end the badges leave free. Labels have a halo in the plot's color, so cursors and grid lines never cut through them.
- **Views.** From Source or Co-change, which show HEAD, a pick opens History; Imports follows the version.
- **Edge cases.** One version still gets a day of room. The strip is hidden when there are no versions. The hint is hidden below 1000px.

### 8.5 History: the timeline

The reason Strata exists.

- One 60px row per version, newest on top. Columns: the date (day and month; the year when it changes), a rail with a node in the class color, two lines of text (a tag if renamed, moved, split or merged, and the commit subject; then the class, the hash, the author when there is more than one, and the size with its change in lines), and the suspect mark.
- The rail is one line through every node; it starts at the newest version and ends at the oldest.
- Selected: an accent-tinted row and a larger ringed node that glows.
- Filters: one chip per class present (dot, label, count; click to hide), and an author menu.
- The bottom: "Born <date> in <hash>", or "Load N older versions" when older pages exist.
- Keyboard: arrow keys or j/k. Virtualized: 10,000 versions render about a dozen rows.

Beside it: the **selected version** (class and suspect pills, date and age, the hash to copy, the subject, the body, author, path and size) and the **lineage** evidence for how it links to the previous version (edge type, score bar, reason), then the diff.

### 8.6 The change: Diff and Typing

A switch above the change chooses how to show it (persisted as `strata.diffMode`):

- **Diff:** in a frame headed by the file path and the "Ignore whitespace" switch; unified, both line numbers from the file, tinted gutters, syntax colors, runs over 8 unchanged lines folded to 3 lines of context on each side ("N unchanged lines", click to open), a "whitespace only" pill, From (A) and To (B) pickers over every version, and the change size as +/- counts and five blocks.
- **Typing:** the change played as editing. The cursor goes to each change; for a changed line it selects only the part that differs (shared start and end stay), deletes it and types the new text; old lines are selected as a block and deleted; new lines open with Enter, get their indentation at once and are typed. A status bar shows the action and `Ln, Col`; "Again" and "Skip".

Typing rules (keep them when changing it):

- **One caret**, drawn only while moving, selecting, deleting or typing; never before the first edit or after the last. Solid while typing, blinking otherwise.
- The line being edited has a faint tint and an accent line number. Nothing else may look like a cursor.
- The playback ends exactly on the new version. `src/typing.js` is pure and covered by a property test; the view also compares the result with the new version and shows the new version if they ever differ.
- Large changes type more characters per step so a version plays in about five seconds at 1x (a 5.2s budget: 30% for moving, 70% for typing).
- The page follows the caret only when it leaves a comfortable band.

### 8.7 Replay

"Replay" in the timeline header (or `p`) plays the history from the selected version (from the oldest when the newest is selected) at ½×, 1×, 2× or 4×. While it plays: the symbol header scrolls away, the selection climbs the timeline with the current node glowing, a pinned header shows the month, "Replaying · N / M" and a progress bar. In Diff mode each version holds for 1.5s; in Typing mode each version is typed, then holds for 0.9s (both divided by the speed). Starting it switches to History. It plays the loaded versions, needs at least two, and stops at the newest. Clicking a version, opening another symbol or switching repository stops it.

### 8.8 Source

The file at the indexed HEAD with line numbers, a gutter whose weight shows symbol nesting, each symbol's name at its first line, and the open symbol tinted with an accent gutter. Clicking a line opens the innermost symbol around it; a line outside any symbol says so.

### 8.9 Co-change

A constellation: the symbol in the center in accent, partners placed by the golden angle at a distance that shrinks as they change together more often, sized by shared commits, colored by kind, on faint distance rings. Labels for the eight strongest partners, others on hover. 25 nodes by default, "Show more" up to 150. Beside it, the ranked partner list (leaf name, path or "same file", confidence, shared commits, weight bar); hovering one highlights the other. Clicking a partner opens it. With no partners: "Changes alone", and why (fewer than three shared commits; commits touching over 30 files are not counted).

### 8.10 Imports

The file's place in the import graph at the selected version's commit: files that import it on the left, the file in the center (accent outline), files it imports on the right, joined by curves (importers in verdigris, imports in ochre). Up to 18 per side, then "and N more". The header says "As of <hash> · <date>" (or "At the indexed HEAD") with the hint "Select a version in History to travel in time". Clicking a file opens it in Source.

### 8.11 Suspects (right column)

"Suspects" with the count and "Ranked by evidence. Not proof of cause. Confirm with `strata bisect`." Each suspect is a card: a rank circle (the first solid `--danger`, its card outlined), commit subject, class, hash, date and author, the score, and a bar split by evidence kind in proportion to each kind's weight. "Why? · N signals" opens the evidence rows (kind, weight, detail). The first 12 show, then "Show all N". With none: "No suspects: no change to this symbol carries regression evidence." Below: **Structural events** (renames, moves, splits and merges from refactor attribution). Clicking either selects that commit's version.

Evidence colors: recency `--accent`, behavior and signature their class colors, born `--cls-add`, refactor `--cls-refactor`, SZZ link `--danger`, fix proximity `--cls-rename`, author churn `--ink-3`, co-change spike `--cls-move`, same file `--cls-unknown`. A same-file suspect (it changed the symbol's file, not the symbol) shows a "Same file" chip and opens its evidence when clicked, since it has no version in the timeline.

### 8.12 Index health

The badge in the top bar says Complete or Partial (for the open symbol's history, or the index when none is open), with the reasons for screen readers and in its title. Clicking it opens a drawer: indexed commits, indexed and repository HEAD, the stages (Symbols, Lineage, Change classes, Co-change, Imports, SZZ, Suspects) and how far each is behind, and recorded issues by kind with counts and bars, with one sentence on why issues are expected.

### 8.13 Palette and shortcut sheet

- **Ctrl/Cmd K** (the key hint says ⌘ on Apple platforms): a large input, results with kind, name and path (the match underlined in accent), arrow keys and Enter, a key legend at the bottom. An empty query lists the most reworked symbols; a typed query searches the whole index once typing pauses (up to 30 results, with a note when the search hit its time budget).
- **?:** every shortcut.

| Key        | Action                         |
| ---------- | ------------------------------ |
| Ctrl/Cmd K | Find a function, class or file |
| ↑ ↓ or j k | Previous / next version        |
| p          | Replay, or pause               |
| [          | Show or hide the files         |
| ]          | Show or hide the suspects      |
| ?          | Shortcut sheet                 |
| Esc        | Close any overlay              |

Single-key shortcuts never fire while typing in a field.

---

## 9. Components

- **Icons:** one set in `components/Icon.js`, 16px grid, 1.5px stroke, `currentColor`. No icon fonts, no emoji.
- **Icon buttons** (`.icon-btn`): 30px square, transparent until hovered; always have an `aria-label`.
- **Chips** (class filters, legends): pill, dot + label + count. Off: dimmed with a hollow dot.
- **Segmented controls** (Diff/Typing, speed): a sunken group; the pressed option is raised with `--shadow-s`.
- **Switches** (Ignore whitespace): a track and a knob, with a text label.
- **Selects:** native `<select>` in a styled wrapper with a chevron.
- **Pills** (class, suspect, "As of", tags): rounded, tinted with their color, text in the readable variant.
- **Primary button:** only Replay is filled accent.
- **kbd:** mono 10.5px on a raised surface with a 1px bottom shadow.
- **Strips:** icon, vertical name, hint, key.
- **Toast:** bottom center, overlay surface, an icon in its status color, a dismiss button; 7s for errors, 2.5s otherwise.
- **Empty states:** an icon in a soft box and one plain sentence saying what would appear and how to get it.
- **Loading:** skeleton shapes of the final layout, never a spinner alone.

---

## 10. Motion

Motion shows where something came from or what changed. Rules:

1. Animate `transform` and `opacity` (plus SVG stroke drawing and Cytoscape node positions). Never animate layout properties, except the panel grid when a side panel collapses.
2. Entrances use `--ease-out`; most run 0.2-0.8s, with staggers of 14-70ms per item, capped at about 30 items.
3. **Every animation ends on the true value**: counters stop at the exact number, bars at their width, nodes at their positions. Animations are visual only and never delay data.
4. Nothing animates while scrolling: the timeline's entrance runs once per symbol, not when virtualized rows mount.
5. `prefers-reduced-motion: reduce` turns all of it off (`base.css`), and counters show their final value at once.

| Where                    | Motion                                                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Opening a symbol         | timeline rows rise in turn (once); the Life layers wipe in from the left (once)                                                             |
| Overview                 | numbers count up; tiles rise in turn; churn and author bars grow from the left; activity columns grow from the axis                         |
| Suspects                 | the list cascades in; evidence bars fill from the left; evidence rows rise in turn                                                          |
| Selecting a version      | the version details rise in; changed diff lines enter (added lines from a green tint, removed from a red one); the Life cursor slides to it |
| Replaying                | the Life strip grows to each version in turn (0.32s)                                                                                        |
| Typing                   | the caret, selections and typed text (section 8.6)                                                                                          |
| Replay                   | the pinned header rises in; the progress bar eases; the current node glows; the Replay button pulses                                        |
| Switching views          | the new view fades and rises 4px                                                                                                            |
| Co-change                | partners travel out from the center to their places                                                                                         |
| Imports                  | curves draw themselves; the center file pops in                                                                                             |
| Palette, repository menu | results and options cascade in                                                                                                              |
| Menus, dialogs, drawer   | pop or slide in (0.15-0.22s)                                                                                                                |
| Theme                    | circular reveal from the toggle (0.56s); the sun and moon turn as they swap                                                                 |

---

## 11. Accessibility

- WCAG 2.2 AA in both themes for text and controls. `--ink-4` is never the only carrier of a readable value.
- Visible focus everywhere: 2px `--focus` outline with 2px offset. A skip link goes to the stage.
- Everything works by keyboard (section 8.13), including the timeline (`listbox` with `aria-activedescendant`), the repository menu and the palette.
- Names for icon-only controls (collapse buttons, strips, the shortcut and theme buttons). Status changes use `role="status"`; errors `role="alert"`.
- The timeline's accessible name is "Symbol Timeline (N)"; the co-change graph has its ranked list as the text alternative; the activity chart has an `aria-label` summary; the Life chart is a `slider` whose name summarizes the life ("10 to 309 lines, 41 versions from ... to ...") and whose value text names the version.
- Never color alone (section 4.2). Never hover alone: everything shown on hover is also in a list or a title.
- Reduced motion (section 10).

---

## 12. The public site (landing page)

Optional until the app is stable. It must look designed for this product.

1. **Header:** wordmark left; "Docs", "Source", theme switch. A plain bar with a bottom hairline.
2. **Opening:** a large left-aligned headline of 6 to 8 concrete words ("See how every function got here."), one sentence, one primary link ("Read the docs") and one text link ("View source").
3. **The real thing:** a live timeline of a real open-source function, replaying in Typing mode, using the actual components.
4. **A worked case, not a feature list:** one investigation in 4 to 5 numbered steps, each pairing a sentence with the real artifact (a lineage reason string, a diff, a suspect with its evidence).
5. **What Strata will not tell you:** suspects are not causes, parsing can fail on broken files, how partial data is shown.
6. **How it works:** one vertical diagram from git to the timeline, one line per stage.
7. **Install:** a mono code block with copy, requirements (Node 20+, Git), a link to the docs.
8. **Footer:** license, source, version.

Not on the site: feature-card grids, icon rows, gradient heroes, screenshots in browser chrome, stat strips, testimonials, newsletter popups, chat widgets. Numbers only from `bench/` results, with the repository and commit count cited. Sentence case, no exclamation marks, no emoji.

---

## 13. Implementation rules

1. **Tokens only** in component CSS, except the uses listed in section 2.
2. **Plain CSS** with custom properties in `styles/tokens.css`, `styles/base.css` (reset, focus, scrollbars, reduced motion) and `styles/app.css`. No UI kit, no Tailwind.
3. **Plain JavaScript** (ESM, JSDoc types, `React.createElement`), no JSX and no build step besides Vite for the web bundle.
4. **One file per panel** in `src/components/`; pure logic in `src/*.js` (`typing.js`, `diff.js`, `graph.js`, `virtualize.js`, `search.js`, `format.js`, `classes.js`) with unit tests in `test/`.
5. **Never freeze on large data.** Virtualize the timeline, cap graphs (25 by default, 150 at most) and import sides (18), page the file rail, budget typing (about 5s per version).
6. **Real data.** Develop and check against a small repository and a large one (React's index): long names, 5,000-line files, 10,000-version histories.
7. **Typing correctness:** any change to `typing.js` keeps the property test green (playback ends on the new version; caret and selection inside the text) and the view's one-caret test.

### Visual QA before merge

For each changed screen, in both themes: empty, typical and huge data; long names; a partial-data flag; keyboard-only use; the panels collapsed and open; reduced motion. Drive the real app in headless Chrome over the DevTools protocol and look at the screenshots; for anything animated, also check the end state (exact numbers, full widths, final positions) and the absence of console errors.

---

## 14. Not looking auto-generated

Run this on every screen.

- [ ] Could this screen belong to another product if the name were swapped? If yes, bring in the strata concept or product-specific content.
- [ ] Is there a grid of identical boxes? Replace it with a list with rules, a table, or content of different sizes.
- [ ] Is every element the same padding and radius? Vary density on purpose.
- [ ] Is anything centered that reads better left-aligned?
- [ ] Is a decorative element carrying no information, or an animation explaining nothing? Remove it.
- [ ] Does copy contain a banned word or a vague claim? Use a specific fact.
- [ ] Inter for language, mono for code and data?
- [ ] Do hover and keyboard focus feel intentional?
- [ ] Does the light theme look designed, or merely inverted?
- [ ] Are there real names, paths, hashes and numbers on screen?

If more than two fail, the screen is not done.

---

## 15. Decisions log

| Date       | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-15 | Redesign around the core sample (layer per version, width = size, color = class) instead of a lane timeline; a custom diff instead of Monaco; a sediment-record overview. New palette (Basalt and Limestone, magma accent).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2026-12-15 | Repository switcher and per-repository URLs (`strata serve` serves every indexed repository).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-15 | Side panels collapse to strips instead of being resizable; the suspects start collapsed on narrow windows instead of becoming a bottom drawer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-15 | The symbol header scrolls away with a pinned tab bar, so code gets the height.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 2026-12-15 | Replay and Typing playback added; motion rules rewritten (section 10): entrances up to about 0.8s and staggered cascades are allowed when they show where something came from, and all end on true values.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 2026-12-15 | Former bans relaxed with scoped uses (section 2): blur on pinned bars and overlays, glow on live indicators, the churn-meter gradient and meaning-bearing stripes, pills for toggles, film grain.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 2026-12-15 | Typing playback shows exactly one caret, only while editing; the active line has no bar (a bar read as a second cursor).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 2026-12-16 | Second redesign. Graphite and Paper palettes with AA text variants of the accent, danger and class colors; Inter replaces Newsreader and Plex Sans; film grain removed; an icon set.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 2026-12-16 | The core sample's width bars became a timeline (date, rail with class nodes, two lines of text, suspect badges only on the top five), because the widths were hard to read and every row looked alike.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 2026-12-16 | One theme toggle with a circular reveal replaces the Auto, Dark and Light buttons; choosing the OS theme returns to following the OS.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2026-12-16 | Pinned bars inside the stage are opaque instead of blurred, so code never shows through them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 2026-12-16 | The file rail became a folder tree with compact folder chains and explorer keyboard keys, instead of flat directory groups, so long paths read as structure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 2026-12-16 | The files panel, the suspects panel and the timeline/change split are resizable by dragging, alongside collapsing; widths persist and are clamped so no pane is squeezed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 2026-12-22 | The Life chart joins the symbol header (section 8.4). The timeline lists versions in order with no time scale, so neither bursts and quiet years, nor growth, nor where the suspects sit in that life showed. The strip shows all three, and dragging across it is the quickest way to diff a period. Real time beats version index on the x axis because the gaps carry meaning. Stepped layers beat a line because a version holds its size until the next one. Checked in both themes with 1, 41 and 200+ versions, at 1100px and 1600px, with reduced motion and by keyboard.                                                                                                                                                                                                                                                                                  |
| 2026-12-22 | The Life chart and the timeline share the pointer and the filters, through a small store rather than App state, so pointing re-renders those two views and not the diff. Lineage events, zoom into a compared period, and a replay that grows the strip were added. Replay keeps the strip in view, since the growth is the point.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2026-12-22 | Overview lists leave out test code by default, with a remembered Tests switch. On React and zod, the most-reworked list was led by test blocks (`describe("ReactDOMComponent")`, `describe("toJSONSchema")`), and the latest changes were one test commit's cases. Latest changes are grouped by commit, because one commit adding a flag to seven forks filled the list with one name. Authors are grouped by name, because one zod maintainer appeared three times under different emails. The server sends a larger bounded pool for the UI to filter and group: 36 most reworked, and the 12 newest commits with up to 16 rows each, likely non-test rows first, plus each commit's count. Each commit's subject, author and date are sent once, not on every row. On zod the overview is 53 KB (it was 135 KB with 300 rows that each repeated their commit). |
| 2026-12-22 | The activity axis labels every year of a long history. The old rule needed a January on the label stride, so zod's 2020-2026 axis named only "Mar 2020". `leafName` splits only at dots outside brackets and quotes, so anonymous functions (`<anon@pushUnionIssues.buckets:2>`) no longer show as `buckets:2>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Record later decisions here, with before/after screenshots in both themes when they change how a screen looks.
