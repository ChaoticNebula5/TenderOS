---
name: TenderOS operator app
description: Design system for apps/web, the working bid-operations UI. "Paper trail", in light and dark, following the system setting.
colors:
  bg: "#F3EFE7"
  surface: "#FFFDF9"
  sunk: "#EAE4D8"
  ink: "#1E1913"
  ink-2: "#4A4136"
  ink-3: "#6B5F50"
  on-ink: "#FBF7F0"
  amber: "#855620"
  slate: "#3B5E64"
  alarm: "#A03B27"
  paper: "#FBF6EC"
  paper-ink: "#221B12"
colors-dark:
  bg: "#15110D"
  surface: "#1D1813"
  sunk: "#29221B"
  ink: "#F3ECE1"
  ink-2: "#C4B8A8"
  ink-3: "#9A8E7F"
  on-ink: "#15110D"
  amber: "#D9A05E"
  slate: "#93B7BC"
  alarm: "#E58068"
  paper: "#FBF6EC"
  paper-ink: "#221B12"
typography:
  display-xl:
    fontFamily: "Newsreader, Georgia, 'Times New Roman', serif"
    fontSize: "3.25rem"
    fontWeight: 300
    lineHeight: 1.04
    letterSpacing: "-0.028em"
  display-lg:
    fontFamily: "Newsreader, Georgia, 'Times New Roman', serif"
    fontSize: "3rem"
    fontWeight: 300
    lineHeight: 1.05
    letterSpacing: "-0.025em"
  display-md:
    fontFamily: "Newsreader, Georgia, 'Times New Roman', serif"
    fontSize: "2.5rem"
    fontWeight: 300
    lineHeight: 1.05
  display-sm:
    fontFamily: "Newsreader, Georgia, 'Times New Roman', serif"
    fontSize: "1.75rem"
    fontWeight: 400
    lineHeight: 1.15
    letterSpacing: "-0.015em"
  display-xs:
    fontFamily: "Newsreader, Georgia, 'Times New Roman', serif"
    fontSize: "1.4375rem"
    fontWeight: 400
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Archivo, 'Noto Sans Devanagari', 'Noto Sans Tamil', system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  data:
    fontFamily: "Archivo, 'Noto Sans Devanagari', 'Noto Sans Tamil', system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 400
    lineHeight: 1.4
    fontFeature: "'tnum' 1"
  label:
    fontFamily: "Archivo, 'Noto Sans Devanagari', 'Noto Sans Tamil', system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.2
rounded:
  paper: "2px"
  slip: "4px"
  nav: "6px"
  button: "7px"
  field: "9px"
  row: "10px"
  card: "14px"
  pill: "999px"
spacing:
  "1": "4px"
  "2": "8px"
  "3": "12px"
  "4": "16px"
  "5": "24px"
  "6": "32px"
  "7": "48px"
  "8": "64px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
    rounded: "{rounded.button}"
    height: "44px"
  button-secondary:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    height: "44px"
  pill:
    rounded: "{rounded.pill}"
    height: "24px"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.card}"
  field:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
---

# Design System: TenderOS operator app

> **Status: the colour tokens, the themes and this record are built; the
> screens are not yet redesigned.** `apps/web/src/styles/tokens.css` holds
> every value below, in light and dark, and the app follows the system
> setting. Every screen that exists today is recoloured through the
> transition names (see "In transition"), not redesigned: its layout,
> density, markup and copy are as they were. Each component and screen
> below is marked **built** or **not yet built**. Nothing marked "not yet
> built" may be described anywhere as if it exists (Copy rules).
>
> Numbers are labelled **measured** (computed or counted, method stated).
> `apps/web/src/styles/tokens.test.ts` computes every contrast pair from
> `tokens.css` and fails if any pair drops below its minimum (4.5:1 for
> text, 3:1 for lines, the focus ring and controls). The figures recorded
> in this file come from its run on 14 December.

## Overview

**Creative North Star: "Paper trail"**

A tender is paper: pages of requirements, forms, certificates, priced
sheets. TenderOS turns that paper into answers and back into a submission,
and every answer has to show where it came from. So the app is drawn as a
desk with paper on it. The working surface is warm and quiet in both
themes; the tender's own text, and the evidence behind an answer, appear as
cream paper laid on that surface, in both themes. When an operator sees
paper, they are looking at the source, not at something TenderOS wrote.

This is a tool used all day by people finishing tasks (confirm a
requirement, answer it, decide a gate, sign off). Scanning, consistency
and earned familiarity come before expression. The brand lives in a few
precise details: the Newsreader page title with one amber italic word, the
paper figure, tabular numerals and the amber focus ring.

