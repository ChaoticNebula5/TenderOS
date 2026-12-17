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
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
    fontSize: "3.25rem"
    fontWeight: 300
    lineHeight: 1.04
    letterSpacing: "-0.028em"
  display-lg:
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
    fontSize: "3rem"
    fontWeight: 300
    lineHeight: 1.05
    letterSpacing: "-0.025em"
  display-md:
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
    fontSize: "2.5rem"
    fontWeight: 300
    lineHeight: 1.05
  display-sm:
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
    fontSize: "1.75rem"
    fontWeight: 400
    lineHeight: 1.15
    letterSpacing: "-0.015em"
  display-xs:
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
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

> **Status: the colour tokens, the themes, the header with its account
> menu, the first shared components and this record are built; the screens
> under the header are not yet redesigned.** `apps/web/src/styles/tokens.css`
> holds every value below, in light and dark, and the app follows the system
> setting unless a person chooses a theme. Every screen that exists today is
> recoloured through the transition names (see "In transition"), not
> redesigned: its layout, density and markup are as they were, apart from
> the page's width and margins outside a bid. It does use the new button
> colours, notices, empty states and status words. Each component and screen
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
| `--amber` | `#855620` | `#D9A05E` | Met, approved, verified; links; the italic word in a title or outcome line; the focus ring |
| `--slate` | `#3B5E64` | `#93B7BC` | Partly met, needs review, TenderOS working |
| `--alarm` | `#A03B27` | `#E58068` | Not met, no evidence, failed; the italic word in an outcome line that reports something still open; the destructive button's fill |

Each has a soft fill for the ground of its pill: `--amber-soft` (light
10%, dark 20%), `--slate-soft` (13%, 17%) and `--alarm-soft` (12%, 18%),
all translucent so they sit on any ground.

A neutral state (not reviewed, skipped, draft) has no hue: `--ink` text on
`--sunk`.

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

The map has six tones, and each takes one colour: `ready` is amber;
`running`, `warning` and `blocked` are slate; `failed` is alarm; `neutral`
has no hue. Today's screens also show the tone as an icon
(`StatusBadge`), so there the three slate tones look different.

**Built.** This is every word the map can show and its colour.
`statusMap.test.ts` reads the table and fails if it and the map differ.

| What | Amber | Slate | Alarm | No hue |
|---|---|---|---|---|
| Review gate | Approved | Changes requested, Awaiting decision | Rejected | |
| Run | Done | Queued, Running, Waiting for review, Changes requested | Failed | Cancelled |
| Task | Done | Queued, Running, Blocked, Retrying | Failed | Skipped |
| Document | Parsed | Uploaded, Queued, Parsing | Failed | |
| Finding | Resolved | | Critical, Major | Minor |
| Claim | Grounded | Needs review | Unsupported | Not required |
| Compliance | Met | Partly met | Not met, No evidence | Clarification needed, Not reviewed |
| Import item | Approved | Queued, Extracted, Needs review | Rejected, Failed | |
| Import batch | Done | Queued, Processing, Needs review, Done with failures | Failed | |
| Proposal section | Approved | In review | | Draft |
| Evidence validity | Valid | | Invalid, Expired | Unknown |
| Library item | Active | Unverified | Expired | Archived |
| Availability | Available | Partly available, Unavailable | | Unknown |
| Employee profile | Verified | Needs review | Rejected | Stale, Archived |
| Readiness | Ready | | Not ready | |
| Mandatory requirement | Verified | Not verified yet | Verification failed | |
| Optional requirement | Verified | | | Not verified yet, Verification failed |
| Evidence, mandatory requirement | Verified | Not verified | | |
| Evidence, optional requirement | Verified | | | Not verified |
| Compliance decision | Approved | Reopened, Text changed | | Not approved |
| Chosen person or item | Selected | | Removed from roster | Not selected |
| Graph | Fresh | Stale | | |

A rejected gate is Failed and a gate with changes requested is Blocked
(decision 6). Severity shows only on an open finding, and a resolved one
shows "Resolved". Two words can share a colour (Critical and Major): the
word tells them apart.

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
  anyone is signed in. The control is in the account menu: System, Light
  and Dark. System removes the stored choice. Other open tabs of the
  browser follow at once.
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

**Display font:** Newsreader, then Noto Sans Devanagari and Noto Sans
Tamil, then Georgia, "Times New Roman", serif.
**UI font:** Archivo, then Noto Sans Devanagari and Noto Sans Tamil, then
system-ui.

Newsreader is for page titles, section titles, card titles and an empty
state's heading. Archivo is for everything an operator reads in a row or
types: tables, forms, labels, buttons, numbers.

**The italic.** Newsreader italic has three uses, and no others:

