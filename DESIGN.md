# Strata Design System

The visual and interaction rules for Strata's web UI (`packages/web`) and its public site. Read this before building or changing any screen. Product behavior lives in `STRATA.md`; this file covers how it looks, reads and feels.

If a screen you are building is not covered here, extend the system in this file first, then build the screen.

---

## 1. Design intent

Strata is an investigation tool. People use it to work out why code looks the way it does, often while debugging something broken. The interface should feel like a good lab notebook or a well-kept case file: quiet, precise, dense where it needs to be, and trustworthy.

**The name is the concept.** Strata are layers of sediment, each one a record of a period of time. The visual language borrows from that: horizontal bands, hairline rules, earth-toned neutrals, and a single warm accent. History reads top to bottom, like a cross-section.

### Principles

1. **Evidence over decoration.** Every pixel either carries information or helps you read it. If a visual element could be deleted without losing meaning, delete it.
2. **Density with calm.** Developers want a lot on screen. Achieve that with tight, consistent spacing and strong alignment, not with clutter.
3. **Never lie with color.** Color is never the only carrier of meaning. Every change type has a color, a shape and a text label.
4. **Show the reasoning.** Scores, reasons and evidence are first-class UI, not hidden in tooltips.
5. **Honest about gaps.** Partial data, skipped commits and low-confidence matches are visible and labelled, never smoothed over.
6. **Two real themes.** Light and dark are both designed, not one inverted from the other.
7. **Feels made by a person.** Specific choices, uneven rhythm where it helps, real content. See section 14.

---

## 2. Hard bans

Anything in this list is a bug. Do not ship it, do not add "just this once".

- **No glassmorphism.** No `backdrop-filter`, no translucent frosted panels, no blur behind surfaces. Surfaces are opaque.
- **No emojis** anywhere: UI text, buttons, empty states, commit messages we render, docs, placeholder content, alt text. Use icons or words.
- **No three-equal-cards rows.** No grid of three (or four, or six) identical cards each with an icon, a bold title and two lines of text. No card-per-feature layouts. No "cards everywhere" dashboards; use rules, tables, and plain sections.
- **No gradients** on text, buttons, backgrounds or borders. No mesh gradients, aurora blobs, or glow.
- **No glow or neon shadows.** No colored box-shadows.
- **No purple-to-blue "AI" palette.** No indigo/violet accent.
- **No pill-everything.** No `border-radius` above 6px except full circles for timeline marks and avatars.
- **No stock illustrations**, 3D blobs, abstract floating shapes, or tilted device mockups.
- **No fake social proof**: no logo wall, no "10k+ developers" counters, no testimonials.
- **No centered-everything hero** with a gradient headline and two buttons.
- **No icon-in-a-circle** bullet lists.
- **No spinner-only loading** for anything longer than 300 ms; use skeletons that match the final layout.
- **No hard-coded colors, sizes or fonts in components.** Tokens only (section 4).
- **No lorem ipsum, "John Doe", or placeholder charts.** Use real data from a fixture repo.
- **No marketing filler words** in copy: "seamless", "supercharge", "unlock", "revolutionize", "powerful", "effortless", "next-generation", "leverage", "cutting-edge".

---

## 3. Brand

- **Wordmark:** "Strata" set in Newsreader (section 5), weight 500, tight tracking (-0.01em), sentence case.
- **Mark:** four horizontal bars stacked with 3px gaps, of unequal lengths (100%, 72%, 88%, 55%), left-aligned, using `--text` for three bars and `--accent` for the second. Square ends, no rounding. Works at 16px as a favicon.
- **Voice:** plain, specific, a little dry. State what the thing does and show it. Say "commit" not "change event", "symbol" not "code entity".

---

## 4. Design tokens

All styling flows from CSS custom properties defined once in `packages/web/src/styles/tokens.css`. Components reference tokens only.

### 4.1 Color: light theme