**Principles**

1. **State first.** Every row, gate and finding shows its state before its
   detail.
2. **Colour is never the only signal.** A state's colour always has its
   label beside it in text (The Label Beside Rule).
3. **Show the source.** An answer shows the tender's words and the evidence
   it rests on, as paper, not a summary of them.
4. **The UI never claims more than the code does** (Copy rules).
5. **One way to do each thing.** One button vocabulary, one pill, one
   notice, one empty state, one INR formatter, one status map.

**Key characteristics:**
- Light and dark, following the system setting; a stored choice wins
  (Themes).
- Warm grounds, a three-step ink ramp, and three meaning colours: amber,
  slate and alarm.
- Newsreader for page, section and card titles; Archivo for everything an
  operator reads in a row or types.
- Cards on a soft shadow; paper on a deeper one.

## Colors

Every value lives in `apps/web/src/styles/tokens.css` and nowhere else. A
component reads a token by name; no stylesheet outside `tokens.css` holds
a raw colour (one listed exception, under "In transition"). The test
enforces this.

### Grounds

| Token | Light | Dark | For |
|---|---|---|---|
| `--bg` | `#F3EFE7` | `#15110D` | The page ground |
| `--surface` | `#FFFDF9` | `#1D1813` | Cards, panels, the rail |
| `--sunk` | `#EAE4D8` | `#29221B` | Hover and current fills, neutral pills, wells |

`--surface` means a card. The page ground is `--bg`.

### Neutral

| Token | Light | Dark | For |
|---|---|---|---|
| `--ink` | `#1E1913` | `#F3ECE1` | Main text; the primary button's fill |
| `--ink-2` | `#4A4136` | `#C4B8A8` | Secondary text |
| `--ink-3` | `#6B5F50` | `#9A8E7F` | Labels, meta, placeholders |
| `--on-ink` | `#FBF7F0` | `#15110D` | Text on an ink, amber or alarm fill |
| `--rule` | ink at 13% | ink at 15% | Hairlines: card and button outlines, dividers |
| `--rule-2` | ink at 8% | ink at 8% | Fainter hairlines between rows |
| `--control-border` | ink at 50% | ink at 40% | The line that marks a text field, select, checkbox or radio |

`--rule` measures 1.3 to 1.5 against the grounds (measured). It is
decoration: a card or button it outlines is identified by its fill or its
label. A control whose edge is the only thing that shows where to type or
tick uses `--control-border` (3.17 to 3.45, measured), meeting WCAG 1.4.11.

### Meaning colours

| Token | Light | Dark | Means |
|---|---|---|---|
| `--amber` | `#855620` | `#D9A05E` | Met, approved, verified; links; the italic word in a title; the focus ring |
| `--slate` | `#3B5E64` | `#93B7BC` | Partly met, needs review, TenderOS working |
| `--alarm` | `#A03B27` | `#E58068` | Not met, no evidence, failed; the destructive button's fill |

Each has a soft fill for the ground of its pill: `--amber-soft` (light
10%, dark 20%), `--slate-soft` (13%, 17%) and `--alarm-soft` (12%, 18%),
all translucent so they sit on any ground.

A neutral state (not reviewed, skipped, draft) has no hue: `--ink-2` text
on `--sunk`.

### Fills

Bars and segments that show a share (a tally, a phase bar) use the fill
colours, the same in both themes: `--amber-fill` `#C98A47`,
`--slate-fill` `#7FA5AA`, `--alarm-fill` `#CF5F45`.

In light, the amber and slate fills measure 2.11 to 2.87 against the
grounds (measured), under the 3:1 a meaningful shape needs. They are kept
as drawn under The Label Beside Rule: a fill never carries a fact alone.

### Paper

Paper is cream in both themes. It is the ground of a quoted tender page or
an evidence slip.

| Token | Value | For |
|---|---|---|
| `--paper` | `#FBF6EC` | The paper ground |
| `--paper-ink` | `#221B12` | Text on paper |
| `--paper-ink-2` | `#3A3024` | Secondary text on paper |
| `--paper-2` | `#6E604E` | Meta text on paper |
| `--paper-line` | ink at 14% | Rules on paper |
| `--paper-amber` | `#7A4E1C` | Amber text on paper |
| `--paper-slate` | `#3E6167` | Slate text on paper |
| `--paper-alarm` | `#9E3B2B` | Alarm text on paper |

**A theme colour is never used on paper.** In dark, `--amber`, `--slate`
and `--alarm` are light colours and measure 2.00 to 2.56 on paper
(measured). On paper, use the paper constants (6.26 to 6.64, measured).

