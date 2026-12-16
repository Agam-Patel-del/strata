# Strata Design System

The visual and interaction rules for Strata's web UI (`packages/web`) and its public site. Read this before building or changing any screen. Product behavior lives in `STRATA.md`; this file covers how it looks, reads, moves and feels.

This file describes the UI as built (the redesign of 2026-12-15, section 15). If a screen you are building is not covered here, extend the system in this file first, then build the screen. Tokens change only together with this file.

---

## 1. Design intent

Strata is an investigation tool. People use it to work out why code looks the way it does, often while something is broken. It should feel like an instrument built for one job: dense where it reads data, calm everywhere else, and trustworthy about what it does not know.

**The name is the concept.** Strata are layers of sediment, each a record of a period of time. The UI takes that literally:

- a symbol's history is a **core sample**: one layer per version, newest on top, each as wide as the symbol was at that version and colored by the kind of change;
- a repository's history is its **sediment record**: symbol changes per month, stacked by kind;
- the mark is four layers with the newest in the accent color.

### Principles

1. **Evidence over decoration.** Every element carries information or helps read it. Scores, reasons and evidence are first-class UI, never only in tooltips.
2. **Density with calm.** Lots on screen, achieved with alignment and rules, not boxes.
3. **Never only color.** Every change class has a color and a text label; suspects have a number or mark and the word "suspect" nearby.
4. **Honest about gaps.** Partial data, skipped commits and low-confidence links are visible and labelled. Suspects are never called causes.
5. **Motion explains.** Animation shows what changed or where something came from (layers settling, a change being typed, partners travelling out from a symbol). It never decorates, and every animation ends on the true values.
6. **Two designed themes.** Basalt (dark) and Limestone (light) are each designed, not one inverted from the other.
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

These were banned before the redesign. Each is allowed in exactly these places and nowhere else; adding another use needs an entry in section 15.

| Effect                                 | Where                                                                                                                                          | Why                                                                                                          |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `backdrop-filter: blur`                | the pinned symbol tab bar, the replay header, overlay backdrops (palette, sheet, drawer)                                                       | Content scrolls under the pinned bars; a slight blur keeps the bar readable without an opaque slab           |
| Colored glow (`box-shadow` in a color) | the typing caret, the selected layer during replay, the replay button's pulse, the health and typing status dots, the suspect-strip dot        | Each marks something live or current; nothing static glows                                                   |
| Gradient                               | the churn meter on "Most reworked" (behavior color to accent); diagonal stripes on `format` layers and on the bedrock row; the co-change rings | Stripes encode "formatting only" and "end of history"; the rings are the distance scale of the constellation |
| `border-radius` above 6px              | pills (`99px`) for chips, toggles, the replay and speed controls, the health badge; `--radius-l` (10px) for menus and dialogs                  | Pills mark toggleable filters and modes, as a family                                                         |
| Film grain                             | a fixed noise layer over the whole app (`--grain-opacity` 0.05 dark, 0.035 light)                                                              | Keeps large flat surfaces from looking like a template                                                       |

---

## 3. Brand

- **Wordmark:** `strata`, lowercase, Newsreader italic, weight 560, tracking -0.02em, 21px in the top bar.
- **Mark:** four horizontal bars of uneven width (11, 15, 13, 18 units in a 20-unit box), the top one in `--accent`, the others `--ink`, `--ink-2`, `--ink-3`. Works at 16px.
- **Voice:** plain, specific, a little dry. Say "commit", "symbol", "version". Suspects are "Ranked by evidence. Not proof of cause."

---

## 4. Design tokens

All styling flows from CSS custom properties in `packages/web/src/styles/tokens.css`. Components reference tokens only (exceptions: section 2).

### 4.1 Surfaces and ink