| Token             | Value     | Use                                                 |
| ----------------- | --------- | --------------------------------------------------- |
| `--bg`            | `#F7F5F0` | App background (warm paper)                         |
| `--surface`       | `#FCFBF8` | Panels, popovers, inputs                            |
| `--sunken`        | `#EFECE4` | Wells, code backgrounds, table header               |
| `--border`        | `#DAD5C8` | Hairlines, dividers                                 |
| `--border-strong` | `#B9B2A1` | Input borders, emphasized rules                     |
| `--text`          | `#1D1B17` | Primary text                                        |
| `--text-muted`    | `#5E594E` | Secondary text                                      |
| `--text-faint`    | `#6B665A` | Tertiary text, metadata (still passes AA on `--bg`) |
| `--accent`        | `#A8431A` | Links, primary action, selection (rust)             |
| `--accent-hover`  | `#8C3513` | Hover/pressed                                       |
| `--accent-soft`   | `#F1DDD0` | Selected row, active tab background                 |
| `--on-accent`     | `#FFFFFF` | Text on accent fills                                |
| `--focus`         | `#2B5FAD` | Focus ring                                          |
| `--danger`        | `#B0264A` | Errors, destructive                                 |
| `--warning`       | `#9A6A12` | Partial-data and caution banners                    |
| `--success`       | `#3E7C52` | Completed states                                    |

### 4.2 Color: dark theme

Dark is designed on its own: warm near-black, never pure `#000`, lower-chroma surfaces, accents lightened to hold contrast.

| Token             | Value     |
| ----------------- | --------- |
| `--bg`            | `#141310` |
| `--surface`       | `#1B1A16` |
| `--sunken`        | `#0F0E0B` |
| `--border`        | `#2E2C25` |
| `--border-strong` | `#4A4639` |
| `--text`          | `#ECE8DD` |
| `--text-muted`    | `#A9A394` |
| `--text-faint`    | `#8B8576` |
| `--accent`        | `#E58A58` |
| `--accent-hover`  | `#F0A074` |
| `--accent-soft`   | `#3A2418` |
| `--on-accent`     | `#1A0F08` |
| `--focus`         | `#7FB0F0` |
| `--danger`        | `#F0708F` |
| `--warning`       | `#D9A441` |
| `--success`       | `#6FBF88` |

### 4.3 Change-class colors (data encoding)

Used on timeline marks, badges, diff gutters, and graph edges. **Each also has a fixed shape and a text label.** See section 8.

| Class     | Light     | Dark      | Shape               |
| --------- | --------- | --------- | ------------------- |
| add       | `#3E7C52` | `#6FBF88` | filled circle       |
| behavior  | `#B7791F` | `#E3B04B` | filled square       |
| signature | `#1F7A7A` | `#5CC0BE` | filled diamond      |
| format    | `#8A8577` | `#8F8A7C` | hollow small circle |
| rename    | `#2F63B0` | `#7DA7EE` | hollow triangle     |
| move      | `#4B6A8A` | `#8DAAC6` | filled triangle     |
| refactor  | `#6B52A8` | `#A996E3` | filled hexagon      |
| delete    | `#B0264A` | `#F0708F` | cross               |

**Suspect** is not a class. It is an overlay: a 2px `--accent` ring around any mark, plus the word "suspect" in the evidence panel.

The palette must pass a color-vision-deficiency check (simulate protanopia, deuteranopia, tritanopia). Shape and label carry the meaning if color fails.

### 4.4 Spacing, radius, borders, elevation

- **Spacing scale (4px base):** `--s-1: 4px`, `--s-2: 8px`, `--s-3: 12px`, `--s-4: 16px`, `--s-5: 24px`, `--s-6: 32px`, `--s-7: 48px`, `--s-8: 72px`. Use no other values.
- **Radius:** `--r-0: 0`, `--r-1: 2px` (tags, badges), `--r-2: 4px` (buttons, inputs), `--r-3: 6px` (popovers, dialogs). Nothing larger.
- **Borders:** 1px solid `--border`. Emphasis is `--border-strong`, not thicker lines (except 2px focus ring and 2px suspect ring).
- **Elevation:** surfaces are separated by borders and background tone, not shadows. Only popovers, menus, tooltips and dialogs get a shadow, and it is one neutral shadow: `0 4px 16px rgb(0 0 0 / 0.12)` in light, `0 4px 16px rgb(0 0 0 / 0.5)` in dark. Never colored.