### Named Rules

**The Label Beside Rule.** A colour, fill or bar never carries a fact
alone. Its label or number is always beside it in text: the tally says "34
met", the phase bar says "2 of 3 · Our response", a pill has its word.
Remove the colour and the screen must still read correctly. Each screen's
review checks it.

**The No Raw Enum Rule.** `fully_compliant`, `waiting_for_human` and their
kind are never shown as-is; the one shared map turns them into words
(Label map).

**The Paper Rule.** Paper shows source material only: the tender's words,
an evidence excerpt. TenderOS's own text never sits on paper.

### Status mapping

Which state a backend value is in, and its words, are decided in one place:
`apps/web/src/status/statusMap.ts`. Every value there is read from a CHECK
constraint or `Literal` in the backend; the grouping is this design's, the
vocabulary is not.

The map has six tones today. Until the status map is rebuilt for the new
screens, they take these colours:

| Tone in `statusMap.ts` | Colour now | Typical values |
|---|---|---|
| `ready` | amber | approved, done, grounded, fully compliant, verified |
| `running` | slate | queued, running, processing |
| `warning` | slate | partly compliant, no evidence, stale, retrying |
| `blocked` | slate | awaiting decision, waiting for review, needs review |
| `failed` | alarm | rejected, failed, not compliant, unsupported |
| `neutral` | no hue | cancelled, skipped, not reviewed, draft |

Five old hues become three, and nothing is lost while this holds: every
badge on a screen today shows an icon and a label beside its colour. Which
value takes which colour for good (for example "No evidence" moving from
slate to alarm) is decided per value when the status map is rebuilt, and
recorded here then. **Not yet built.**

Still in force from the map: a rejected gate is Failed and a gate with
changes requested is Blocked (decision 6); severity shows only on an open
finding, and a resolved one shows "Resolved".

### Label map (visible text)

- **Visible text never reuses a tone name.** The map turns each backend
  value into words: gate `pending` reads "Awaiting decision", run
  `completed` reads "Done".
- **"Ready" is reserved for the readiness verdict** (`ready: true` reads
  "Ready", `false` reads "Not ready"), so the word always means the one
  thing an approver signs off on.
- A value the map does not know (one the backend adds later) falls back
  to its own word in the neutral tone, so it is visible rather than
  hidden; adding it to the map is the fix.
- Where a test reads a cell's raw word, the badge keeps that word in the
  DOM and CSS capitalises it (`.badge-raw-word`).

## Themes

- **The system setting by default.** With nothing stored, the stylesheet
  alone follows `prefers-color-scheme`. No script is needed for the
  default, so nothing can flash.
- **A choice per browser.** A stored choice, `light` or `dark`, wins over
  the system. It lives in `localStorage` under `tenderos.theme`, per
  browser and not per user, because the theme has to be known before
  anyone is signed in. **The control that writes it is not yet built**;
  until then the app follows the system.
- **Applied before the page draws.** `apps/web/public/theme-boot.js` is a
  classic script loaded in the head of `index.html`, before the
  stylesheet and the app. It reads the key and, for exactly `light` or
  `dark`, sets `data-theme` on `<html>`; any other value, or storage that
  throws, leaves the system setting in charge. It is a file, not an inline
  script, because the Content Security Policy allows scripts from the
  app's own origin only.
- **How the stylesheet is written.** Light values on `:root`; dark values
  under `@media (prefers-color-scheme: dark)` for `:root:not([data-theme="light"])`,
  and again for `:root[data-theme="dark"]`. Plain CSS cannot share one
  block between a media query and a selector, so the dark values are
  written twice, and the test fails if the two blocks differ.
- `color-scheme` is set in each block, and `index.html` carries
  `<meta name="color-scheme" content="light dark">`, so the browser's own
  surfaces (the blank page before CSS, scrollbars, native controls) match.

## Typography

**Display font:** Newsreader (Georgia, "Times New Roman", serif).
**UI font:** Archivo, then Noto Sans Devanagari and Noto Sans Tamil, then
system-ui.

Newsreader is for page titles, section titles, card titles and an empty
state's heading. Archivo is for everything an operator reads in a row or
types: tables, forms, labels, buttons, numbers.

**The italic amber word.** A page title may set one word in Newsreader
italic in `--amber`: the word that says what the page is about. One per
title, never two. **Not yet built** (the italic face is not yet loaded).

### Display steps