| Token           | Basalt (dark) | Limestone (light) | Use                                                   |
| --------------- | ------------- | ----------------- | ----------------------------------------------------- |
| `--bg`          | `#12110f`     | `#f3efe7`         | App background                                        |
| `--bg-raised`   | `#1a1916`     | `#faf7f1`         | Menus, dialogs, open file in the rail                 |
| `--bg-hover`    | `#22201c`     | `#ece6db`         | Hover rows, pressed toggles                           |
| `--bg-sunken`   | `#0b0a09`     | `#e8e1d4`         | Inputs, wells, the core's casing                      |
| `--bg-code`     | `#0e0d0b`     | `#fbf9f4`         | Diff, source, typing                                  |
| `--line`        | `#2a2723`     | `#ddd5c6`         | Hairlines                                             |
| `--line-strong` | `#3d3a34`     | `#c7bdab`         | Emphasized rules, input hover                         |
| `--ink`         | `#ede7dc`     | `#1d1a16`         | Primary text                                          |
| `--ink-2`       | `#b7afa2`     | `#554e45`         | Secondary text                                        |
| `--ink-3`       | `#807a6f`     | `#857d71`         | Metadata, labels                                      |
| `--ink-4`       | `#57524a`     | `#b0a796`         | Directory prefixes, line numbers                      |
| `--accent`      | `#ff5b2e`     | `#d63c14`         | Selection, active tab, caret, primary actions (magma) |
| `--accent-soft` | 14% accent    | 10% accent        | Selected rows and layers                              |
| `--accent-ink`  | `#1b0a04`     | `#fff6f1`         | Text on accent fills                                  |
| `--focus`       | `#ffb36b`     | `#b6460f`         | Focus ring                                            |
| `--danger`      | `#ff4a3d`     | `#c6281c`         | Suspects, errors                                      |
| `--ok`          | `#8fbf6a`     | `#4f7d2e`         | Complete data, "up to date"                           |

