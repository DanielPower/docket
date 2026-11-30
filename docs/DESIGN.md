# Docket design guidelines

Docket is a power-user tool for reviewing and filing documents. The UI is built
to be dense, calm and exact: you should see what the AI proposed, what filing
will do, and where every value came from, without hunting. Looks never cost
function. If a change makes something prettier but hides information, adds a
click, or lowers density, don't make it.

The source of truth is code: the tokens at the top of `web/src/global.css` and
the shared classes in `web/src/ui.module.css`. This file explains how to use
them. When you build or change UI, follow it, and if you need something it
doesn't cover, add a token or shared class (and a line here) rather than a
one-off value.

## Principles

1. **Information first.** Never truncate a value to fit a marker, label or
   button. Never hide what the AI proposed or changed behind a hover or a fold.
   Folding is only for empty optional fields.
2. **Dense, not cramped.** 13px text, 28px controls and rows, 1px rules between
   rows instead of gaps between cards. No decorative whitespace.
3. **One way to do each thing.** Reuse the shared building blocks below. Two
   screens that show the same kind of thing look the same.
4. **Colour means something.** Colour is by role (see below), never decoration.
5. **Both themes, both sizes.** Every change works in light and dark, on a
   desktop and on a phone (see "Phones").

## Tokens

Use variables, not raw values. `scripts/check-css-modules.mjs` keeps global CSS
to variables and element defaults; component styles live in `*.module.css`.

### Type

| Token | Size | Use |
|---|---|---|
| `--fs-xs` | 11px | group labels (uppercase, 600, `letter-spacing: .06em`), tags, counts |
| `--fs-sm` | 12px | meta lines, secondary lines in rows, table headers, field notes |
| `--fs-md` | 13px | body text, values, controls (the base) |
| `--fs-lg` | 15px | titles of sub-panels and dialogs (batch confirm, peek) |
| `--fs-xl` | 18px | the subject of a screen: page titles, the document or object title |

- Weights: 400 body, 500 emphasis and controls, 600 titles and labels. No 700.
- IBM Plex Sans for everything; IBM Plex Mono only for identifiers (VIN,
  invoice numbers), component and field keys, and keyboard shortcuts.
- Numbers use tabular figures (set on `:root`); right-align numeric columns.
- The one exception to the scale: inputs are 16px on touch screens so phones
  don't zoom (in `global.css`).

### Space and size

- A 4px grid: `--s1` 4, `--s2` 8, `--s3` 12, `--s4` 16, `--s5` 24.
- `--gutter` (12px) is the horizontal padding of every panel, bar and list row.
- `--topbar-h` 40px. `--bar-h` 36px for every bar under the top bar (viewer
  toolbars, list headers, tabs), so neighbouring columns line up.
- `--control-h` 28px default controls, `--control-sm` 24px compact ones.
- `--row-h` 28px for label/value rows and table rows.

### Radius and elevation

- `--r-sm` 3px for tags, dots and kbd; `--r` 5px for controls; `--r-lg` 8px for
  panels, cards, menus and notices. Sheets on phones use 12px top corners.
- Panels are flat with 1px borders. Shadows only on things that float:
  `--shadow-pop` for menus, the command palette, sheets and toasts;
  `--shadow-page` for document pages and thumbnails.

### Colour

Surfaces, from back to front: `--canvas` (behind document pages), `--bg` (the
app), `--panel`, then `--sunk` (wells, table headers), `--hover` and `--raised`
(menus, sheets). In dark mode surfaces get lighter as they come forward, and
hover is always lighter than the panel.

Text: `--text`, `--text-2` (secondary), `--muted` (labels, meta), `--faint`
(placeholders, disabled). Borders: `--border`, `--border-soft` (between rows).

Roles. Nothing else gets these colours:

| Role | Tokens | Means |
|---|---|---|
| Accent | `--accent`, `--accent-text`, `--accent-soft` | actions, selection, links, AI |
| Creates | `--new`, `--new-soft` | new objects and components, "+" effects |
| Look at this | `--change`, `--change-soft`, `--infer`, `--infer-line` | needs you, changes to existing things, inferred values |
| Wrong | `--danger`, `--danger-soft` | couldn't read, overdue, destructive actions, required marks |