| Token | Size | Weight | Leading | Tracking | For |
|---|---|---|---|---|---|
| `--display-xl` | 3.25rem (52px) | 300 | 1.04 | -0.028em | Home's title |
| `--display-lg` | 3rem (48px) | 300 | 1.05 | -0.025em | Every other page title |
| `--display-md` | 2.5rem (40px) | 300 | 1.05 | 0 | A large figure or a sub-page title |
| `--display-sm` | 1.75rem (28px) | 400 | 1.15 | -0.015em | Section titles |
| `--display-xs` | 1.4375rem (23px) | 400 | normal | -0.01em | Card titles |

Each step is a group of tokens: the size under the step's own name
(`--display-lg`), then `-weight`, `-leading` and `-tracking`. A title drawn at an off-step size snaps to the nearest step
when its screen is built.

### UI steps

- **Quote** (`--text-quote`, 1.0625rem / 17px): the tender's words on
  paper.
- **Lead** (`--text-lead`, 0.9375rem / 15px): the sentence under a page
  title.
- **Body** (`--text-body`, 0.875rem / 14px, 1.5): prose, notices, form
  help. Measure capped at 72ch.
- **Data** (`--text-data`, 0.8125rem / 13px, 1.4, tabular numerals): table
  cells, counts, money, dates.
- **Label** (`--text-label`, 0.75rem / 12px): field labels, column headers,
  pill text. Sentence case, **never uppercase**.

### Numerals (measured)

Archivo **has** a `tnum` feature, but its default figures are
**proportional** (digit advances 521 to 574 units, measured with fontTools
on Archivo Regular). So every table, count, money value and date sets
`font-variant-numeric: tabular-nums`, or columns will not align.
Newsreader's default figures are already tabular (all 1133 units,
measured). Both fonts include the rupee sign U+20B9 (measured).

### Indian scripts

Names, places and quoted tender text can be in Hindi or Tamil. The UI
stack names Noto Sans Devanagari and Noto Sans Tamil after Archivo, so a
line in those scripts falls back to a matched face instead of whatever the
system has. **Not yet built:** the stack names them; the files are not yet
loaded, so today the system's own face is used.

### Font loading

- Self-hosted woff2 in `apps/web/public/fonts/`, declared by `@font-face`
  rules in `tokens.css`, `font-display: swap`, Latin and Latin Extended
  subsets with U+20B9. Both families are SIL Open Font License; the OFL
  text ships next to the files. No runtime request to a font host, and no
  font package.
- **Loaded today:** Archivo 400 to 600, Newsreader 300.
- **Not yet built:** Newsreader 400 and its italic, and the two Noto
  families. Any added file re-runs the numerals check above: a subsetter
  can silently drop `tnum` or U+20B9.

### Named Rules

**The Tabular Rule.** Any column of numbers is tabular and right-aligned.

**The One Italic Rule.** One italic amber word per page title, and nowhere
else.

## Layout

- **Header:** 64px (`--header-height`), a hairline (`--rule-2`) below it.
  **Not yet built**; today's top bar is 48px (`--topbar-height`).
- **Page widths:** 1120px for a page (`--width-page`), 1360px for a review
  page with a rail beside the work (`--width-review`). **Not yet built.**
- **Gutters:** 16px at phone width, 24px from 600px up (`--gutter`,
  `--gutter-wide`), as today.
- **Breakpoint:** the new screens change layout at **760px**. A media query
  cannot read a custom property, so this is a documented constant, not a
  token.
- **Phone layout:** one column, no sideways page scroll at 380px. A rail
  moves under the work; a finish bar stops being sticky. Tables keep their
  `<table>` markup and scroll inside their own region.

**Today's screens (built).** A 48px top bar (the "TenderOS" wordmark in
Archivo 600, "Bids" and "Talent", the signed-in person, Log out) over a
content column (`apps/web/src/shell/AppShell.tsx`). Inside a bid, the
workflow nav is a horizontal tab strip in pipeline order
(`apps/web/src/shell/TenderLayout.tsx`, decision 7), with the latest run's
status badge where the screen already fetches the run. The shell sits
outside `<main>` and contains no `table`, `aside`, `section`, heading,
`button`, `input`, `<strong>`, `<ul>` or `<li>`, because the end-to-end
specs locate those page-wide; `AppShell.test.tsx` asserts it. Forms and
prose cap at 640px (`--width-form`), sign-in at 360px (`--width-auth`).

**Content width.** Tables run the width of their column; forms and prose
cap at 640px / 72ch.

**Density.** Today's screens keep their 32px controls, 36px table rows and
the 4px-based spacing scale. The new screens use 44px controls (Components).