`--ink-4` is for de-emphasized parts of a value (a path's directory, line numbers), never for text that must be read on its own.

### 4.2 Change classes (data encoding)

Used on layers, sediment columns, chips, legends, suspect metadata. Every use is paired with the class label.

| Class       | Label     | Basalt    | Limestone | Notes                     |
| ----------- | --------- | --------- | --------- | ------------------------- |
| `behavior`  | Behavior  | `#e5a53c` | `#c4831a` | ochre                     |
| `signature` | Signature | `#e27b4f` | `#c25a2f` | terracotta                |
| `add`       | Born      | `#8fbf6a` | `#5f8f3c` | moss                      |
| `refactor`  | Refactor  | `#7f9fd9` | `#4d6fae` | slate                     |
| `rename`    | Rename    | `#b597d8` | `#8461ad` | amethyst                  |
| `move`      | Move      | `#5fbab2` | `#2e8a83` | verdigris                 |
| `format`    | Format    | `#5d5850` | `#b3aa99` | shale; layers are striped |
| `delete`    | Delete    | `#d2553f` | `#b13b27` | hematite                  |

**Suspect** is not a class. In the core sample it is a red numbered dot for the top five and a short red tick for the rest; elsewhere it is "Suspect #N" in `--danger`.

### 4.3 Code

Diff tints `--diff-add-bg`/`--diff-add-ink` and `--diff-del-bg`/`--diff-del-ink`; syntax colors `--tok-keyword`, `--tok-string`, `--tok-number`, `--tok-comment` (italic), `--tok-fn`, `--tok-punct`. Tabs render 2 columns wide; indentation shared by every visible line is not shown.

### 4.4 Shape, size, timing

- **Radius:** `--radius-s` 3px (tags, buttons), `--radius-m` 6px (inputs, panels), `--radius-l` 10px (menus, dialogs); pills per section 2.
- **Layout:** `--bar-h` 52px, `--rail-w` 276px, `--side-w` 372px, `--strip-w` 40px (240px and 320px below 1280px wide).
- **Elevation:** surfaces are separated by hairlines and tone. Only menus, dialogs, tooltips and toasts get `--shadow-pop` (a neutral shadow plus a 1px ring).
- **Easing:** `--ease-out` `cubic-bezier(0.16, 1, 0.3, 1)` for entrances; `--ease-in-out` for the progress sweep.

---

## 5. Typography

Three families, each with one job, self-hosted through Fontsource.

| Role          | Family                    | Use                                                                                        |
| ------------- | ------------------------- | ------------------------------------------------------------------------------------------ |
| Display       | Newsreader (variable)     | Repository and symbol names, section titles, the replay date, dialog titles, large numbers |
| UI            | IBM Plex Sans 400/500/600 | Controls, labels, lists, body text (13.5px base)                                           |
| Code and data | IBM Plex Mono 400/500     | Code, hashes, paths, counts, scores, line numbers                                          |

Sizes in use:

| Element                    | Size                                                          |
| -------------------------- | ------------------------------------------------------------- |
| Repository name (overview) | `clamp(54px, 7.4vw, 104px)`, weight 440, tracking -0.035em    |
| Symbol name                | `clamp(30px, 3.4vw, 46px)`; its parent path in `--ink-3`      |
| Overview numbers           | 34px Newsreader, tabular lining numerals                      |
| Section titles             | 22-28px Newsreader 500                                        |
| Replay date                | 34px Newsreader                                               |
| Body                       | 13.5px Plex Sans                                              |
| Code                       | 12.5px Plex Mono, line height 1.6 (20px in source and typing) |
| Labels                     | 10-11px uppercase, tracking 0.08-0.18em                       |

Rules: numbers that change or line up use tabular numerals; hashes show 8 characters (full on copy); no text below 9.5px; uppercase only for short labels.

---

## 6. Themes

1. Three choices in the top bar: **Auto**, **Dark**, **Light**. Stored in `localStorage` (`strata.theme`); every storage access is in `try/catch`.
2. The resolved theme sets `<html data-theme="light|dark">`; an inline script in `index.html` sets it before CSS paints (no flash).
3. Auto follows `prefers-color-scheme` live.
4. Switching cross-fades colors for 0.4s (`html.theme-fade`).
5. Cytoscape reads its colors from the tokens with `getComputedStyle` and rebuilds when the theme changes.
6. Both themes are checked on every changed screen (section 13).

---

## 7. Layout

### 7.1 App shell

```
┌──────────────────────────────────────────────────────────────────────┐
│ strata | repository ▾ | Find a symbol  Ctrl K |      ? | ● Complete | Auto Dark Light │ 52px
├──────────┬────────────────────────────────────────────┬──────────────┤
│ Files    │ Stage                                      │ Suspects     │
│ 276px    │ overview, or the open symbol               │ 372px        │
│ [ or 40  │                                            │ ] or 40      │
└──────────┴────────────────────────────────────────────┴──────────────┘
```

- Three grid columns always. The suspects column exists only while a symbol is open.
- **Both side panels collapse** (chevron in their header, `[` and `]`) to a 40px strip that names the panel, shows a hint (the open file; the suspect count with a red dot) and reopens it. The grid animates the change; the stage takes the room. The state persists (`strata.panels`); below 1100px wide the suspects start collapsed.
- Panels meet at 1px hairlines. No floating panels, no gaps.
- A 2px accent line sweeps under the top bar while anything loads.
- **Below 1050px wide:** History stacks (the core sample on top at a fixed 380px, the detail below), the overview's two lists become one column, and the search button drops its label and keeps the key hint.

### 7.2 Scrolling

The stage scrolls as one page. In a symbol:

- the header (breadcrumbs, name, vital statistics) scrolls away;
- the **tab bar stays pinned**, and once the name has scrolled off it shows a compact `KIND name`;
- in History, the core sample is pinned beside the detail column and scrolls its own layers (virtualized);
- the diff, the source and the imports flow with the page; the source's file line is pinned under the tabs.

Opening a different symbol starts at the top.

### 7.3 URL

`?repo=<id>&symbol=<id>&view=history|source|cochange|imports`. Links reopen the same view; back and forward work.

---

## 8. Views

### 8.1 Repository switcher

Top-left: "repository" label over the current name. The menu lists every indexed repository: name in Newsreader, path in mono, commits, live symbols and last commit age. The current one has an accent bar; unavailable ones are dimmed with the reason. Fully keyboard operable.

### 8.2 Files (left column)

A "Filter files" input (filtered on the server by path), then the indexed files one page at a time: the directory in `--ink-4`, the file name, the symbol count in mono. Opening a file expands it to its symbols, each with a one-letter kind glyph (`ƒ` function, `m` method, `C` class, `I` interface, `T` type, `E` enum, `N` namespace, `v` variable), its leaf name and start line; the open symbol is selected. "Load more files" fetches the next page. Empty: "No indexed files yet." or "No indexed files match."

### 8.3 Overview (no symbol open)

Left-aligned, centered in the stage when wide (max 1320px).

1. Eyebrow "repository", the name set large, the path.
2. A row of numbers between hairlines: commits, authors, live symbols, files, history span.
3. One sentence: years of history, last commit age, how to start (Ctrl K).
4. **Sediment record**: one column per month, height the square root of that month's symbol changes, stacked by class (Born at the bottom). Year ticks below, a legend, and a hover readout (month, commits, changes per class).
5. Two columns: **Most reworked** (rank, leaf name, path, churn meter, versions and authors) and **Latest changes** (class swatch, name, commit subject, age), then **Most commits** by author.

### 8.4 Symbol header

Breadcrumb (`← overview / path:lines`), kind tag in accent, the name (parent path dimmed), vital statistics (born, last change, versions, behavior changes, authors, suspects in `--danger` when non-zero), and the tabs: History, Source, Co-change, Imports, with counts.

### 8.5 History: the core sample

The reason Strata exists.

- One 30px row per version, newest on top. Columns: month label (shown only where the month changes), suspect mark, the layer, the commit subject and author.
- The layer's width is the symbol's size at that version, scaled between the symbol's own smallest and largest size (square root), so growth shows even across a narrow range. Its color is the class; format layers are striped.
- Tags on the text: `renamed`, `moved`, `split`, `merged`, `born`.
- Selected layer: accent background, accent bar at the left, accent ring around the layer.
- Filters: one chip per class present (swatch, label, count; click to hide), and an author menu.
- The bottom is **bedrock**: "born <date> in <hash>", or "Drill deeper · N older layers" when older pages exist.
- Keyboard: arrow keys or j/k. Virtualized: 10,000 versions render about 25 rows.

Beside it: the **selected layer** (class, suspect rank, hash to copy, date and age, the commit subject in Newsreader, the body, author, path and size) and the **lineage evidence** for how it links to the previous version (edge type, score, reason), then the diff.

### 8.6 The change: Diff and Typing

A switch above the change chooses how to show it (persisted as `strata.diffMode`):

- **Diff:** unified, both line numbers from the file, +/- gutter, syntax colors, runs over 8 unchanged lines folded to 3 lines of context on each side ("⋯ N unchanged lines", click to open), "Ignore whitespace", "whitespace only" note, From (A) and To (B) pickers over every version.
- **Typing:** the change played as editing. The cursor goes to each change; for a changed line it selects only the part that differs (shared start and end stay), deletes it and types the new text; old lines are selected as a block and deleted; new lines open with Enter, get their indentation at once and are typed. A status bar shows the action and `Ln, Col`; "↻ Again" and "Skip".

Typing rules (keep them when changing it):

- **One caret**, drawn only while moving, selecting, deleting or typing; never before the first edit or after the last. Solid while typing, blinking otherwise.
- The line being edited has a faint tint and an accent line number. Nothing else may look like a cursor.
- The playback ends exactly on the new version. `src/typing.js` is pure and covered by a property test; the view also compares the result with the new version and shows the new version if they ever differ.
- Large changes type more characters per step so a version plays in about five seconds at 1x (a 5.2s budget: 30% for moving, 70% for typing).
- The page follows the caret only when it leaves a comfortable band.

### 8.7 Replay

"▶ Replay" in the core sample header (or `p`) plays the history from the selected version (from the oldest when the newest is selected) at ½×, 1×, 2× or 4×. While it plays: the symbol header scrolls away, the selection climbs the core with the current layer glowing, a pinned header shows the month in Newsreader, "version N of M" and a progress bar. In Diff mode each version holds for 1.5s; in Typing mode each version is typed, then holds for 0.9s (both divided by the speed). Starting it switches to History. It plays the loaded versions, needs at least two, and stops at the newest. Clicking a layer, opening another symbol or switching repository stops it.

### 8.8 Source

The file at the indexed HEAD with line numbers, a gutter whose weight shows symbol nesting, each symbol's name at its first line, and the open symbol tinted with an accent gutter. Clicking a line opens the innermost symbol around it; a line outside any symbol says so.

### 8.9 Co-change

A constellation: the symbol in the center in accent, partners placed by the golden angle at a distance that shrinks as they change together more often, sized by shared commits, colored by kind, on faint distance rings. Labels for the eight strongest partners, others on hover. 25 nodes by default, "Show more" up to 150. Beside it, the ranked partner list (leaf name, path or "same file", confidence, shared commits, weight bar); hovering one highlights the other. Clicking a partner opens it. With no partners: "Changes alone", and why (fewer than three shared commits; commits touching over 30 files are not counted).

### 8.10 Imports

The file's place in the import graph at the selected layer's commit: files that import it on the left, the file in the center (accent outline), files it imports on the right, joined by curves (importers in verdigris, imports in ochre). Up to 18 per side, then "and N more". The header says "As of <hash> · <date>" (or "At the indexed HEAD") with the hint "Select a layer in History to travel in time". Clicking a file opens it in Source.

### 8.11 Suspects (right column)

"Suspects" with the count and "Ranked by evidence. Not proof of cause. Confirm with `strata bisect`." Each suspect: rank in Newsreader (the first in `--danger`), commit subject, class, hash, date and author, the score, and a bar split by evidence kind in proportion to each kind's weight. "Why? · N signals" opens the evidence rows (kind, weight, detail). The first 12 show, then "Show all N". With none: "No suspects: no change to this symbol carries regression evidence." Below: **Structural events** (renames, moves, splits and merges from refactor attribution). Clicking either selects that commit's layer.

Evidence colors: recency `--accent`, behavior and signature their class colors, born `--cls-add`, refactor `--cls-refactor`, SZZ link `--danger`, fix proximity `--cls-rename`, author churn `--ink-3`, co-change spike `--cls-move`.

### 8.12 Index health

The badge in the top bar says Complete or Partial (for the open symbol's history, or the index when none is open), with the reasons for screen readers and in its title. Clicking it opens a drawer: indexed commits, indexed and repository HEAD, the stages (Symbols, Lineage, Change classes, Co-change, Imports, SZZ, Suspects) and how far each is behind, and recorded issues by kind with counts and bars, with one sentence on why issues are expected.

### 8.13 Palette and shortcut sheet

- **Ctrl/Cmd K:** a large Newsreader input, results with kind, name and path (the match underlined in accent), arrow keys and Enter, a key legend at the bottom. An empty query lists the most reworked symbols; a typed query searches the whole index once typing pauses (up to 30 results, with a note when the search hit its time budget).
- **?:** every shortcut.

| Key        | Action                         |
| ---------- | ------------------------------ |
| Ctrl/Cmd K | Find a function, class or file |
| ↑ ↓ or j k | Previous / next layer          |
| p          | Replay, or pause               |
| [          | Show or hide the files         |
| ]          | Show or hide the suspects      |
| ?          | Shortcut sheet                 |
| Esc        | Close any overlay              |

Single-key shortcuts never fire while typing in a field.

---

## 9. Components

- **Chips** (class filters, legends): pill, 1px `--line`, swatch + label + count. Off: 40% opacity and a hollow swatch.
- **Toggles** (theme, Diff/Typing, speed): a bordered group; the pressed option is `--bg-hover` (or accent fill for Diff/Typing).
- **Buttons:** text buttons with a hairline or none; the Replay button is the one outlined accent pill.
- **Tags** (`renamed`, `moved`, `born`, `MODIFIED`): mono, uppercase, 9.5-10px, 1px border in their color.
- **kbd:** mono 10.5px, 1px border with a 2px bottom border.
- **Strips:** vertical label, hint, chevron, key.
- **Toast:** bottom-left, raised, 3px `--danger` left bar for errors; disappears after 7s (errors) or 2.5s.
- **Empty states:** one plain sentence saying what would appear and how to get it.

---

## 10. Motion

Motion shows where something came from or what changed. Rules:

1. Animate `transform` and `opacity` (plus SVG stroke drawing and Cytoscape node positions). Never animate layout properties, except the panel grid when a side panel collapses.
2. Entrances use `--ease-out`; most run 0.2-0.8s, with staggers of 14-70ms per item, capped at about 30 items.
3. **Every animation ends on the true value**: counters stop at the exact number, bars at their width, nodes at their positions. Animations are visual only and never delay data.
4. Nothing animates while scrolling: the core sample's entrance runs once per symbol, not when virtualized rows mount.
5. `prefers-reduced-motion: reduce` turns all of it off (`base.css`), and counters show their final value at once.

| Where                    | Motion                                                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Opening a symbol         | layers drop in from the top and each bar grows to its width (once)                                                        |
| Overview                 | numbers count up; stats rise in turn; churn and author bars grow from the left; the sediment record settles left to right |
| Suspects                 | the list cascades in; evidence bars fill from the left; evidence rows rise in turn                                        |
| Selecting a layer        | the layer details rise in; changed diff lines enter (added lines from a green tint, removed from a red one)               |
| Typing                   | the caret, selections and typed text (section 8.6)                                                                        |
| Replay                   | the pinned header rises in; the progress bar eases; the current layer glows; the Replay button pulses                     |
| Switching views          | the new view fades and rises 4px                                                                                          |
| Co-change                | partners travel out from the center to their places                                                                       |
| Imports                  | curves draw themselves; the center file pops in                                                                           |
| Palette, repository menu | results and options cascade in                                                                                            |
| Menus, dialogs, drawer   | pop or slide in (0.15-0.22s)                                                                                              |
| Theme                    | colors cross-fade (0.4s)                                                                                                  |

---

## 11. Accessibility

- WCAG 2.2 AA in both themes for text and controls. `--ink-4` is never the only carrier of a readable value.
- Visible focus everywhere: 2px `--focus` outline with 2px offset. A skip link goes to the stage.
- Everything works by keyboard (section 8.13), including the core sample (`listbox` with `aria-activedescendant`), the repository menu and the palette.
- Names for icon-only controls (collapse chevrons, strips, the `?` button). Status changes use `role="status"`; errors `role="alert"`.
- The core sample's accessible name is "Symbol Timeline (N)"; the co-change graph has its ranked list as the text alternative; the sediment chart has an `aria-label` summary.
- Never color alone (section 4.2). Never hover alone: everything shown on hover is also in a list or a title.
- Reduced motion (section 10).

---

## 12. The public site (landing page)

Optional until the app is stable. It must look designed for this product.

1. **Header:** wordmark left; "Docs", "Source", theme switch. A plain bar with a bottom hairline.
2. **Opening:** a large left-aligned Newsreader headline of 6 to 8 concrete words ("See how every function got here."), one sentence, one primary link ("Read the docs") and one text link ("View source").
3. **The real thing:** a live core sample of a real open-source function, replaying in Typing mode, using the actual components.
4. **A worked case, not a feature list:** one investigation in 4 to 5 numbered steps, each pairing a sentence with the real artifact (a lineage reason string, a diff, a suspect with its evidence).
5. **What Strata will not tell you:** suspects are not causes, parsing can fail on broken files, how partial data is shown.
6. **How it works:** one vertical diagram from git to the core sample, one line per stage.
7. **Install:** a mono code block with copy, requirements (Node 20+, Git), a link to the docs.
8. **Footer:** license, source, version.

Not on the site: feature-card grids, icon rows, gradient heroes, screenshots in browser chrome, stat strips, testimonials, newsletter popups, chat widgets. Numbers only from `bench/` results, with the repository and commit count cited. Sentence case, no exclamation marks, no emoji.

---

## 13. Implementation rules

1. **Tokens only** in component CSS, except the uses listed in section 2.
2. **Plain CSS** with custom properties in `styles/tokens.css`, `styles/base.css` (reset, grain, focus, reduced motion) and `styles/app.css`. No UI kit, no Tailwind.
3. **Plain JavaScript** (ESM, JSDoc types, `React.createElement`), no JSX and no build step besides Vite for the web bundle.
4. **One file per panel** in `src/components/`; pure logic in `src/*.js` (`typing.js`, `diff.js`, `graph.js`, `virtualize.js`, `search.js`, `format.js`, `classes.js`) with unit tests in `test/`.
5. **Never freeze on large data.** Virtualize the core sample, cap graphs (25 by default, 150 at most) and import sides (18), page the file rail, budget typing (about 5s per version).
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
- [ ] Serif for names and titles, sans for controls, mono for data?
- [ ] Do hover and keyboard focus feel intentional?
- [ ] Does the light theme look designed, or merely inverted?
- [ ] Are there real names, paths, hashes and numbers on screen?

If more than two fail, the screen is not done.

---

## 15. Decisions log

| Date       | Decision                                                                                                                                                                                                                    |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-12-15 | Redesign around the core sample (layer per version, width = size, color = class) instead of a lane timeline; a custom diff instead of Monaco; a sediment-record overview. New palette (Basalt and Limestone, magma accent). |
| 2026-12-15 | Repository switcher and per-repository URLs (`strata serve` serves every indexed repository).                                                                                                                               |
| 2026-12-15 | Side panels collapse to strips instead of being resizable; the suspects start collapsed on narrow windows instead of becoming a bottom drawer.                                                                              |
| 2026-12-15 | The symbol header scrolls away with a pinned tab bar, so code gets the height.                                                                                                                                              |
| 2026-12-15 | Replay and Typing playback added; motion rules rewritten (section 10): entrances up to about 0.8s and staggered cascades are allowed when they show where something came from, and all end on true values.                  |
| 2026-12-15 | Former bans relaxed with scoped uses (section 2): blur on pinned bars and overlays, glow on live indicators, the churn-meter gradient and meaning-bearing stripes, pills for toggles, film grain.                           |
| 2026-12-15 | Typing playback shows exactly one caret, only while editing; the active line has no bar (a bar read as a second cursor).                                                                                                    |

Record later decisions here, with before/after screenshots in both themes when they change how a screen looks.