### 4.5 Token file

```css
:root,
:root[data-theme="light"] {
  color-scheme: light;
  --bg: #f7f5f0;
  --surface: #fcfbf8;
  --sunken: #efece4;
  --border: #dad5c8;
  --border-strong: #b9b2a1;
  --text: #1d1b17;
  --text-muted: #5e594e;
  --text-faint: #6b665a;
  --accent: #a8431a;
  --accent-hover: #8c3513;
  --accent-soft: #f1ddd0;
  --on-accent: #ffffff;
  --focus: #2b5fad;
  --danger: #b0264a;
  --warning: #9a6a12;
  --success: #3e7c52;
  --c-add: #3e7c52;
  --c-behavior: #b7791f;
  --c-signature: #1f7a7a;
  --c-format: #8a8577;
  --c-rename: #2f63b0;
  --c-move: #4b6a8a;
  --c-refactor: #6b52a8;
  --c-delete: #b0264a;
  --shadow-pop: 0 4px 16px rgb(0 0 0 / 0.12);
}

:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #141310;
  --surface: #1b1a16;
  --sunken: #0f0e0b;
  --border: #2e2c25;
  --border-strong: #4a4639;
  --text: #ece8dd;
  --text-muted: #a9a394;
  --text-faint: #8b8576;
  --accent: #e58a58;
  --accent-hover: #f0a074;
  --accent-soft: #3a2418;
  --on-accent: #1a0f08;
  --focus: #7fb0f0;
  --danger: #f0708f;
  --warning: #d9a441;
  --success: #6fbf88;
  --c-add: #6fbf88;
  --c-behavior: #e3b04b;
  --c-signature: #5cc0be;
  --c-format: #8f8a7c;
  --c-rename: #7da7ee;
  --c-move: #8daac6;
  --c-refactor: #a996e3;
  --c-delete: #f0708f;
  --shadow-pop: 0 4px 16px rgb(0 0 0 / 0.5);
}
```

---

## 5. Typography

Three families, each with one job. Self-host through Fontsource so the app works offline and never depends on a font CDN.

| Role            | Family        | Package                                     | Use                                                                        |
| --------------- | ------------- | ------------------------------------------- | -------------------------------------------------------------------------- |
| Display / prose | Newsreader    | `@fontsource-variable/newsreader`           | Page titles, the wordmark, landing headlines, empty states, long-form text |
| UI              | IBM Plex Sans | `@fontsource/ibm-plex-sans` (400, 500, 600) | Controls, labels, tables, navigation                                       |
| Code and data   | IBM Plex Mono | `@fontsource/ibm-plex-mono` (400, 500)      | Code, diffs, commit hashes, paths, scores                                  |

Fallback stacks: serif `Georgia, "Times New Roman", serif`; sans `system-ui, -apple-system, "Segoe UI", sans-serif`; mono `ui-monospace, "SF Mono", Menlo, Consolas, monospace`. Use `font-display: swap`.

### Scale

Dense tool, so the UI base is **14px**.

| Token         | Size / line-height | Family            | Use                             |
| ------------- | ------------------ | ----------------- | ------------------------------- |
| `--t-display` | 48 / 52            | Newsreader 500    | Landing headline only           |
| `--t-h1`      | 32 / 38            | Newsreader 500    | Page titles                     |
| `--t-h2`      | 22 / 28            | Newsreader 500    | Section titles                  |
| `--t-h3`      | 15 / 22            | Plex Sans 600     | Panel and group headings        |
| `--t-body`    | 14 / 21            | Plex Sans 400     | Default UI text                 |
| `--t-small`   | 12 / 17            | Plex Sans 400/500 | Metadata, badges, axis labels   |
| `--t-code`    | 13 / 20            | Plex Mono 400     | Code, diffs, hashes             |
| `--t-prose`   | 17 / 28            | Newsreader 400    | Long-form copy (max width 64ch) |