**Responsive (390px).** Structural, not fluid: today's workflow nav scrolls
sideways on its own; tables sit in a scrollable region with a sticky first
column (`TableScroll`); the gate panel stacks; 16px side gutter; no
page-level sideways scroll.

## Elevation and shape

Depth comes from two shadows and the grounds:

- `--shadow`: cards. A soft drop in light; a deeper one in dark, where a
  card is also lighter than the page.
- `--paper-shadow`: paper figures and evidence slips, deeper than a card,
  so paper reads as lying on the desk.

Nothing else carries a shadow. No glow, no gradient, no blur.

**Radii:** 2px paper, 4px evidence slip, 6px nav item, 7px button and
segment, 9px field and decision option, 10px queue row, 14px card, 999px
pill and chip. Borders are 1px (1.5px on a decision option). No coloured
side stripe on a card or notice.

Today's screens are flat (tone and hairlines, no shadow) until each is
rebuilt; the old radii tokens (`--radius-sm` 2px, `--radius-md` 4px) stay
for them.

## Components

Each is one component, reused. "Built" means it exists in
`apps/web/src/components/`; "not yet built" means this section is its
specification.

### Buttons

- **Primary:** `--ink` fill, `--on-ink` text; hover fills `--amber`. One
  per region. **Not yet built** in this form.
- **Secondary:** transparent, `--rule` outline, `--ink` text; hover
  `--sunk` fill and `--ink-3` outline.
- **Destructive:** `--alarm` fill, `--on-ink` text; hover fills `--ink`.
- **Size:** 44px high (`--button-height`), 18px side padding, Archivo 600
  14px, 7px radius. Labels never wrap.
- **Disabled primary:** `--sunk` fill, `--ink-3` text.
- **Busy:** the label changes to its present participle where one exists
  ("Generating...") and the button carries `aria-busy`.

**Built today** (`components/ui/Button.tsx`): primary, secondary, quiet and
danger at 32px, recoloured through the transition names: primary is an
amber fill that darkens to ink on hover, quiet carries a
`--control-border` outline, danger is alarm text and border.

### Status badge and pill

- **Pill:** 24px high, 999px radius, Archivo 600 12px, 9px side padding;
  the meaning colour's text on its soft fill, an icon before the word.
  Neutral is `--ink-2` on `--sunk`. **Not yet built.**
- **Built today** (`components/ui/StatusBadge.tsx`): icon and label in the
  tone's colour on its tint, a `<span>`, never `<strong>`; neutral is a
  hollow-circle icon on `--rule-2`. Icons are authored SVG in
  `components/ui/icons.tsx`, `aria-hidden`.

### Card

`--surface`, a `--rule-2` hairline, 14px radius, `--shadow`. A card title is
`--display-xs`. **Not yet built.**

### Fields

`--bg` ground, a `--control-border` line, 9px radius, 10px by 12px
padding, Archivo 14px. Label above, help below, error below in `--alarm`
with its icon. **Built today** (`components/ui/Field.tsx`): the label
wraps the control, so accessible names equal the visible label; the hint
sits outside it.

### Chips and segmented controls

- **Chip:** a filter. 36px high, 999px radius, `--rule` outline, Archivo 600
  13px in `--ink-2`; hover outlines in `--ink-3`; the chosen chip takes
  an `--ink` outline and `aria-pressed`. **Not yet built.**
- **Segmented control:** two to four choices in one track. Each segment
  44px high, 7px radius; the chosen one takes `--surface`, `--ink` text
  and `--shadow`, the others are transparent with `--ink-2` text, and each
  carries `aria-pressed`. **Not yet built.**

### Decision option

A choice that records a decision (met, partly, not met; approve, send
back). 46px minimum, 9px radius, a 1.5px border in the option's meaning
colour, the option word in Archivo 600 14px with a one-line consequence
under it. The chosen option fills with its soft colour and carries
`aria-pressed`. **Not yet built.**

### Paper figure and evidence slip

- **Paper figure:** a quoted tender page. `--paper` ground,
  `--paper-shadow`, 2px radius; the tender's words in Newsreader at
  `--text-quote` in `--paper-ink`; page and clause as meta in `--paper-2`.
  **Not yet built.**
- **Evidence slip:** one piece of evidence behind an answer. `--paper`,
  `--paper-shadow`, 4px radius, 12px by 16px padding; its source and
  validity in `--paper-2`, a state in a paper constant. **Not yet built.**

### Queue row

A row in a work queue (requirements to confirm, items to check). 10px
radius, 12px by 14px padding, a transparent border; hover and current take
`--sunk`. The state pill leads the row. **Not yet built.**