- **The italic word.** One word or short phrase in a page title ("Two
  things *need you* today.") or in a decision's outcome line
  ("Requirements *confirmed.*", "Approved. *Carrying on.*", "Sent back to
  *TenderOS.*"): what the page is about, or how the decision came out. One
  per line, never two, at the line's weight (300). In `--amber`; in
  `--alarm` when the line reports something still open (Sign-off's "Two
  things are *still open.*"); in `--paper-amber` when the line is on paper
  (Signed's "Approved for *submission.*").
- **A quoted document excerpt** (Review's evidence quote, 15px), in
  `--paper-ink-2` on its paper slip, at 400.
- **The signer's name on the sign-off record** (Signed, 26px), in
  `--paper-ink`, at 400.

The italic face is loaded (weights 300 and 400); each use arrives with its
rebuilt screen. The italic never sets figures that must line up (table
columns, totals, counts): its 7 is wider than its other figures
(Numerals). Figures inside quoted or running text, such as an evidence
excerpt, are fine.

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

- **Large quote** (`--text-quote-lg`, 1.1875rem / 19px): the tender's words
  on paper, in the work.
- **Quote** (`--text-quote`, 1.0625rem / 17px): the same in a rail, and an
  evidence slip's title.
- **Lead** (`--text-lead`, 0.9375rem / 15px): the sentence under a page
  title.
- **Body** (`--text-body`, 0.875rem / 14px, 1.5): prose, notices, form
  help. Measure capped at 72ch.
- **Data** (`--text-data`, 0.8125rem / 13px, 1.4, tabular numerals): table
  cells, counts, money, dates.
- **Label** (`--text-label`, 0.75rem / 12px): field labels, column headers,
  pill text. Sentence case, **never uppercase**.

### Numerals (measured)

Measured with fontTools on the files in `public/fonts/`, at each weight
the `@font-face` rules allow.

- **Archivo** has a `tnum` feature, but its default figures are
  **proportional** (digit advances 521 to 574 units at weight 400, 595 to
  597 at 700; one width with `tnum`, 568 to 598). So every table, count,
  money value and date sets `font-variant-numeric: tabular-nums`, or
  columns will not align.
- **Newsreader upright** figures are already tabular at every weight and
  optical size: one width per instance. At weights 300 to 400, 1133 units
  at text size (opsz 16) and 1200 at display size (opsz 72); at 500, 1175
  and 1240; at the smallest optical size (opsz 6), 1300, and 1350 at 500.
- **Newsreader italic** figures are not: at text size (opsz 16) and
  display size (opsz 72) its 7 is 1300 units against 1133 or 1200 for the
  others, with or without `tnum` (at opsz 6 all ten are 1300). Hence the
  rule on the italic above.
- **The rupee sign U+20B9** comes from the face the text is set in, from
  that face's latin-ext file: in Archivo text from
  `archivo-latin-ext.woff2`, in Newsreader text from
  `newsreader-latin-ext.woff2` or, in the italic,
  `newsreader-italic-latin-ext.woff2`. Each has the glyph. The Noto files
  have it too, but in both stacks the Latin face comes first, so ₹ never
  fetches a Noto file.

### Indian scripts

Names, places and quoted tender text can be in Hindi or Tamil. Both
stacks name Noto Sans Devanagari and Noto Sans Tamil after their Latin
face (Archivo in the UI, Newsreader in titles), so a word in those scripts
gets a matched face instead of whatever the system has. There is no serif
Devanagari or Tamil, so a Hindi word in a title is set in the sans.

Both families are loaded, weights 300 to 600 (each file's axis runs 100
to 900, so a weight-300 title gets Noto at 300), each with Google's
unicode-range for its script, so a page fetches one only when it shows
that script (Devanagari 120,056 bytes, Tamil 50,468). The Noto files hold
no Latin letters or digits and their ranges do not reach them, so Latin
text and figures beside a Hindi or Tamil word stay in Archivo or
Newsreader.

**Never slanted.** Neither script has an italic tradition and neither Noto
family has an italic, so in italic text a browser would skew the upright
letters. One line on `<html>` (`font-synthesis-style: none`, `index.css`)
stops it: in an italic excerpt the Hindi or Tamil words stand upright, and
the Latin letters and figures beside them keep Newsreader's real italic.

The same line keeps **Archivo** upright, which has no italic either. So
emphasis in interface text is weight, never a slant: an `<em>` in Archivo
looks like the words around it unless it is given a weight.

### Font loading

- Self-hosted woff2 in `apps/web/public/fonts/`, declared by `@font-face`
  rules in `tokens.css`, `font-display: swap`. Each file is a Google Fonts
  file, unmodified and renamed only. All four families are SIL Open Font
  License; each OFL text ships next to the files. No runtime request to a
  font host, and no font package.
- **Loaded:** Archivo 400 to 700; Newsreader upright 300 to 500 and italic
  300 to 400; Noto Sans Devanagari and Noto Sans Tamil 300 to 600. Every
  file is variable: Newsreader keeps its optical-size axis, so a display
  size gets the display cut. Archivo and Newsreader come as a Latin and a
  Latin Extended file each, the Noto families as one file for their
  script.
- **What a page fetches:** Login, a first visit, fetches only
  `archivo-latin.woff2` (34,928 bytes), which `index.html` preloads. A
  page with a Newsreader title adds `newsreader-latin.woff2` (132,000); the
  italic adds `newsreader-italic-latin.woff2` (146,872) when a page has
  italic text; a Hindi or Tamil word adds its Noto file.
  `e2e/fonts.spec.ts` checks Login's list and the Noto files.
- `styles/fonts.test.ts` checks that every rule's file exists, every file
  is used by one rule, every family has its OFL text, and no Noto range
  reaches Basic Latin. Any added or replaced file re-runs the numerals
  check above: a subsetter can silently drop `tnum` or U+20B9.

### Named Rules

**The Tabular Rule.** Any column of numbers is tabular and right-aligned.

**The One Italic Rule.** One italic word or short phrase per page title or
decision outcome line, in `--amber` (`--alarm` when the line reports
something still open, `--paper-amber` on paper); besides that, only a
quoted document excerpt and the signer's name on the sign-off record, both
in the paper inks. Nowhere else. A line may have none: "This bid is
stopped." is all upright. The italic never sets figures that must line up
(table columns, totals, counts); figures inside quoted or running text are
fine.

## Layout

- **Header** (built, `apps/web/src/shell/AppShell.tsx`): at least 64px
  (`--header-height`), a hairline (`--rule-2`) below it. The wordmark, the
  nav, and the account button at the far end. At 760px and below the nav
  takes a full row of its own under the other two and scrolls sideways if
  its links do not fit.
- **Wordmark** (built, `components/Wordmark.tsx`): "TenderOS" in Newsreader
  at `--display-xs`, "OS" in `--amber`. It links to Home.
- **Page widths:** 1120px for a page (`--width-page`, the `.frame` class),
  built for the five pages outside a bid. 1360px for a review page
  (`--width-review`), which the review layout brings itself.
- **Space around a page** (built): `--page-top` 36px above the title, 56px
  on Home (`--page-top-home`), and `--page-bottom` 96px below.
- **Gutters:** `--page-gutter`, 3% of the window and never less than 16px,
  for the header and every signed-in page. Login keeps 16px, and 24px from
  600px up (`--gutter`, `--gutter-wide`), until it is rebuilt.
- **Breakpoints:** the new screens change layout at **760px**, and a review
  page also at **1240px**, from where its rail stands beside the work. A
  media query cannot read a custom property, so these are documented
  constants, not tokens.
- **Phone layout:** one column, no sideways page scroll at 380px. A rail
  is under the work; a finish bar stops being sticky. Tables keep their
  `<table>` markup and scroll inside their own region.

**Today's screens (built).** Under the new header, the pages themselves are
still the old ones. Inside a bid, the content column keeps its 1440px
(`--width-table`), and the workflow nav is a horizontal tab strip in
pipeline order (`apps/web/src/shell/TenderLayout.tsx`, decision 7), with the
latest run's status badge where the screen already fetches the run. The
shell sits outside `<main>` and, with the account menu closed, contains no
`table`, `aside`, `section`, heading, `input`, `select`, `<strong>`, `<ul>`
or `<li>` and one `button`, because the end-to-end specs locate those
page-wide; `AppShell.test.tsx` asserts it. Forms and prose cap at 640px
(`--width-form`), sign-in at 360px (`--width-auth`).

**Content width.** Tables run the width of their column; forms and prose
cap at 640px / 72ch.

**Density.** Today's screens keep their 32px controls, 36px table rows and
the 4px-based spacing scale. The new screens use 44px controls (Components).

**Responsive (390px).** Structural, not fluid: today's workflow nav scrolls
sideways on its own; tables sit in a scrollable region with a sticky first
column (`TableScroll`); the gate panel stacks; no page-level sideways
scroll.

## Elevation and shape

Depth comes from two shadows and the grounds:

- `--shadow`: cards. A soft drop in light; a deeper one in dark, where a
  card is also lighter than the page.
- `--paper-shadow`: paper figures and evidence slips, deeper than a card,
  so paper reads as lying on the desk.

Nothing else carries a shadow. No glow, no gradient, no blur.

**Radii:** 4px paper and evidence slip, 6px nav item, 7px button and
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

**The gallery** (`apps/web/kit/`) has a page for each shared component, with
every state and made-up data. `npm run dev`, then `/kit/`. It is not part of
the app, and nothing in `src/` imports it. The browser checks run on each of
its pages as on a screen, so a new component gets a page there. What only
today's screens use has none.

### Buttons

**Built** (`components/ui/Button.tsx`).

- **Primary:** `--ink` fill, `--on-ink` text; hover fills `--amber`. One
  per region.
- **Secondary:** transparent, `--rule` outline, `--ink` text; hover
  `--sunk` fill and `--ink-3` outline.
- **Destructive:** `--alarm` fill, `--on-ink` text; hover fills `--ink`. The
  last press of a confirm, never the first.
- **Text:** no fill or outline, `--ink` text with a `--rule` underline that
  takes the text's colour on hover. In `--alarm` for one that leads to
  something taken away.
- **Size:** 44px high (`--button-height`), text buttons too; 18px side
  padding (`--button-side`), 4px on a text button; Archivo 600 14px; 7px
  radius. Labels never wrap. An icon in a button is 16px.
- **Disabled:** `--ink-3` text, and `--sunk` in place of a fill.
- **Busy:** the label changes to its present participle where one exists
  ("Generating...") and the button carries `aria-busy`. It keeps focus and
  its place in the Tab order, and a press does nothing: it is
  `aria-disabled`, never `disabled`, because a browser takes focus away from
  a disabled button.
- **A link that looks like one** is a link with `buttonClassName`.
- **On a screen not yet rebuilt** a button keeps its old 32px size (In
  transition), and may be quiet (a `--control-border` outline) or danger
  (alarm text and outline). New work uses neither.

### Status badge and pill

#### Pill

**Built** (`components/ui/Pill.tsx`): 24px high, 999px radius, Archivo 600
12px, 9px side padding; the meaning colour's text on its soft fill, and no
icon. Neutral is `--ink` on `--sunk`. "Needs you" is `--on-ink` on `--ink`,
so the one thing to act on stands out. A pill for TenderOS at work has a 6px
dot before the word. For new work.

#### Status badge

**Built, for today's screens** (`components/ui/StatusBadge.tsx`): icon and
label in the tone's colour on its tint, a `<span>`, never `<strong>`; neutral
is a hollow-circle icon on `--rule-2`. Each rebuilt screen replaces it with
the pill. Icons are authored SVG in `components/ui/icons.tsx`,
`aria-hidden`.

### Card

**Built** (`components/ui/Card.tsx`): `--surface`, a `--rule-2` hairline,
14px radius, 24px padding, `--shadow`. A card title is `--display-xs`
(`.card__title`). The screen picks the element, a section, an article or a
list item, and writes the heading.

### Fields

**Built** (`components/ui/FormFields.tsx`): a text box, a list and a text
area. `--bg` ground, a `--control-border` line, 9px radius, 10px by 12px
padding, Archivo 14px, 44px high or more. The label is above in Archivo 600
13px, `--ink-3`, and is the whole accessible name. Help and then error are
below and are the control's description. An error is in `--alarm` with its
icon, turns the line alarm and sets `aria-invalid`. When Tab arrives at a
text area, all of it comes into view.

A list's label is kept out of sight (`hideLabel`) only where its place on the
page says what it is, as the role in a person's row does. It is still the
list's whole name, and says whose: "Role of Meera Iyer".

`components/ui/Field.tsx` is today's screens' version, where the label wraps
the control. It goes with the last of them.

### Chips and segmented controls

- **Chip** (built, `components/ui/Chips.tsx`): a filter, one of several
  chosen. 36px high, 999px radius, `--rule` outline, Archivo 600 13px in
  `--ink-2`; hover outlines in `--ink-3`; the chosen chip is filled, `--on-ink`
  on `--ink`, and each carries `aria-pressed`. The group has a name.
- **Segmented control** (built, `components/ui/SegmentedControl.tsx`): two to
  four choices in one track. Each segment 44px high, 7px radius; the chosen
  one takes `--surface`, `--ink` text and `--shadow`, the others are
  transparent with `--ink-2` text, and each carries `aria-pressed`. The
  group is a `fieldset` with its label as the `legend`; a hint under it is
  tied to the group with `aria-describedby`.

### Decision option

**Built** (`components/ui/DecisionOption.tsx`): one answer a person can give
(met, partly met, not met; approve, send back). 46px minimum, 9px radius, a
1.5px `--rule` border, the answer in Archivo 600 14px in `--ink-2`, and
under it, where it helps, a line of 12px: what it leads to, or "Suggested".
The chosen one takes its meaning colour on its border and words and the
soft colour as its ground; one that is neither good nor bad takes `--ink` on
`--sunk`. Only the chosen one is coloured. Each carries `aria-pressed`, and
they stand in a `fieldset` whose `legend` asks the question. Choosing
records nothing: the button after the options does.

**Locked,** while an answer is saved or when it cannot be given: `--sunk`,
`--ink-3` words and no border, so it does not look like one to press. The
chosen one keeps its meaning colour. A chosen one with no meaning colour
keeps its `--ink` border and has no fill, because its fill is the one the
locked ones have.

### Decision panel

**Built** (`components/ui/DecisionPanel.tsx`): one decision on one item, in
the rail. The question, the options, the note an answer needs, and one
button as wide as the panel. More than three short answers go two to a row.

- **What TenderOS suggests** starts chosen and says "Suggested". It is not
  recorded until the person presses the button.
- **The button is never disabled for something missing.** A press with no
  answer says "Pick an answer first." and goes to the options; one with no
  note shows the field's error and goes to the field.
- **The note** (`components/ui/NoteField.tsx`) may have 2,000 characters. A
  longer one is kept whole, with an error that gives its length. Past 1,800
  characters the help line counts.
- **An answer that cannot be taken back** asks with a Confirm, under the
  button. Others do not ask: they can be changed until the review is
  finished.
- **For a person who may not decide,** there are no options and no button.
  A padlock and "You can follow this review but not decide it." say so, with
  who can, and what was decided if something was.

### Paper

**Built** (`components/ui/Paper.css`): the ground under a quoted page and a
piece of evidence. `--paper`, `--paper-shadow` and the paper inks, cream in
both themes. The focus ring on it is `--paper-amber`. A sentence of
TenderOS's own that stands in for the source's words ("No text was
recorded.") is small, upright and in `--paper-2`, so it is not taken for a
quote.

Text a role may not read is replaced by who can ("Only pricing roles can
read this text."), and there is then no button, because the file is refused
to the same people. The words are in `src/documents/sourceWords.ts`.

### Paper figure

**Built** (`components/ui/PaperFigure.tsx`): the tender's own words. 4px
radius; a line with the file and the place in it ("RFP.pdf", "p. 67 of
240"), the place in `--paper-amber`, over a `--paper-line` hairline; the
words in Newsreader at `--text-quote-lg`, with the document's line breaks; a
citation under them. In a rail it is tighter, at `--text-quote`. It is a
`figure` named by its file and place, with a `blockquote`.

### Citation

**Built** (`components/ui/Citation.tsx`): the foot of a paper figure. A text
button that opens the document at the quoted page, "Open p. 67 in the
document", or "Download the document" for a file that is not a PDF. Beside
it, when it is so: "This file has been replaced by a newer version." or
"This text is no longer in the file."

- **A button, not a link.** The file needs the session's token, so it has no
  address.
- **The tab opens inside the press** and says "Opening RFP.pdf..." until the
  file comes (`src/documents/useOpenDocument.ts`). A tab opened after the
  wait may be blocked. It closes when the file is refused or does not come.
  A browser that says it does not show PDFs gets no tab, and saves the file.
- **While it opens** the button is busy and keeps focus. A refusal is an
  alert under it, and the button works again.

### Evidence slip

**Built** (`components/ui/EvidenceSlip.tsx`): one piece of evidence behind an
answer. 4px radius, the outline of a small page, the title in Newsreader at
`--text-quote`, the excerpt in Newsreader italic at 15px in quotation marks,
then the file, the place and, for a past project, its client and years in
`--paper-2`. The state ("Valid", "Expired") is at the far end in a paper
colour. All of the slip opens the document, but its title is the button: a
screen reader hears "Open" and the title, and reads the rest as text.

### Queue

**Built** (`components/ui/Queue.tsx`): the items of a review, under a heading
that counts them ("4 need your judgement") and names the list.

- **One Tab stop:** the open item's row, or the first. Up, Down, Home and End
  move between rows and open nothing; Enter or Space opens one. Tab then
  goes on to the work. The list's description says so to a screen reader,
  and the rows are plain buttons, so its own keys reach them all.
- **Focus after a decision** goes to the next item to do, once the server
  has accepted: to its row, or at 760px and below, where the queue is above
  the work, to the item's own heading. With nothing left it goes to the
  queue's heading. A refused decision moves nothing.
- **When the row with focus goes,** because somebody else handled it, focus
  goes to the row that takes its place, then the first, then the heading.

### Queue row

**Built** (`components/ui/Queue.tsx`): 10px radius, 12px by 14px padding, a
transparent border. First the code and place ("R-012 · p. 67") with
"Mandatory" at the far end, then the text, two lines at most, then the
state's pill. Hover takes `--sunk`; the open item takes `--surface`, a
`--rule` border and `--shadow`, and carries `aria-current`. One that is done
has a check after its pill, and its words for a screen reader. One set aside
is struck through and its pill says "Set aside"; it is not faded, or its
small print would be too pale to read. A queue that is the page's main
column is **wide:** code, text and state side by side, with all of the text.

### Review layout

**Built** (`components/ui/ReviewLayout.tsx`): the queue, the work and the
rail, 1360px at most.

| Window | Columns |
|---|---|
| 1240px and up | queue 290px, the work, rail 330px |
| 761px to 1239px | queue 290px, and the work with the rail under it |
| 760px and below | one: queue, work, rail |

The rail is a card that holds the decision, or the facts about the open
item. Beside the work it stays 16px from the top of the window, or from an
outcome line there, and scrolls on its own, above the finish bar; under the
work it does neither. Tab goes queue, work, rail, then the finish bar, at
every width.

### Finish bar

**Built** (`components/ui/FinishBar.tsx`): what is left, and the actions that
move on. `--surface` with a `--rule` line above it and no shadow. It stays
at the foot of the window, and is in the flow at 760px wide and below and at
500px high and below, where it would take too much of the window.

**It never hides what has focus.** It measures itself and sets
`--finish-bar-height` on `<html>`, and the page leaves that much room when
it scrolls to a control. A browser does not always scroll far enough, so
when the keyboard has moved focus the bar asks for the rest of the control,
at once and with no smooth scroll. A press of the mouse never moves the
page. The outcome line does the same at the head of the window
(`components/ui/useStickyEdge.ts`).

**A review's bar** (built, `components/ui/ReviewBar.tsx`) holds "Stop the
bid", "Send back" and "Finish review", in that order. None of them can be
undone, so each opens a question in the bar, in the place of the buttons.

- **Flat.** The question has no box of its own: the bar already sets it
  apart. It is a `group`, named by the question.
- **Focus** goes to the safe button ("Not yet", "Keep working"); for a
  send-back, to the first step or the note. Escape or the safe button closes
  it, and focus goes back to the button that opened it, which the question
  had replaced. While it saves, Escape does nothing.
- **A send-back needs a note,** "What to look at again". Sign-off also
  asks which step the bid goes back to, and proposes the last.
- **A refusal** is an alert in the question, which stays open. When nobody
  can say whether the decision was saved, "Check again" stands with the
  buttons.
- **What it offers comes from the review,** not from the person's role.
  With no send-backs left, the bar says so in place of the button.
- **It names who can finish:** "You, Vikram Menon or Meera Iyer can finish
  this review.", or "Waiting on" and the names for somebody who cannot, who
  has no buttons. Three people at most, then "and 4 others".

### Outcome

**Built** (`components/ui/Outcome.tsx`): what takes the place of a review and
its bar once it is decided. 760px at most: a heading at `--display-lg`, what
happens now at `--text-lead`, and where to go next. The italic word is
`--amber` for a send-back too, because the action worked.

- **Who decided it** is a line of text under the heading, when it was
  somebody else.
- **The note that sent it back** is on `--sunk`, with every line of it.
- **A person whose own decision came too late** is told by a `warning`
  notice, with the note they had written: "Your note was not sent".
- **Focus** goes to the heading when the review was decided while the person
  was on it.

### Outcome line

**Built** (`components/ui/OutcomeLine.tsx`, `shell/DecisionLine.tsx`): how a
decision ended, for a person who left the page while it was being saved.
Under the header, `--surface` with a `--rule` line below: an amber check or
an alarm triangle, "Compliance review approved on Kaveri Metro signalling.",
"Open the review" and "Dismiss".

- **No timer.** It goes when it is dismissed, when the review is opened, or
  at sign-out. It stays when the person changes organisation.
- **It never takes focus.** The shell's status region says it once.
- **It stays at the top of the window** when the page scrolls, and never
  hides what has focus, as the finish bar. It is in the flow at 500px high
  and below.
- **One line for each decision,** and none for a review that is on the page:
  its own panel says it.

### Gate panel

**Built** (`components/GateDecisionPanel.tsx`): a raised panel with the
gate's name and status, the live counts, the request-time snapshot
labelled "At request time" with its date ("Summary honesty": the snapshot
is never presented as current), the notes field, then Approve (primary),
Request changes (secondary) and Reject (danger). A decided gate shows
"Decided {date}". Its root stays a `<section>` that is the next sibling of
its `<h2>`, which the end-to-end specs locate.

**When a decision does not go through,** the panel reads the review again
and says what it finds: who decided first, who may decide, or that it is not
known yet, with "Check again". The message stays on the page, and so does a
note that was not sent. The words are in `src/gates/decisionWords.ts`, and
the outcome line uses the same ones. A rebuilt review sends its decision the
same way (`src/gates/useGateDecision.ts`).

### Tables

**Built:** a sunk header band in label type, data type in cells, `--rule`
row dividers, hover on `--rule-2`, numbers right-aligned and tabular
(`.cell-num`), an actions column that takes only its own width
(`.cell-actions`). `TableScroll` (`components/ui/TableScroll.tsx`) is a
named, focusable sideways-scroll region with a sticky first column, and an
optional sticky last column where it fits at 390px. Body cells align on
their first line's baseline.

### Notices

**Built** (`components/ui/Notice.tsx`): an icon and a message in `--ink` on a
soft fill, 9px radius. The icon has the meaning colour.

| Variant | Colour | Icon | For |
|---|---|---|---|
| `failed` | alarm | triangle | it went wrong, or it blocks the bid |
| `warning` | slate | i | worth knowing, and nothing is lost |
| `done` | amber | check | the action worked |
| `info` | no hue | i | a plain fact |

Whether a screen reader is told is the screen's to say, and silent is the
default: `alert` for an error that appears after an action, `status` for
anything else that appears while the page is open. A notice that was there
when the page loaded is neither.

### Confirm

**Built** (`components/ui/Confirm.tsx`): "are you sure", asked in the page,
next to what it is about. A question in bold and its consequence, on
`--alarm-soft` with a destructive button when something is taken away or
ended, on `--sunk` with a primary one when not. 10px radius.

- **Not a dialog.** The page stays in reach, so it is a `group` named by the
  question and described by the consequence, and Tab may leave it.
- **Focus** goes to the safe button when it opens, and back to the button
  that opened it when it closes. Escape closes it, except while the action
  is running.
- **A refusal** shows inside it as an alert, and both buttons work again.
- **In a review's finish bar** the question is flat (Finish bar).

### Tally and phase bar

**Built** (`components/ui/Tally.tsx`, `components/ui/PhaseBar.tsx`).

- **Tally:** how a list divides up. An 8px bar, 4px radius, one segment in a
  fill colour for each part with 2px between them, and under it the same
  counts as text, each number in its meaning colour. A part with none keeps
  its "0" and has no segment.
- **Phase bar:** how far a bid has come. A 30px by 4px segment for each phase:
  done is `--ink`, now is `--amber-fill`, failed is `--alarm-fill`, later is
  `--rule`. Under it, where it is in words: "2 of 3 · Our response".

Both bars are hidden from a screen reader, because the text under them says
all of it. Widths are SVG attributes: the Content Security Policy forbids
inline styles.

### Progress line

**Built** (`components/ui/ProgressLine.tsx`): how much of a list is done.
"1 of 4 reviewed" over a 4px line, 260px wide at most, `--amber-fill` on
`--rule`. The line is hidden from a screen reader, and there is none when
there is nothing to do.

### Empty, loading and error states

**Built:** an empty state (`components/ui/EmptyState.tsx`) is a dashed
`--rule` box where the list will be: a Newsreader title (a styled `<p>`, so
no extra heading enters `<main>`), one sentence saying what will fill it, and
the action that does. A table always renders, `aria-busy` while loading, with
the empty state after it once the response is empty. Outside a table, loading
is grey lines in the shape of the text (`components/ui/SkeletonLines.tsx`),
hidden from a screen reader, inside a part that carries `aria-busy`. They do
not move. An error is a notice naming what failed, with a retry where one
exists.

### Navigation

**Built:** the header's `<nav aria-label="Main">`, with Home and Talent: 6px
radius, Archivo 500 14px in `--ink-2`; hover and current take `--ink` on
`--sunk`. A page joins it when it is rebuilt. The workflow nav inside a bid,
`<nav aria-label="Tender workflow">`, is still the old strip, with its
current link underlined. In both, plain links sit directly in `<nav>` and
the current one carries `aria-current="page"`. A skip link to `#content` is
the first Tab stop.

### Account menu

**Built** (`shell/AccountMenu.tsx`): a 40px circle with the person's
initials in `--on-ink` on `--ink`, and the panel it opens, 320px wide on
`--surface` with `--shadow` and a 14px radius. The panel holds the person's
name, their role and organisation, the link "Organisation and your account",
the list of organisations when they have two or more, the theme, and Sign
out.

- **A disclosure, not an ARIA menu.** The button carries `aria-expanded`,
  and `aria-controls` while the panel is on the page. The panel comes right
  after it, so Tab walks in and on. Escape closes it and returns focus to
  the button. Tabbing out or pressing anywhere else closes it too, and so
  does a change of page under it, by Back or Forward for one.
- **Initials:** two for a name in Latin, Greek or Cyrillic letters; one
  written letter, vowel sign and joined consonants included, for any other
  script, because two can read as a word.
- **Choosing an organisation** opens its Home at once, says so to a screen
  reader, and leaves the panel open with focus on the list. The note under
  the list says this before anyone chooses. The Organisation page has the
  same list. There, choosing one stays on the page and shows it, and the note
  says that.

### Traceability drawer

**Built** (`components/TraceabilityDrawer.tsx`): a modal side panel,
`role="dialog"`, labelled "Claim trace", over a scrim, `min(32rem, 100vw)`
wide. Focus moves in on open, stays inside, Escape closes, and focus
returns to the button that opened it; the page behind does not scroll.
Cited and "in scope but not cited" evidence are two lists, each excerpt in
a sunk well with its source and its verified and validity badges.

## Screen patterns

The new screens' patterns are written here as each screen is built.

**On every new screen:**

- **The browser tab** names the page first: "Konark Infra Systems,
  TenderOS", through `usePageTitle()` (`shell/usePageTitle.ts`). A page about
  one thing uses that thing's name.
- **What a role may not do is not drawn,** disabled or otherwise. A sentence
  stands in its place only where a person would be stuck without it: who to
  ask, or why they cannot leave.
- **A change is shown once the server has it.** The button is busy and the
  list stays as it was until the answer comes. Then the page reads the list
  again, says how it ended next to what was changed, and moves focus if the
  control that had it is gone. When no answer comes, the list read again says
  whether the change was made.

**Organisation** (built, `routes/Organisation.tsx`): the name, how many
people and who may change them; a row for each person; adding someone, for an
admin; what each role can do, from the server's own table; and the person's
own name, theme, organisation and Sign out.

- **A role is saved by its button.** Picking one shows "Not saved yet" and
  "Save role" beside it (decision 30).
- **An admin's change to themself is asked about first,** because they
  cannot undo it. What came of it is said at the top of the page, which by
  then may be another organisation's.

Today's screens keep their patterns until rebuilt:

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
  use `--amber` too. On paper it is `--paper-amber`: the theme's amber is
  2.13 on paper in dark. Tab scrolls a control into view with 8px to spare
  (`scroll-padding`), so the window's edge does not cut the ring, and with
  the finish bar's height on top where there is one.
- **Targets:** 44px for the new buttons, text buttons, segments, fields and
  queue rows, 46px for a decision option, 36px for a chip. An evidence slip
  is pressed anywhere on it. `e2e/kit.spec.ts` measures them in the
  gallery. Today's 32px controls stay until each screen is rebuilt.
- **Keyboard order:** DOM order equals visual order; a skip link to the
  content; the workflow nav reachable by Tab; the drawer traps focus and
  returns it; no `tabIndex` above 0. **One exception:** at 760px and below
  the header's nav is drawn under the account button but comes before it in
  Tab order, because one document order cannot match both layouts.
- **Reduced motion:** every transition sits behind
  `@media (prefers-reduced-motion: no-preference)`; under `reduce`, changes
  are instant. Durations: `--dur-fast` 120ms, `--dur-base` 180ms,
  `--dur-panel` 240ms; ease-out only; no page-load sequences.
- **Live regions:** processing updates are announced politely; errors keep
  `role="alert"`. The shell has one status region for results that have no
  region of their own; a component speaks through `useAnnounce()`
  (`shell/announce.ts`).
- **Labels:** every control's accessible name equals its visible label. The
  account button shows only initials, so its name starts with them and goes
  on: "AR, account: Asha Rao".
- **Phone width:** no sideways page scroll at 380px. A part that scrolls
  sideways on purpose (a wide table) carries `data-scroll-x`, has an
  accessible name, and is a Tab stop or holds one, so the arrow keys can
  scroll it.
- **Checked in a browser:** every rebuilt screen is listed, state by state,
  in `apps/web/e2e/support/screens.ts`. Each state is checked with axe (WCAG
  2 A and AA) in both themes at 1440 and 380px, for its Tab path and focus
  rings at both widths, that nothing sticky or fixed lies over the control
  with focus, that a list marked `data-arrow-keys` is one Tab stop whose
  rows Down reaches, for sideways scroll at 380px, for motion under
  `reduce`, and for Content Security Policy violations. A result axe cannot
  decide counts as a failure; text under an open panel is checked a second
  time with the panel hidden, and the text of a solid panel with the page
  under it hidden. An exception covers one finding on one state,
  with a reason and the date it was approved. `motion.test.ts` checks the
  stylesheets for motion outside the media query. Live regions are not
  checked by these. On a screen, axe asks for targets of 24px, not our 44;
  and it checks only that a name contains the visible label, not that it
  equals it.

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
  `formatInr` in `apps/web/src/format/inr.ts`:
  - `words` in sentences, facts and cards: `₹96 crore`, `₹1.2 crore`,
    `₹42 lakh`. At most two decimals, trailing zeros dropped, and the unit
    chosen after rounding, so ₹99,99,999 is `₹1 crore` and never
    "₹100 lakh". Never "Cr" or "L".
  - `figures` in table columns, where amounts are compared:
    `₹1,20,00,000` (Indian digit grouping), with paise only when the
    amount is not whole.
  - Below one lakh, always the full figure: `₹19,800`.
  - It takes the API's decimal string and never a number, so no paise is
    lost at the largest amounts.
  - An amount in another currency is never labelled with the rupee sign.
    Money written inside backend prose stays as the backend wrote it
    (decision 8).
- **Dates and times** (decision 22), through `apps/web/src/format/date.ts`,
  never a raw ISO string:
  - `formatDate`, an instant: always in IST, `18 Dec, 15:00`, with the year
    when it is not the current year in IST (`22 Jan 2027, 15:00`). When the
    viewer's browser is not set to Indian time, it ends in IST:
    `18 Dec, 15:00 IST`.
  - `formatDue`, a bid's due date: as above, or `18 Dec, time not set` when
    the bid was given a date alone.
  - `formatDaysLeft`, beside a due date: `18 days`, `1 day`, `due today`,
    `overdue`, counted in IST calendar days. On the day itself it turns to
    `overdue` when the due time comes, or when the day ends if no time was
    set.
  - `formatDay`, a date with no time: `31 Mar 2025`, always with the year.
  - Month names are one fixed list of three letters, the server's own, so
    September is `Sep` in every browser and never `Sept`.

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
- **Old density.** Today's control height, paddings and radii
  (`--control-height`, `--control-pad-*`, `--button-pad-x`, `--radius-sm`,
  `--radius-md`) keep their values, so old screens keep their layout. The
  shared button is 44px, and `.old-density` (`styles/layout.css`) sets it
  back to the old size. The class is on each old screen's own `<main>`, so
  rebuilding one screen takes it off that screen alone;
  `styles/oldDensity.test.ts` lists the screens that still have it.
- **Two of some components.** `StatusBadge`, `Field`, `SkeletonRows` and the
  quiet and danger buttons are today's screens' own. New work uses `Pill`,
  the fields in `FormFields.tsx`, `SkeletonLines`, and the text and
  destructive buttons.
- **One raw colour outside `tokens.css`:** the traceability drawer's scrim,
  `rgba(0, 0, 0, 0.55)` in `components/TraceabilityDrawer.css`, listed by
  name in the test. It goes when the drawer is rebuilt.
- **Older rule names cited in code comments.** The Reserved Amber Rule
  (amber only for what you act on) and the Tone-Not-Shadow Rule (no
  shadows) describe today's screens and are replaced on each rebuilt
  screen by Colors and Elevation and shape above. The Three Signals Rule
  (hue, icon and label) holds for today's status badge; on a rebuilt screen
  The Label Beside Rule replaces it, and a pill has no icon. The One Serif
  Rule (one Newsreader line per screen) is replaced by Typography. A comment
  citing "Restyle batches", a batch number or the previous system refers to
  History.

## Decisions

Decisions 1 to 9 were made for the previous system (History). Those still
in force are restated here with their numbers, because code cites them.

1. **Fonts (in force):** self-hosted woff2 under `apps/web/public/`, OFL;
   no runtime request to a font host, no font package.
2. *Dark only.* Replaced by decision 10.
3. *Amber is never a state.* Replaced by decision 10: amber now means met.
4. **Newsreader scope (in force on today's screens):** page titles and
   empty-state headings only, and Login's wordmark is Archivo. The header
   and rebuilt screens follow Typography, which adds section and card
   titles; the header's wordmark is Newsreader.
5. **INR (in force, reworded for the canvas):** one shared formatter on
   `Intl.NumberFormat('en-IN')`, with `words` (`₹1.2 crore`) for sentences,
   facts and cards and `figures` (`₹1,20,00,000`) for table columns. The
   `Cr` and `L` abbreviations are gone. Amounts stay decimal strings until
   they are shown; no new dependency.
6. **Gates (in force):** `rejected` is Failed and `changes_requested` is
   Blocked, mirroring the run's own coarse mapping, so a gate never
   disagrees with its run.
7. **Workflow nav (in force on today's screens):** a horizontal tab strip
   under the header, scrolling at 390px.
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
    forbids inline script. The account menu's theme control writes it.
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
20. **One variable file per subset,** as Google serves them, keeping
    Newsreader's optical-size axis. The first page with a Newsreader title
    fetches 132,000 bytes instead of the 58,212 of the weight-300 file it
    replaces.
21. **The Noto families are in the display stack too,** after Newsreader,
    so a Hindi or Tamil bid name in a title gets Noto, not a system face,
    and their rules claim 300 to 600, so a title's weight 300 is drawn at
    300.
22. **Every time is IST, for every viewer.** A deadline is an IST time, so
    two people reading one screen must read the same hour. A viewer whose
    browser is in another zone sees "IST" after the time. Days left count
    IST calendar days, so the number changes at midnight in India.
23. **What a colour means decides a status's colour,** not how the status
    was grouped before: no evidence, a major finding, a bid that is not
    ready and a person removed from the roster are alarm, because each is
    something wrong, not something unfinished. A clarification needed has no
    hue. The compliance answers read Met, Partly met and Not met.
24. **A confirm is a group, not an alert dialog** as the canvas marks it. An
    alert dialog tells a screen reader that the rest of the page is out of
    reach, and here it is not.
25. **No slanted letters.** Text in a face with no italic stays upright
    (Indian scripts), by one line for the whole app, so no later use has to
    remember it.
26. **The queue is one Tab stop,** with arrow keys inside. A stop for each
    row would put a hundred presses between a person and the work. The cost
    is that someone who sees the page and uses the keyboard has to know to
    try them.
27. **Room for the finish bar is measured, not fixed.** The bar grows when a
    field opens in it, and a fixed allowance left controls under it.
28. **A decision's result follows the person.** Leaving the page does not
    stop the write, so the shell keeps each decision until its result has
    been shown. The shell's status region alone would tell only a screen
    reader. The cost is a line that moves the page down by its own height
    when it comes.
29. **A button that still needs something stays enabled,** where the canvas
    disables it. A disabled button cannot say what is missing to a person
    who uses the keyboard or a phone. A press says it and goes there.
30. **A role is saved with a button, not by picking it.** On a closed list
    each arrow key picks, so a person on their way to one role would give
    out every role they pass, admin included. The cost is one more press.

## History

The previous system was "The Custody Ledger": dark only, taken from the
landing page's warm near-black, its ink ramp, its amber and its two
typefaces, and applied to the existing screens in a restyle. It was
replaced by "Paper trail", drawn on a design canvas: light and dark,
following the system setting, with the screens themselves redesigned. The
earlier text, including the restyle's batches and decisions 1 to 9 as
first written, can be read in this file at commit `a9b4186`.