Rules:

- Numbers in tables and axes use `font-variant-numeric: tabular-nums`.
- Commit hashes display as the first 7 characters in mono; full hash on copy.
- No all-caps body text. Small uppercase labels allowed only for section eyebrows at 11px with `letter-spacing: 0.06em`, used sparingly.
- No text below 12px. No text lighter than `--text-faint`.
- Max line length for prose is 64ch; for UI text blocks 72ch.

---

## 6. Themes: implementation

1. Three user choices: **System**, **Light**, **Dark**. Default is System. Stored in `localStorage` under `strata.theme`; every read and write is wrapped in `try/catch`, and the app works when storage is unavailable.
2. The resolved theme is written to `<html data-theme="light|dark">`. The tokens in 4.5 key off that attribute.
3. **No flash.** An inline script in `index.html`, before any CSS paints, reads the stored choice (or `matchMedia('(prefers-color-scheme: dark)')`) and sets `data-theme` synchronously.
4. While in System mode, listen for `matchMedia` change events and update live.
5. The theme switch lives in the top bar (a three-option segmented control with text labels "System / Light / Dark"), not buried in a menu.
6. **Third-party surfaces must follow the theme:**
   - Monaco: define `strata-light` and `strata-dark` themes from the tokens; switch with `monaco.editor.setTheme`.
   - d3 / visx charts: read colors with `getComputedStyle(document.documentElement)` and re-render on theme change.
   - Cytoscape / Sigma: build the stylesheet from tokens, and update it when the theme changes.
   - Scrollbars and form controls: covered by `color-scheme`.
7. Both themes are visually checked on every screen before merge (section 13).

Dark-mode specifics: do not use pure black or pure white; do not rely on shadows for separation (borders carry it); desaturate large color areas; diff add/delete backgrounds use low-opacity tints of the class color over `--surface`, not bright fills.

---

## 7. Layout

### 7.1 App shell

```
┌────────────────────────────────────────────────────────────┐
│ Top bar: wordmark | repo selector | search (Ctrl+K) | theme │ 48px
├───────────┬──────────────────────────────────┬─────────────┤
│ Left rail │ Workspace                        │ Inspector   │
│ 260px     │ (timeline, diff, graph)          │ 340px       │
│ symbols,  │                                  │ evidence,   │
│ files     │                                  │ commit info │
└───────────┴──────────────────────────────────┴─────────────┘
```

- Left rail and inspector are resizable (drag handle, double-click to reset) and collapsible. Sizes persist.
- Panels are separated by 1px borders. No gaps, no floating rounded panels, no drop shadows between them.
- The workspace is the star: it gets all spare width.
- Below 1100px the inspector becomes a bottom drawer; below 760px the left rail becomes an overlay opened from the top bar. The tool is desktop-first, but nothing may break or overflow at 360px.

### 7.2 Grid and rhythm

- 4px spacing scale only. Vertical rhythm comes from consistent gaps between sections: 24px between groups, 12px within.
- Alignment matters more than ornament: everything aligns to a shared left edge within a panel.
- Vary density deliberately. The timeline is dense; the evidence panel breathes. Uniform padding everywhere is a sign of auto-generated UI.

### 7.3 Strata bands

The signature motif. Used in three places and nowhere else:

1. **Timeline background:** alternating very subtle horizontal bands (between `--bg` and `--sunken`) marking time periods (months or releases), with the label at the left edge.
2. **Page section dividers on the public site:** a stack of 1 to 4 hairline rules of varying tone.
3. **The mark.**

Do not use bands as general decoration, background patterns or hero art.

---

## 8. Core views

### 8.1 Symbol timeline (main view)

The reason Strata exists. Spend the most design effort here.