### Rail

A column beside the work on a review page: the list of items, or the facts
about the current one. Sticky below the header, scrolling on its own; under
the work below 760px. **Not yet built.**

### Finish bar

The bar that ends a page of work: what is left, and the action that moves
on. Sticky at the foot of a review page; in the flow below 760px. **Not
yet built.**

### Gate panel

**Built** (`components/GateDecisionPanel.tsx`): a raised panel with the
gate's name and status, the live counts, the request-time snapshot
labelled "At request time" with its date ("Summary honesty": the snapshot
is never presented as current), the notes field, then Approve (primary),
Request changes (secondary) and Reject (danger). A decided gate shows
"Decided {date}". Its root stays a `<section>` that is the next sibling of
its `<h2>`, which the end-to-end specs locate.

### Tables

**Built:** a sunk header band in label type, data type in cells, `--rule`
row dividers, hover on `--rule-2`, numbers right-aligned and tabular
(`.cell-num`), an actions column that takes only its own width
(`.cell-actions`). `TableScroll` (`components/ui/TableScroll.tsx`) is a
named, focusable sideways-scroll region with a sticky first column, and an
optional sticky last column where it fits at 390px. Body cells align on
their first line's baseline.

### Notices

**Built** (`components/ui/Notice.tsx`): icon and message on a tint, in the
failed, warning or info tone. `role="alert"` only for an error that
appears after an action.

### Empty, loading and error states

**Built:** an empty state is a Newsreader heading (a styled `<p>`, so no
extra heading enters `<main>`) and one sentence saying what will fill it
and the action that does. A table always renders, `aria-busy` while
loading, with the empty state after it once the response is empty. An
error is a notice naming what failed, with a retry where one exists.

### Navigation

**Built:** a `<header>` top bar with `<nav aria-label="Primary">`, and the
workflow nav `<nav aria-label="Tender workflow">`; plain links directly in
`<nav>`, the current one marked with `aria-current="page"`, its colour and
an underline. A skip link to `#content` is the first Tab stop.
**Not yet built:** the canvas's nav items (6px radius, `--ink-2` text;
hover and current take `--ink` on `--sunk`).

### Traceability drawer

**Built** (`components/TraceabilityDrawer.tsx`): a modal side panel,
`role="dialog"`, labelled "Claim trace", over a scrim, `min(32rem, 100vw)`
wide. Focus moves in on open, stays inside, Escape closes, and focus
returns to the button that opened it; the page behind does not scroll.
Cited and "in scope but not cited" evidence are two lists, each excerpt in
a sunk well with its source and its verified and validity badges.

## Screen patterns

The new screens' patterns are written here as each screen is built. Today's
screens keep theirs until rebuilt:

- **Register tables** (requirements, compliance, findings, talent): status
  after the identifier, row actions in the last column, a count line above
  the table (`.count-line`) from data the response already carries.
- **Gates:** a pending gate's heading and panel sit at the top of the
  screen, so the decision an operator came for is the first thing they
  see; once decided they move below the table. Readiness keeps its gate
  below the report, so the request-time snapshot never sits above the
  report being read.
- **Evidence view:** the excerpt in a sunk well, its source as meta,
  verified and validity as badges; never a raw `source_kind:` prefix.
- **Findings lists** (commercial, red team): severity, the finding, then its
  resolution control in one row; a resolved row is quieter and shows its
  resolution note.
- **Impact list** (knowledge selections): a readable summary line above
  the list ("3 downstream facts affected: ..."), from counts the response
  carries.
- **Processing:** the task list as a vertical sequence of status badges,
  announced politely, with the "Live updates are currently unavailable"
  warning notice.

## Do's and Don'ts

### Do:
- **Do** read tokens by name in component CSS; raw values live in
  `tokens.css` only.
- **Do** put a label beside every colour, fill and bar.
- **Do** set `font-variant-numeric: tabular-nums` on every number column.
- **Do** keep real `<table>`, `<section>` and heading-then-sibling
  structure; the end-to-end specs depend on it.
- **Do** show money through the shared INR formatter only.
- **Do** use the canvas's own copy as the reference for tone: short, plain,
  specific.

### Don't:
- **Don't** use a theme colour on paper, or put TenderOS's own text on
  paper.
- **Don't** use Newsreader in tables, forms, labels, buttons or numbers.
- **Don't** uppercase labels or add eyebrow text above headings.
- **Don't** use gradients, glows, blur, emoji or sparkle icons.
- **Don't** use marketing words ("seamless", "powerful", "AI-powered").
- **Don't** render a raw enum value or `JSON.stringify` output to an
  operator, except where a test reads that exact text (recorded in code).