- Filled buttons use `--accent` with `--accent-ink`. Blue text (links, link
  buttons) uses `--accent-text`, which is lighter in dark mode.
- Merged parts use `--part-1` to `--part-4`; "matched by meaning" uses
  `--meaning`; overlays use `--scrim`, `--chrome` and `--chrome-ink`.
- Component colours appear only as small dots (`ui.dot`, `Dot`), never behind
  text. New components get one of the presets in
  `server/src/shared/swatches.ts`, which read on both themes; the editor offers
  them as swatches, with Custom for anything else.

## Building blocks

Import shared classes as `ui` from `ui.module.css` and combine with `cx()`.

- **Buttons.** Default `<button>` is secondary. `ui.primary` for the one main
  action of a view (File, Save, Upload, New …). `ui.ghost` for toolbar and
  "more" (⋯) buttons, `ui.icon` for icon-only, `ui.link` for inline actions,
  `ui.danger` for destructive ones, `ui.compact` inside dense rows and toolbars.
  Header actions next to each other share the same size and style.
- **Either/or switches** (Table/Cards, Page/Text): `ui.segmented` with
  `ui.segOn` on the chosen button. Don't style a new one.
- **Bars** under the top bar: `ui.bar` (36px, gutter, bottom border). A screen
  has one bar above a document, not two; pass extra controls into the viewer's
  toolbar (`PdfViewer`'s `toolbarStart`).
- **Page header**: `ui.pageHead` holding an `h2`, a one-line `p` description,
  `ui.spacer`, then filters and the primary action on the right.
- **Detail header**: title (18px) first, then one muted meta line (date ·
  source · file), then actions. Same in the inbox review, document page and
  object page.
- **Label/value lists**: `ui.kv` (a `<dl>`), ruled 28px rows with a 120px label
  column. Use it for every read or edit view of fields.
- **Section heads**: `ui.sectionHead` with the component's dot then its name.
- **Group labels** in lists: `ui.groupHead` ("NEEDS YOU 2").
- **Lists and tables**: `ui.list` / `ui.listItem`, `ui.table` inside
  `ui.tableWrap`. Rows highlight with `--hover`; the selected row uses
  `ui.listItemActive` (accent tint plus a 3px accent edge).
- **Tags**: `ui.tagNew`, `ui.tagChange`, `ui.tagWarn` (10px uppercase, 600).
- **Notices**: `ui.alert` with `ui.warn` or `ui.error`; `ui.aiNote` and
  `ui.aiMark` for text the AI wrote.
- **Menus**: `<details className={ui.menuWrap}>` with `ui.menu`.
- **Value markers** in the review: a glyph in its role colour (≈ inferred,
  "you", "rev") followed by its short note. The value always keeps its full
  width; the note is what shrinks.

## Content

- **Dates are always `YYYY-MM-DD`**, everywhere: lists, tables, fields, meta
  lines. Durations ("1 min before") are fine as words.
- Money: two decimals with the currency code after, in `--muted`
  (`246.00 CAD`).
- Sentence case for labels and buttons. Buttons say what they do, and the File
  button names its effects ("File · creates 1 object").
- Show shortcuts with `<kbd>`, and hide them on touch screens.

## Phones

Follow the existing phone layout (breakpoints at 700px and 1000px): a bottom
tab bar on phones, stacked columns below 1000px with `minmax(0, 1fr)` tracks,
sticky bars above the 52px tab bar using `env(safe-area-inset-bottom)`, `100dvh`
rather than `100vh`, and no padding around PDF pages. Touch targets are at
least 36px (`pointer: coarse`).

## Before you finish a UI change

- No raw px font sizes, radii, colours or shadows in your CSS; tokens only.
- Looked at it in light and dark, at desktop width and at 390px.
- Nothing truncates that the user needs to read; nothing new hides AI output.
- Reused a shared class where one exists, or added one to `ui.module.css` and
  a line to this file.