- **Axis:** time (or commit sequence, toggle) horizontal; lanes vertical. One lane per lineage branch (renames/moves/splits create visible branching lanes).
- **Marks:** one per symbol version, drawn with the shape and color from 4.3. Size 10px; 14px on hover or selection. Hit target at least 24px.
- **Lineage edges:** 1.5px lines between marks; solid for same-file edits, dashed for moves and renames, with a small label of the edge type on hover and in the inspector.
- **Selection:** a selected mark gets a 2px `--text` outline and the matching row in the commit list gets `--accent-soft`.
- **Suspect overlay:** accent ring (section 4.3).
- **Filters:** a row of toggle chips above the timeline, one per change class, each showing its shape, color and a text label. Plus author filter and date range.
- **Legend:** always visible, collapsible. Same chips double as the legend and the filter.
- **Large histories:** virtualized horizontally. Above 2,000 marks in view, aggregate into density bars and expand on zoom. Never render unbounded DOM nodes (prefer canvas past 2,000).
- **Keyboard:** left/right to move between versions, Enter to open the diff, `f` to cycle filters, `/` to search.

### 8.2 Symbol diff

- Monaco diff, side by side by default, inline option, scoped to **the symbol only**, not the whole file.
- Changed-line backgrounds use low-opacity tints of `--c-add` and `--c-delete`; moved blocks use `--c-move`.
- A header strip shows: change class badge, commit hash (mono), author, date, and the lineage edge reason, e.g. `body similarity 0.91, same signature`.
- If the change is format-only, say so in the header and offer "Hide whitespace and formatting changes", on by default for that class.

### 8.3 Evidence panel (inspector)

Every claim carries its evidence.

- Order: what it is, why Strata believes it, then raw data.
- Score shown as a number plus a thin horizontal meter (a 4px bar on `--sunken`), never as a pie or gauge.
- Evidence lines are plain rows: label on the left, value on the right in mono, like a receipt.
- Suspects are headed "Suspects" with a one-line reminder: "Ranked by evidence. Not proof of cause." A bisect result, if run, is the only thing labelled "Introduced the failure".

### 8.4 Co-change graph

- Node cap of 300 visible by default with a visible "Showing 300 of 4,182. Raise limit / filter" control. Never freeze the browser.
- Node size by change count; edge thickness by confidence; edge opacity never below 0.4 so it stays readable.
- Layout is deterministic (seeded) so the same query always looks the same.
- Labels appear for the top-N nodes by weight and on hover; avoid label soup.
- Clicking a node recentres the graph and loads its details in the inspector.

### 8.5 Dependency explorer

- Import graph at a chosen commit, with a time slider beneath. The slider shows commit ticks and the current date as text.
- Added edges fade in with `--c-add`, removed edges are shown briefly in `--c-delete`; respect reduced motion by switching instantly.

### 8.6 Index status

- A plain table of runs and an issues list grouped by kind (`blob_too_large`, `parse_timeout`, `binary`...). Counts, not charts. Link each issue group to the affected files.
- Progress for a running index: a thin determinate bar, commits/sec, ETA, and peak memory as text.

---

## 9. Components

All components live in `packages/web/src/components/`, take only token-based styling, and are documented with every state.

**Buttons.** Three variants: primary (`--accent` fill, `--on-accent` text), secondary (1px `--border-strong`, transparent fill), ghost (no border, text color). Height 32px (28px compact). Radius `--r-2`. Label is a verb: "Index repository", "Copy hash". Icon-only buttons require an accessible name and a tooltip. Disabled state is lowered contrast with a `not-allowed` cursor and a reason in the tooltip.

**Inputs.** 32px, `--surface` fill, 1px `--border-strong`, `--accent` border on focus plus the focus ring. Labels sit above the field, always visible (no placeholder-as-label). Errors appear below in `--danger` with text, not only color.

**Tabs.** Underline style: 2px `--accent` underline on the active tab, no filled pills.

**Tables.** No zebra striping and no heavy borders: 1px bottom rule per row, `--sunken` header, sticky header, tabular numerals, right-aligned numbers. Row hover is `--sunken`; selected row is `--accent-soft`. Virtualize beyond 200 rows.