- **Don't** show GBP, USD or a bare number for money.

## Accessibility

- **Contrast targets:** 4.5:1 for all text at the sizes used here; 3:1 for
  a control's boundary, the focus ring, icons and any shape that carries
  meaning. `tokens.test.ts` computes every pair below from `tokens.css`, in
  both themes, with the WCAG 2 formula (a translucent colour first laid
  over the ground it sits on).
- **Text (measured):** all six inks and meaning colours pass on all three
  grounds in both themes. The tightest pair is `--ink-3` on `--sunk`:
  4.91 in light, 4.89 in dark.
- **Buttons (measured):** `--on-ink` on `--ink` 16.34 / 16.01, on
  `--amber` 5.87 / 8.18, on `--alarm` 6.24 / 6.82 (light / dark).
- **Pills (measured):** each meaning colour on its own soft fill, over each
  ground. The tightest is the alarm pill over `--sunk` in dark (4.57) and
  the amber pill over `--sunk` in light (4.59, the reason light
  `--amber-soft` is 10%, not 17%).
- **Paper (measured):** `--paper-ink` 15.80, `--paper-ink-2` 11.97,
  `--paper-2` 5.66; the paper constants 6.26 to 6.64.
- **Lines and shapes (measured):** the meaning colours and `--ink-3` pass
  3:1 on every ground; `--control-border` 3.17 to 3.45; `--alarm-fill`
  3.09 or more. The amber and slate fills in light do not, and are held by
  The Label Beside Rule.
- **Focus ring:** 2px solid `--amber`, 2px offset, on `:focus-visible`
  only (4.95 or more on every ground, measured). Checkbox and radio ticks
  use `--amber` too.
- **Targets:** 44px for the new buttons, segments and decision options.
  Today's 32px controls stay until each screen is rebuilt.
- **Keyboard order:** DOM order equals visual order; a skip link to the
  content; the workflow nav reachable by Tab; the drawer traps focus and
  returns it; no `tabIndex` above 0.
- **Reduced motion:** every transition sits behind
  `@media (prefers-reduced-motion: no-preference)`; under `reduce`, changes
  are instant. Durations: `--dur-fast` 120ms, `--dur-base` 180ms,
  `--dur-panel` 240ms; ease-out only; no page-load sequences.
- **Live regions:** processing updates are announced politely; errors keep
  `role="alert"`.
- **Labels:** every control's accessible name equals its visible label.
- **Phone width:** no sideways page scroll at 380px.

## Copy rules

- **Never claim more than the code does.** A label, empty state or success
  message describes only what the response confirms: "Graph is fresh" only
  when `status.fresh` is true; no "Saved" for a request that has not
  returned; no "AI-verified" anywhere, since verification is a person's
  act in this product.
- **Sentence case, plain verbs, the action keeps its name:** the button
  "Resolve" produces "Resolved", not "Done".