**Badges.** 20px high, `--r-1`, 1px border in the class color, text in the text color (not the class color, for contrast), with the class shape icon at the left. Example: `[◆ signature]` drawn as an SVG, never as a text glyph.

**Tooltips.** Plain, opaque `--surface`, 1px border, `--shadow-pop`. Short. Never the only place a critical fact lives.

**Command palette (Ctrl+K).** Search symbols, files, commits, and commands. Opaque surface, 1px border, top-aligned, results grouped with headings. Fully keyboard operable.

**Banners.** Full-width within the panel, 1px border and left 3px bar in the status color, icon plus text. Partial-data banner copy example: "12 commits touching this symbol were skipped (too many files). History may have gaps." with a "See skipped commits" link.

**Empty, loading, error.**

- Empty: one plain sentence saying what would appear and how to get it, plus the one action. Newsreader for the sentence. No illustration. Example: "No repository indexed yet. Run `strata index .` in a project, then reload."
- Loading: skeleton shapes matching the final layout. Under 300 ms show nothing.
- Error: what failed, what Strata did instead, what to try, and a "Copy diagnostics" button. Never a bare "Something went wrong".

**Icons.** One set only: Lucide at 16px and 20px, 1.5px stroke, inheriting `currentColor`. Change-class shapes are custom SVGs (section 4.3). Never use emoji or Unicode symbols as icons.

**Avatars.** Square-ish (radius 2px), initials on a tone derived from the author hash within the muted palette; no photos fetched from third parties.

---

## 10. Motion

- Default durations 120ms (hover, focus) and 180ms (panels, drawers), `ease-out`. Nothing longer than 240ms.
- Animate only `opacity` and `transform`. Never animate layout properties.
- No decorative animation, no looping effects, no parallax, no scroll-triggered reveals.
- `prefers-reduced-motion: reduce` disables all non-essential motion; state changes happen instantly.
- Graph layout settling and the dependency slider are the only motion-heavy features, and both obey the reduced-motion rule.

---

## 11. Accessibility

- WCAG 2.2 AA minimum in both themes. Text contrast at least 4.5:1, UI components and graphics at least 3:1. Check every token pair, in both themes, in CI with a contrast script.
- Visible focus on every interactive element: 2px `--focus` ring with 2px offset. Never `outline: none` without a replacement.
- Everything operable by keyboard, including timeline navigation, graph node selection and the diff. Logical tab order. Skip link to the workspace.
- Charts have a text alternative: a table view toggle for the timeline ("View as table") and for the graph (list of nodes and edges).
- Semantics first: real `button`, `a`, `table`, headings in order. ARIA only where native elements cannot do the job.
- Hit targets at least 24x24px (32px for primary controls).
- Never rely on color alone (section 4.3). Never rely on hover alone.
- Respect `prefers-contrast` and `forced-colors` where practical: borders must remain visible.
- Support browser zoom to 200 percent without loss of function.

---

## 12. The public site (landing page)

Optional until the app is stable. It must look like it was designed for this specific product.

**Structure (left-aligned, asymmetric, content-first):**

1. **Header:** wordmark left; links "Docs", "Source", theme switch. No sticky blurred bar; a plain bar with a bottom hairline.
2. **Opening:** a Newsreader headline set large and left-aligned, 6 to 8 words, concrete. Example: "See how every function got here." One sentence below it. One primary button ("Read the docs") and one text link ("View source"). No second button, no badge, no "New".
3. **The real thing:** immediately below, a live-rendered (not screenshot) timeline of a real open source function from a fixture repo, using the actual components, interactive. This replaces any hero illustration.
4. **A worked case, not a feature list.** Tell one investigation as a short narrative in 4 to 5 numbered steps, each pairing a sentence with the real artifact it refers to: a lineage edge with its reason string, a diff, a suspect with its evidence rows. Steps alternate text-left/artifact-right and artifact-left/text-right. Separated by strata-band rules.
5. **Honesty section:** "What Strata will not tell you." Plainly states that suspects are not causes, that parsing can fail on broken files, and how partial data is shown. This builds more trust than any claim.
6. **How it works:** a single vertical diagram drawn in the product's own style (pipeline from git to timeline), with one line per stage.
7. **Install:** a mono code block with copy button, requirements (Node 20+, Git), and a link to the docs.
8. **Footer:** minimal: license, source, version.

**Not allowed on the site:** feature-card grids, icon rows, gradient heroes, screenshots in browser-window chrome, stat strips, testimonials, "trusted by", newsletter popups, cookie banners beyond what law requires, chat widgets.

**Copy rules:**

- Concrete over abstract: "Matches a renamed function across files with a similarity score and shows why" beats "Intelligent code understanding".
- Show real numbers only when they come from `bench/` results, and cite the repo and commit count.
- Sentence case everywhere. No exclamation marks. No emoji. Active voice.

---

## 13. Implementation rules (for agents and humans)

1. **Tokens only.** No raw hex, px colors or font names in component CSS. A Stylelint rule (`color-no-hex`, `declaration-property-value-disallowed-list`) enforces this outside `tokens.css`.
2. **Styling approach:** plain CSS with CSS custom properties, scoped through CSS Modules. No UI kit (no Material, Chakra, Ant, shadcn defaults), no Tailwind default theme. Headless primitives are allowed for behavior (menus, dialogs, comboboxes) if restyled fully to this system.
3. **Files:** `styles/tokens.css`, `styles/base.css` (reset, typography, focus), `styles/themes.js` (theme logic), `components/*`, `views/*`.
4. **Banned CSS:** `backdrop-filter`, `filter: blur` on surfaces, `linear-gradient`/`radial-gradient` for decoration, `box-shadow` with color, `border-radius` over 6px. A Stylelint rule fails the build on these.
5. **Banned characters in source and copy:** emoji (CI regex check over `packages/web` and `docs`).
6. **Build every component in both themes** and show all states: default, hover, focus, active, disabled, loading, error, empty.
7. **Use real data.** Develop against the fixture repo and one large indexed repo. If a screen only looks good with 5 items, test it with 50,000.
8. **Performance budget:** first meaningful paint under 1.5s on a mid-range laptop; interactions respond within 100ms; timeline pan and zoom at 60fps with 10k marks (canvas path); initial JS under 300 KB gzipped excluding Monaco, which loads lazily on first diff.
9. **Never freeze the UI on large data.** Cap, virtualize or paginate everything. A screen that can receive unbounded data must show a visible limit and how to change it.

### Visual QA before merge

Check each changed screen at 360, 768, 1280 and 1920px wide, in both themes, with: empty data, typical data, huge data, long names (200-character paths), a partial-data flag, an error state, and keyboard-only navigation. Capture Playwright screenshots for both themes and compare against the stored baselines.

---

## 14. Not looking auto-generated

Run this checklist on every screen and on the landing page.

- [ ] Could this screen belong to any other SaaS if the logo were swapped? If yes, bring in the strata motif or product-specific content.
- [ ] Is there a grid of identical boxes? Replace it with a table, a list with rules, or content of differing sizes.
- [ ] Is every element the same padding and the same radius? Vary density on purpose.
- [ ] Is anything centered that would read better left-aligned? Left-align by default.
- [ ] Is a decorative element carrying no information? Remove it.
- [ ] Does copy contain a banned word or a vague claim? Rewrite it with a specific fact.
- [ ] Is all text in one font weight and size range? Use the serif for titles and prose, sans for controls, mono for data.
- [ ] Do hovering and keyboard focus feel intentional?
- [ ] Does the dark theme look designed, or merely darkened?
- [ ] Are there real names, paths, hashes and numbers on screen instead of placeholders?

If more than two boxes fail, the screen is not done.

---

## 15. Decisions log

Record design decisions that deviate from or extend this file in `docs/adr/design-NNNN.md` with a before/after screenshot in both themes. Tokens change only through a PR that updates `tokens.css` and this file together.