- **Errors name what failed and what to do.** Keep the status code where it
  is the useful part ("Upload failed (413): file is larger than the
  limit").
- **Money is INR, through one shared formatter** (decision 5),
  `apps/web/src/format/inr.ts`, on `Intl.NumberFormat('en-IN')`:
  - `compact` for tables and cards: `₹1.20 Cr`, `₹45.0 L`, and below one
    lakh the full figure;
  - `full` for detail and anywhere an exact amount matters: `₹1,20,00,000`
    (Indian digit grouping).
  - An amount in another currency is never labelled with the rupee sign.
    Money written inside backend prose stays as the backend wrote it
    (decision 8).
- **Dates:** `10 Oct 2026, 14:05` (en-IN), never a raw ISO string.
  `formatDate` (`format/date.ts`) shows a timestamp in the viewer's own
  zone, so an operator in India sees IST; `formatDay` shows a date-only
  value with no clock time and no zone shift.

## What the app will not do

- No WebGL, Three.js, GSAP or canvas effects.
- No Tailwind, no component library, no CSS-in-JS. Plain CSS files with
  custom properties.
- No new runtime dependency without asking (fonts are files, not packages;
  icons are authored inline SVG, not an icon package).
- No behaviour change smuggled into a visual change: a bug found while
  restyling a screen is recorded, not fixed in the same diff.
- No orchestrated page-load animation, no decorative motion.

## In transition

The screens are rebuilt one at a time. Until the last one is, these hold,
and they go when it lands:

- **Transition names.** The last block of `tokens.css` keeps the old colour
  names working for screens not yet rebuilt. Each points at a new token
  and holds no raw value: `--surface-raise` is `--surface`,
  `--surface-sunk` is `--sunk`, `--accent` is `--amber`, `--on-accent` is
  `--on-ink`, `--accent-hover` is `--ink`, `--shadow-overlay` is
  `--shadow`, and the five `--status-*` colours and their tints point at
  amber, slate or alarm (Status mapping). New code never reads them.
- **Old density.** Today's control height, paddings, top bar height and
  radii (`--control-height`, `--control-pad-*`, `--button-pad-x`,
  `--topbar-height`, `--radius-sm`, `--radius-md`) keep their values, so
  old screens keep their layout.
- **One raw colour outside `tokens.css`:** the traceability drawer's scrim,
  `rgba(0, 0, 0, 0.55)` in `components/TraceabilityDrawer.css`, listed by
  name in the test. It goes when the drawer is rebuilt.
- **Older rule names cited in code comments.** The Reserved Amber Rule
  (amber only for what you act on) and the Tone-Not-Shadow Rule (no
  shadows) describe today's screens and are replaced on each rebuilt
  screen by Colors and Elevation and shape above. The Three Signals Rule
  (hue, icon and label) is kept, as The Label Beside Rule plus the icon in
  a pill. The One Serif Rule (one Newsreader line per screen) is replaced
  by Typography. A comment citing "Restyle batches", a batch number or the
  previous system refers to History.

## Decisions

Decisions 1 to 9 were made for the previous system (History). Those still
in force are restated here with their numbers, because code cites them.

1. **Fonts (in force):** self-hosted woff2 under `apps/web/public/`, OFL;
   no runtime request to a font host, no font package.
2. *Dark only.* Replaced by decision 10.
3. *Amber is never a state.* Replaced by decision 10: amber now means met.
4. **Newsreader scope (in force on today's screens):** page titles and
   empty-state headings only, and the wordmark is Archivo. Rebuilt screens
   follow Typography, which adds section and card titles.
5. **INR (in force):** one shared formatter on `Intl.NumberFormat('en-IN')`
   with `compact` (`₹1.20 Cr`) and `full` (`₹1,20,00,000`) modes; no new
   dependency.
6. **Gates (in force):** `rejected` is Failed and `changes_requested` is
   Blocked, mirroring the run's own coarse mapping, so a gate never
   disagrees with its run.
7. **Workflow nav (in force on today's screens):** a horizontal tab strip
   under the top bar, scrolling at 390px.
8. **Money inside backend prose (in force):** only structured amounts are
   formatted; an amount the backend wrote into a sentence stays as written,
   and this file says so rather than hide it.
9. **Bid list status (in force on today's bid list):** the list shows no
   Status column, because the stored status it carries is not written by
   the workflow (KNOWN_LIMITATIONS.md).
10. **Paper trail replaces the previous system:** light and dark, following
    the system setting; amber, slate and alarm carry meaning, each with its
    label beside it.
11. **A theme choice per browser,** applied before the page draws by
    `public/theme-boot.js`, a file because the Content Security Policy
    forbids inline script. The control that writes it comes with the new
    header.
12. **The focus ring and ticks use `--amber`,** not the amber fill, which
    measures 2.30 to 2.87 on the light grounds.
13. **`--control-border` marks fields, selects, checkboxes and radios.**
    The canvas's hairline measures 1.3 to 1.5, so a field would be marked
    by a line almost nobody can see.
14. **Light `--amber-soft` is 10%,** not the canvas's 17%: at 17% an amber
    pill on a hovered row measures 4.35. The amber text colour is
    unchanged.
15. **The fills stay as drawn,** held by The Label Beside Rule, rather
    than darkened to pass alone.
16. **Paper has its own colour constants,** and a theme colour is never
    used on paper.
17. **`--surface` means a card and `--bg` the page,** as on the canvas;
    the old page-ground uses were renamed in place, so no name means two
    things.
18. **Five display steps** (52, 48, 40, 28 and 23px); an off-step title
    snaps to the nearest when its screen is built.
19. **Transition names keep old screens working** while screens are rebuilt
    one at a time, and are removed with the last one.

## History

The previous system was "The Custody Ledger": dark only, taken from the
landing page's warm near-black, its ink ramp, its amber and its two
typefaces, and applied to the existing screens in a restyle. It was
replaced by "Paper trail", drawn on a design canvas: light and dark,
following the system setting, with the screens themselves redesigned. The
earlier text, including the restyle's batches and decisions 1 to 9 as
first written, can be read in this file at commit `a9b4186`.
