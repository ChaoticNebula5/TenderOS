---
name: TenderOS operator app
description: Design system for apps/web, the working bid-operations UI. "Paper trail", in light and dark, following the system setting.
colors:
  bg: "#ECE4D6"
  surface: "#FFFDF9"
  sunk: "#F5EFE4"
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
  home-title:
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
    fontSize: "clamp(1.875rem, 1.54rem + 1.4vw, 2.625rem)"
    fontWeight: 400
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  page-title:
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
    fontSize: "2rem"
    fontWeight: 400
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  section:
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
    fontSize: "1.375rem"
    fontWeight: 400
    lineHeight: 1.25
  subsection:
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
    fontSize: "1.0625rem"
    fontWeight: 500
    lineHeight: 1.35
  document:
    fontFamily: "Newsreader, 'Noto Sans Devanagari', 'Noto Sans Tamil', Georgia, 'Times New Roman', serif"
    fontSize: "1.1875rem"
    fontWeight: 400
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
  card: "10px"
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
    backgroundColor: "{colors.surface}"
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
> in this file were computed from its tokens on 17 December.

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
precise details: the cream ground, titles in the serif that documents are set
in, the paper figure, amber for what is met, and the amber focus ring.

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
- Newsreader for titles and for what is a document, upright and never thin;
  Archivo for everything else.
- Outlines, not shadows. Only what lies over the page has a shadow.

## What matters looks it

Rules for every screen: a new one when it is built, an old one when it is
rebuilt.

1. **The most important thing is the biggest, and comes first.** It is what
   the person must do or know now. Hierarchy is size and order, never
   decoration (Title steps).
2. **News that matters is never small grey text.** It has its state pill and
   a whole sentence in `--ink`.
3. **A screen that is the person's own speaks to them by name.** Home and
   First time do, and the sign-in page for a person this browser remembers.
   Beside its form is the one thing they are here for, a bid that goes out
   under their own name: a letter of bid with their organisation at its head
   and their name under its signature line (Screen patterns).
4. **The band marks words in two kinds of place only:** what needs the person,
   in Home's title, in the Bid page's large line, and in the titles of the
   Documents, the Requirements and the Compliance page; and a cited line, on the
   landing page's documents and on the paper with the tender's own words, on the
   Requirements and the Compliance page. **One exception, on the Bid
   page: a win.** "Your team won this one." has "won this one" in the band, for every
   member, though nothing is asked of them. It is the one piece of news a team
   works weeks for. Every other screen shows importance by size, order and
   state colours (Emphasis).

## Not the template

A generated page is recognised at sight: a large thin serif with one italic
word in colour, soft cards in threes, a label above every heading, words
like "seamless". Such a page says that nobody decided anything. This section
holds for the app and for the public landing page (`apps/landing`), and it
comes before taste.

**What we keep on purpose,** though a template may have it too: the cream
ground, which is paper (Overview); a serif for titles, at an ordinary weight
and size (Typography); amber, in its roles only (Meaning colours); a dark
theme; and the status words beside their colours.

In the table, **test** is `apps/web/src/notTheTemplate.test.ts`, which reads
the stylesheets and the text of both apps and runs with the web app's unit
tests. An exception is an entry in its list with a reason; one that no longer
matches anything fails. **Review** is a person: no test can see it.

| Tell | Here | Checked by |
|---|---|---|
| Purple, indigo or neon | None. Every colour is a token, and each has a role. One exception: the violet of the seal on the sign-in letter (`--paper-seal`) | Review |
| A decorative gradient; text filled with one | None. The landing page's three fades keep text readable over the documents | Test |
| A glow, a blurred blob, frosted glass | None. State is a ring, a fill or a word | Test |
| A soft shadow on a box that lies on the page | None. A shadow means "this lies over the page" (Elevation and shape). One exception: the sign-in letter's sheet | Test |
| A card round everything, a card in a card | A card is for one thing acted on as a whole (Card) | Review |
| A coloured stripe down one side of a box | None | Test |
| Pure black or white | None, but for a shadow and the shade behind the open drawer | Test |
| Sparklines and shapes that show nothing | None. A bar shows a count that stands beside it | Review |
| Emoji and sparkle icons | None | Test |
| An icon above every heading | None. An icon is in a button, a notice or a state | Review |
| One radius and one space for everything | A radius for each kind of box; more space between two things than inside one | Review |
| Inter or Roboto; a mono face "for code" | Archivo and Newsreader, and nothing else. One exception: the signature on the sign-in letter (Typography) | Review |
| A heading with one word italic or in colour | One face, one colour, no italic anywhere. Six headings mark words, each in the band a cited line has: Home's, the Documents page's, the Requirements page's and the Compliance page's, what needs the person; the Bid page's, what needs the person, or a win; the landing page's first, what names a citation (Emphasis) | Test |
| A large thin serif for a calm, edited look | The serif is never under 400, and a title is 32px at most in the app, 42px for the six that speak to a person (Title steps), and 48px on the landing page | Test for the weight and where the serif is, review for the size |
| Tracked capitals, a small label above a heading | No capitals and no tracking; the heading stands alone. One exception: the two rubber stamps on the sign-in letter, "SIGNATURE DIFFERS" and the organisation's name round the seal's ring, in capitals in the text itself and not tracked | Test for the type, review for the label |
| Text too small to read | 12px is the smallest. The documents in the landing page's world are pictures of pages, and what a reader needs from them is in the text too | Review |
| A centred hero over three cards; a row of big numbers; a pill above the headline | None. The landing page's first screen is a sentence, what the product does, and one button | Review |
| Numbered sections | Only a true order has numbers: a proposal's sections, a bid's phases, first steps | Review |
| Everything centred | Text is set left. Only an empty state is centred | Review |
| The same section again and again | Each section has the shape its content needs | Review |
| Every button primary | One primary button to a region (Buttons) | Review |
| A dialog for a task in the page | A question opens where the button was (Confirm) | Review |
| Everything fades up as it comes into view | Nothing moves because it was scrolled to. The one fade is the landing page's impact summary, a line at a time as the change reaches it, after a press | Test |
| Bounce, pulse, moving layout | Colour and opacity change, ease-out, and end. So does the one band that is drawn, on the landing page (Emphasis) | Test |

## Colors

Every value lives in `apps/web/src/styles/tokens.css` and nowhere else. A
component reads a token by name; no stylesheet outside `tokens.css` holds
a raw colour (one listed exception, under "In transition"). The test
enforces this.

### Grounds

| Token | Light | Dark | For |
|---|---|---|---|
| `--bg` | `#ECE4D6` | `#15110D` | The page ground |
| `--surface` | `#FFFDF9` | `#1D1813` | Cards, panels, the rail, a field to type in |
| `--sunk` | `#F5EFE4` | `#29221B` | Hover and current fills, neutral pills, wells, a disabled field |

`--surface` means a card, or a field that can be typed in. The page ground is
`--bg`.

`--sunk` has to show on both of the others. In light it lies between them:
1.10 from the page and 1.13 from a card (measured; 1.20 and 1.12 in dark). A
fill darker than the light page would leave too little contrast for the pills
on it. The test keeps it at least 1.09 from each.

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
| `--drop-line` | ink at 28% | ink at 30% | The dashed line round a drop zone |

`--rule` measures 1.3 to 1.5 against the grounds (measured). It is
decoration: a card or button it outlines is identified by its fill or its
label. A control whose edge is the only thing that shows where to type or
tick uses `--control-border` (3.14 to 3.45, measured), meeting WCAG 1.4.11.
`--drop-line` is decoration too, darker than `--rule` so the dashes read on
`--sunk`: the words in the box say what it is for.

### Meaning colours

| Token | Light | Dark | Means |
|---|---|---|---|
| `--amber` | `#855620` | `#D9A05E` | Met, approved, verified; links; the "OS" of the wordmark; the focus ring |
| `--slate` | `#3B5E64` | `#93B7BC` | Partly met, needs review, TenderOS working |
| `--alarm` | `#A03B27` | `#E58068` | Not met, no proof, failed; the destructive button's fill |

Each has a soft fill for the ground of its pill: `--amber-soft` (light
10%, dark 20%), `--slate-soft` (13%, 17%) and `--alarm-soft` (12%, 18%),
all translucent so they sit on any ground.

A neutral state (not reviewed, skipped, draft) has no hue: `--ink` text on
`--sunk`. A title and an outcome line are in `--ink`, whatever they report.

### Fills

Bars and segments that show a share (a tally, a phase bar) use the fill
colours, the same in both themes: `--amber-fill` `#C98A47`,
`--slate-fill` `#7FA5AA`, `--alarm-fill` `#CF5F45`.

In light, the amber and slate fills measure 2.12 to 2.87 against the
grounds (measured), under the 3:1 a meaningful shape needs. They are kept
as drawn under The Label Beside Rule: a fill never carries a fact alone.

### Paper

Paper is cream in both themes. It is the ground of a quoted tender page or
an evidence slip.

| Token | Value | For |
|---|---|---|
| `--paper` | `#FBF6EC` | The paper ground |
| `--paper-top` | `#FFFDF8` | A sheet that lies on another one: "You have", on the Compliance page |
| `--paper-ink` | `#221B12` | Text on paper |
| `--paper-ink-2` | `#3A3024` | Secondary text on paper |
| `--paper-2` | `#6E604E` | Meta text on paper |
| `--paper-line` | ink at 14% | The line round paper, and rules on it |
| `--paper-amber` | `#7A4E1C` | Amber text on paper |
| `--paper-slate` | `#3E6167` | Slate text on paper |
| `--paper-alarm` | `#9E3B2B` | Alarm text on paper |
| `--paper-pen` | `#1F2D5C` | The signature on the sign-in letter, and nothing else |
| `--paper-seal` | `#4B3F8A` | The seal on the sign-in letter, and nothing else |

The pen and the seal are the inks of two real things, a fountain pen and an
office's rubber seal, which in India is violet. They measure 12.28 and 8.20
on paper, and the seal 6.35 at the 90% it is drawn at (measured).

The landing page has a paper of its own, `#F2EADA`, flat like the app's and a
little warmer and darker. There the documents are a picture beside the text;
in the app they are read all day.

**A theme colour is never used on paper.** In dark, `--amber`, `--slate`
and `--alarm` are light colours and measure 2.00 to 2.56 on paper
(measured). On paper, use the paper constants (6.26 to 6.64, measured; 6.63 to
7.04 on `--paper-top`, computed).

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
an evidence excerpt. TenderOS's own text never sits on paper. **Two
exceptions.** The letter of bid on the sign-in pages: it is a picture of the
document a bidder signs, made up but for the person's own name and
organisation, and it is hidden from a screen reader because it says nothing
the form does not. **And the list on the Documents page of what the tender asks
the bidder to send:** the papers' names are the tender's words, in Newsreader,
and TenderOS's word for how each stands is beside them, as a person ticks off a
printed list by hand. Paper stays light in the dark theme, so everything on this
sheet takes the paper tokens, its buttons, its choices and its focus ring too.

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
| Finding | Resolved | | Critical, Major | Minor |
| Claim | Grounded | Needs review | Unsupported | Not required |
| Compliance | Met | Partly met | Not met, No proof | Ask the client, Not checked |
| Import item | Approved | Queued, Extracted, Needs review | Rejected, Failed | |
| Import batch | Done | Queued, Processing, Needs review, Done with failures | Failed | |
| Proposal section | Approved | In review | | Draft |
| Evidence validity | Valid | | Invalid, Expired | Unknown |
| Library item | Active | Unverified | Expired | Archived |
| Availability | Available | Partly available, Unavailable | | Unknown |
| Employee profile | Verified | Needs review | Rejected | Stale, Archived |
| Readiness | Ready | | Not ready | |
| Evidence, mandatory requirement | Verified | Not verified | | |
| Evidence, optional requirement | Verified | | | Not verified |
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

**The interface** (`--font-ui`): Archivo, then Noto Sans Devanagari and Noto
Sans Tamil, then system-ui. Text, labels, buttons, pills, fields and tables.
**Titles and documents** (`--font-serif`): Newsreader, then Noto Sans
Devanagari and Noto Sans Tamil, then Georgia, "Times New Roman", serif.
**One signature:** Mrs Saint Delafield, a handwriting face, for the one line
that signs the sign-in letter and nowhere else. It has no token, so nothing
else can ask for it. It can write ASCII and the letters of Latin-1; a name
with any other character, a Devanagari or Tamil one among them, is signed
upright in the interface face, as a whole (`signin/signatureFont.ts`).

### The serif

A bid is a document, and the serif says so at the top of each page and on each
quoted one. What makes a generated page is not a serif: it is a thin one, set
very large, with a word in italics. So ours is never thinner than 400, never
italic and never in two colours, and it is an ordinary size for a title.

It is for **titles**: a page's, a section's, a card's and an empty state's, an
outcome, and the wordmark.

And for **one figure**: a bid's days left, in its row on Home and Bids
(`.bid-row__days`), at the section step and 400, as the canvas draws it. It is
what a person reads down the list for. "Due today" takes its place in the same
face. "Deadline passed" and "No deadline set" are not figures, so they are set
as the date line is: Archivo, the label step, `--ink-3`. Newsreader's figures
are tabular already.

The same figure is at the top of the Bid page (`.bid-head__days`), at the
page-title step: there it is one bid's own top line, not one row among many.
"Deadline passed" and "No deadline set" take its place in the same face at the
section step, the first in `--ink` and the second in `--ink-2` (Screen
patterns, Bid page). On the Bid page the sign-off's record is set in the serif
too: its title and the approver's words (`.bid-record`).

And for **what a bid's fields read back** (decision 33), on New bid and on
Edit details. The bid's name as it is typed
(`.bid-fields__name`), at 26px and 400: it is the bid's title being
written, and the one field whose own text is in the serif. And under the due
date and the value, the figure that was understood (`.bid-fields__figure`): "12
days from now", "₹38,40,00,000", at the section step and 400. A slip in a
date or an amount costs a bid, so what was understood is what a person sees
before the button. These figures are in `--ink`: a date two days off, or one
due today, is read back as plainly as any other. One alone is in `--alarm`,
"Already passed" (`.bid-fields__figure--passed`): a date just typed that is
behind today is more often a slip than meant. On Edit details each new value
is set the same way (`.bid-edit__now`): it is what that page is there to check.

And for **the large entries of a bid's full history**
(`.bid-history__entry--large`), at the section step and 400: a review decided,
how the bid stands, a run that starts or ends. They are the bid's own story,
and the rest is detail (Screen patterns, Full history).

**A heading can also be a label,** and a label stays in Archivo. A title names a
part of the page, or the thing that is shown. A label names the list or the panel
under it, inside something that has a title already: "Cited" in the claim trace,
"Claims" in a proposal's section, the line over a queue. On today's screens it has
the class `.heading-label` (15px, 600); the queue has its own. The test lists each
heading that is a label, so a new one is a decision and not an accident.

And it is for **what is a document**:

- the tender's words in a paper figure (Paper figure);
- an evidence slip's title and its excerpt (Evidence slip);
- the proposal's text, when its screen is rebuilt;
- the names of the papers the tender asks for, in the list on the Documents page;
- the sign-off's record on the Bid page, and a reviewer's note there: its
  title and the person's own words;
- the documents in the landing page's world, and the statements on its draft
  sheet.

`notTheTemplate.test.ts` lists the rules that may use it, and fails on any
weight under 400. A new rule is added there with the component.

### Title steps

| Step | Size | Leading | Tracking | Weight | For |
|---|---|---|---|---|---|
| `--text-home-title` | 30 to 42px | 1.2 | -0.01em | 400 | Home's title, First time's, the Documents page's, the Requirements page's, the Compliance page's and the Bid page's large line, and no other |
| `--text-page-title` | 2rem (32px) | 1.15 | -0.01em | 400 | A page's title, an outcome |
| `--text-section` | 1.375rem (22px) | 1.25 | 0 | 400 | A section's heading, the wordmark |
| `--text-subsection` | 1.0625rem (17px) | 1.35 | 0 | 500 | A card's title, an empty state's |

All in Newsreader and `--ink`, upright, on old screens and new ones; a heading
that is a label is not one of them (The serif). The weights are
`--weight-title` and `--weight-subsection`: at 17px, 400 looks weaker than the
Archivo 600 labels round it. A title on the canvas, whatever its size there,
takes the step for what it is.

**The five titles that speak to a person** are larger than the 32px a title in
the app is held to: Home's ("Good afternoon, Asha. Two things need you today."),
First time's ("Welcome, Asha."), the Documents page's ("Asha, three things are
still missing."), the Requirements page's ("Asha, two requirements need a
look.") and the Compliance page's ("Asha, four answers need you."). They say what
needs the person, and that is the most important thing the app has to say, so it
has to look it. The last three are their page's `<h1>` and change as the bid
moves; the way back over each has the bid's name, and the browser's tab says
"Documents", "Requirements" or "Compliance". They go from 30px on a phone to
42px from 1240px up (`clamp(1.875rem, 1.54rem + 1.4vw, 2.625rem)`), in the same
face at 400, upright, with a leading that suits two lines.

**The Bid page** has two titles. Its `<h1>` is the bid's name at the section
step (22px): it is the page's name, in the browser's tab and at the top, and
it does not change. Under it the large line is an `<h2>` at
`--text-home-title`: it is what the page has to say today, and it changes as
the bid moves. This is the one page whose second heading is larger than its
first. Every other title in the app stays at 32px or under.

**The landing page** has sizes of its own for its one sentence and its
chapters: 34 to 48px and 26 to 34px by the window's width (34px and 26px on a
phone; chapters 24 to 30px in a window 780px high or less), in the same face
at 400.

### Emphasis

At most one thing on a screen is emphasised, and only if it is one of these:

- **a state:** its pill or its word, in its colour (Meaning colours);
- **an action needed:** what is waiting for this person, the "Needs you" pill,
  or the band in Home's title, in the Bid page's large line, and in the titles of
  the Documents, the Requirements and the Compliance page;
- **a win:** "won this one" in the Bid page's large line, and nowhere else;
- **a deadline** that is near;
- **a citation:** the line an answer rests on, in the amber band.

It is never decoration, and never a word made to look better. In the app a
title is plain, but for Home's, the Documents page's, the Requirements page's, the
Compliance page's and the Bid page's large line: if a word in it matters most, the
sentence is written so that it says so. No italic, anywhere, and no italic face is
loaded; a quotation has its quotation marks and its paper.

**A row's own state is not the screen's emphasis.** A `Pill` in every row of a
list is one, and so is a near deadline in a bid's row on Home and Bids: the
days left in `--alarm`, only on an open bid that is not signed off, due today
or within 3 IST calendar days. A signed-off bid never takes alarm, however
close its deadline. Once the deadline has passed, the row reads "Deadline
passed" in `--ink-3`, never alarm and never "overdue": a bid sent in outside
TenderOS is open until somebody marks it submitted.
`homeWords.test.ts` holds each case.

**Home's title** marks what needs the person: "Two things need you" in "Two
things need you today." An action needed is what Home is for, so the band is
that screen's one emphasis. It is on the count and "need you", never on
"today" or the greeting, and it is there only while something needs the
person: none at zero, and none on First time. It is a `<mark>` in the landing
page's band: the same value in a token of the app's own (`--cited`;
`tokens.test.ts` holds the two equal), the same corner, and the text in
`--ink` (10.75 in light, 9.33 in dark, computed). These words always start
their line, so on the left the band starts on the column, where the greeting,
the news and the cards do; on the right it ends as the landing page's does.
It does not move.

**The Bid page's large line** marks what needs the person, in
`mark.bid-now__marked`, and only when the move is theirs: a review they can
decide, documents they can add or put right, a run they can start, a
signed-off bid they can send in. Then the line also has their first name.
When the move is someone else's or TenderOS's, the line has no mark and no
first name. The mark starts flush left where it starts a line, as on Home.
A closed bid asks nothing, so its line has no mark, with one exception: a won
bid marks "won this one", for everybody who opens it. A lost, submitted or
withdrawn bid has none. A closed bid's line may still have the person's first
name ("This bid is in, Asha."): it tells them how their bid ended. "You stepped
back from this one" is only for the person who withdrew it.

**The Documents page's title** marks what needs the person, in
`mark.docs-now__marked`, and only when they can do it now: a file that could not
be read or has no text in it, the documents or the tender itself where the bid
has none, a file no run has read, papers that are missing or need another look.
One thing at a time, the first of those in that order. Where the move is someone
else's, or a run has to end first, the title has no mark and no first name before
it. On a signed-off bid the papers that are missing are not marked either,
because the sign-off may have waived them; a late file and a paper whose file was
replaced still are. A closed bid's title has no mark.
`titleWords.test.ts` holds it over every case.

**The Requirements page's title** marks what needs the person, in
`mark.reqs-now__marked`, and only when they may change requirements and there is
something to do now: "two requirements need a look", "38 requirements need your
yes", "the review needs your yes", "the review needs you". It has no mark while
TenderOS reads, before the first run, once the review is decided, on a bid that is
signed off or closed, and for a person who may only look. One case after the
review has it: a file was replaced while the run goes on, and "23 requirements
need another look".
`requirements/titleWords.test.ts` holds it over every case.

**The Compliance page's title** is drawn by the same part, and marks what needs the
person only when they may confirm answers: "four answers need you", "one
requirement was not checked", "you have been through all of them", "one still blocks
the sign-off", "all 38 are met", "the review needs your yes". It has no mark while
TenderOS checks, before that, on a bid that is signed off or closed, and for a
person who may only look. After the review it has one only while an answer needs a
look again. `compliance/titleWords.test.ts` holds it over every case.

**The cited line on the paper with the tender's words is in the band too, and these
are the two screens with two.** The title says what needs the person, and the line is
what it rests on: a task and its proof. On the Compliance page the line of the
company's own document has no band: tried on 65 pairs, the rule marked a wrong one.
A line is marked only when it is clearly the one
(`documents/citedLine.ts`): it holds at least 0.5 of the requirement's words by
weight, is 0.2 ahead of the next line and shares three words with it. Otherwise
nothing is marked, because a wrong line is worse than none. On texts and wordings
by somebody who had not written the rule it finds 86 lines in 100, and none of
them wrong; an earlier 96% was on wordings by the rule's own author. The text on
it is `--paper-ink` (11.82, computed).

**A word found by a search has an amber line under it** (`--amber`, 2px), and never
the band. Its weight and its colour stay as they were.

**The landing page's first heading** marks "against its source". It is the
band a cited line has on a document, from one token (`--cited`, the amber fill
at 32%), with the text in `--ink` (10.75 in light, 9.33 in dark, computed). It
draws in from the left once, in 0.65s, when the documents have settled, and as
it ends the same band appears on one document's cited line: a statement and its
source, which is what TenderOS does. It does not run again on scrolling back.
With reduced motion both are there from the start.

No other heading may mark words, and none of these six more than one set. The
test lists their five classes (the Requirements and the Compliance page share one),
and the one of the cited line on the paper: a mark anywhere else fails it.

### Text steps

- **Large quote** (`--text-quote-lg`, 1.1875rem / 19px): the tender's words
  on paper, in the work.
- **Quote** (`--text-quote`, 1.0625rem / 17px): the same in a rail, and an
  evidence slip's title.
- **Lead** (`--text-lead`, 0.9375rem / 15px): the sentence under a page
  title, and an evidence excerpt.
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
- **Newsreader** figures are already tabular at every weight and optical
  size: one width per instance. At weights 300 to 400, 1133 units at text
  size (opsz 16) and 1200 at display size (opsz 72); at 500, 1175 and 1240;
  at the smallest optical size (opsz 6), 1300, and 1350 at 500.
- **The rupee sign U+20B9** comes from the face the text is set in, from
  that face's latin-ext file: in Archivo text from
  `archivo-latin-ext.woff2`, in Newsreader text from
  `newsreader-latin-ext.woff2`. Each has the glyph. The Noto files have it
  too, but in both stacks the Latin face comes first, so ₹ never fetches a
  Noto file.

### Indian scripts

Names, places and quoted tender text can be in Hindi or Tamil. Both
stacks name Noto Sans Devanagari and Noto Sans Tamil after their Latin
face (Archivo in the interface, Newsreader in a title and on a document), so
a word in those scripts gets a matched face instead of whatever the system
has. There is no serif Devanagari or Tamil, so a Hindi title or quotation is
set in the sans.

Both families are loaded, weights 300 to 600 (each file's axis runs 100
to 900), each with Google's unicode-range for its script, so a page fetches
one only when it shows that script (Devanagari 120,056 bytes, Tamil 50,468).
The Noto files hold no Latin letters or digits and their ranges do not reach
them, so Latin text and figures beside a Hindi or Tamil word stay in Archivo
or Newsreader.

**Never slanted.** None of the four families loaded has an italic, and
neither script has an italic tradition, so a browser asked for one would skew
the upright letters. One line on `<html>` (`font-synthesis-style: none`,
`index.css`) stops it. Emphasis in running text is weight: an `<em>` looks
like the words around it unless it is given one.

### Font loading

- Self-hosted woff2 in `apps/web/public/fonts/`, declared by `@font-face`
  rules in `tokens.css`, `font-display: swap`. Each file is a Google Fonts
  file, unmodified and renamed only. All five families are SIL Open Font
  License; each OFL text ships next to the files. No runtime request to a
  font host, and no font package.
- **Loaded:** Archivo 400 to 700; Newsreader 400 to 500, upright only, so no
  title can be drawn thinner whatever a stylesheet asks for; Noto
  Sans Devanagari and Noto Sans Tamil 300 to 600. Every file is variable:
  Newsreader keeps its optical-size axis, so a small size gets the sturdier
  cut. Archivo and Newsreader come as a Latin and a Latin Extended file
  each, the Noto families as one file for their script.
- **What a page fetches:** `archivo-latin.woff2` (34,928 bytes), which
  `index.html` preloads, and `newsreader-latin.woff2` (132,000) for its title;
  a Hindi or Tamil word adds its Noto file. A browser keeps them, so only the
  first page pays. From 760px wide the sign-in page also fetches
  `newsreader-latin-ext.woff2` (86,608), which holds the ₹ of its letter's
  price. `e2e/fonts.spec.ts` checks the sign-in page's list at 1440px and
  380px, and the Noto files.
- **The signature's file** (`mrs-saint-delafield-latin.woff2`, 18,812 bytes,
  weight 400) is not fetched with the page: no text uses the face until a
  letter is signed. The sign-in form asks for it when a person starts on it,
  and again when it is sent, for a form a password manager filled, and only
  where a letter can be signed. If it has not come by then, the name
  is written upright. `e2e/sign-in.spec.ts` checks when it comes.
- The landing page takes the same two families from Google, Newsreader at 400
  only.
- `styles/fonts.test.ts` checks that every rule's file exists, every file
  is used by one rule, every family has its OFL text, no rule declares an
  italic, Newsreader is offered from 400 to 500, and no Noto range reaches
  Basic Latin. Any added or replaced file
  re-runs the numerals check above: a subsetter can silently drop `tnum` or
  U+20B9.

### Named Rules

**The Tabular Rule.** Any column of numbers is tabular and right-aligned.

**The Serif Rule.** Newsreader is for titles and for what is a document, and
for nothing else. It is never italic and never under 400.

## Layout

- **Header** (built, `apps/web/src/shell/AppShell.tsx`): at least 64px
  (`--header-height`), a hairline (`--rule-2`) below it. The wordmark, the
  nav, and the account button at the far end. At 760px and below the nav
  takes a full row of its own under the other two and scrolls sideways if
  its links do not fit.
- **Wordmark** (built, `components/Wordmark.tsx`): "TenderOS" in
  Newsreader 400 at `--text-section`, "OS" in `--amber`. It links to Home.
- **Page widths:** 1120px for a page (`--width-page`, the `.frame` class):
  the five pages outside a bid, and inside one the Bid page, Edit details, the
  full history, the Documents, the Requirements and the Compliance page. 1360px for a
  review page (`--width-review`), which the review layout brings itself.
- **Space around a page** (built): `--page-top` 36px above the title, 56px
  on Home (`--page-top-home`), and `--page-bottom` 96px below.
- **Gutters:** `--page-gutter`, 3% of the window and never less than 16px,
  for the header and every signed-in page. The sign-in pages, which have no
  header, set their own: 24px round the form, and from 760px 4% of the window,
  between 24px and 64px, round the form and the letter.
- **Breakpoints:** the new screens change layout at **760px**, and a review
  page also at **1240px**, from where its rail stands beside the work. The
  Requirements and the Compliance page put their paper beside the list from
  **960px**. A media query cannot read a custom property, so these are documented
  constants, not tokens.
- **Phone layout:** one column, no sideways page scroll at 380px. A rail
  is under the work; a finish bar stops being sticky. Tables keep their
  `<table>` markup and scroll inside their own region.

**Today's screens (built).** Under the new header, the pages themselves are
still the old ones. Inside a bid, on every page not yet rebuilt (the rebuilt
ones sit in the frame and have no strip), the content column keeps its
1440px (`--width-table`), and the workflow nav is a horizontal tab strip in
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

The page is flat. What parts one thing from another is its ground and a 1px
line: a card and the open queue row have `--rule`, paper has `--paper-line`.

**A shadow means one thing: this lies over something else.** Four things do, the
account menu's panel, the list that "Jump to" opens, the trace drawer, and the sheet
"You have" on the Compliance page, which lies over the sheet "They ask". All four use
`--shadow`. On the landing page the documents that turn, overlap and can be thrown have one
too, and a deeper one while held. **One exception:** the sheet of the sign-in
letter has `--shadow`. It is a picture of a sheet of paper lying on a desk,
and without it the sheet and the one under it read as two flat boxes. Nothing
else has a shadow. No glow, no gradient, no blur.

**Radii:** 4px paper and evidence slip, 6px nav item, 7px button and
segment, 9px field and decision option, 10px queue row, card and a panel that a
button opens, 999px pill and chip. Borders are 1px (1.5px on a decision
option). No coloured side stripe on a card or notice.

Today's screens keep the old radii tokens (`--radius-sm` 2px, `--radius-md`
4px) until each is rebuilt.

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

**Built** (`components/ui/Card.tsx`): `--surface`, a 1px `--rule` outline,
10px radius, 24px padding, no shadow. A card title is `--text-subsection`
(`.card__title`). The screen picks the element, a section, an article or a
list item, and writes the heading.

**A card is for something acted on as a whole:** a form, a decision, or an
item that opens when it is pressed. It is never in another card. Everything
else is a section with a heading, and a hairline where two parts need one.
Four settings that are each changed on their own are four parts of a
section, not a card.

### Fields

**Built** (`components/ui/FormFields.tsx`): a text box, a list and a text
area. `--surface` ground, a `--control-border` line, 9px radius, 10px by 12px
padding, Archivo 14px, 44px high or more. The label is above in Archivo 600
13px, `--ink-3`, and is the whole accessible name. Help and then error are
below and are the control's description. An error is in `--alarm` with its
icon, turns the line alarm and sets `aria-invalid`. When Tab arrives at a
text area, all of it comes into view.

**A field that may be left empty says so** (`optional`): "(optional)" follows
the label at 400, inside it, so it is part of the name: "Client (optional)".
A field with no mark is needed.

**A read-back** is a line of the page's own under a field, which says what
was understood of it. The page gives its id (`describedBy`), and it joins the
field's description after the help and before the error.

**A date and a time field are the browser's own.** In Chromium each has one
more Tab stop inside it, after its last part: the calendar or the clock
button. The field keeps the focus ring for as long as focus is anywhere in
it, and the browser marks the button itself.

**The fill says whether it can be typed in.** A working field is `--surface` on
the page and in a card, so in a card its line alone marks it. A disabled one is
`--sunk` with its text in `--ink-3`. In light that is white against a paler tan,
1.24 and 1.10 from the page. In dark `--sunk` is the lighter of the two, so there
a disabled field is the one that stands out from the card (1.12), and its faded
text says the rest. Measured, light / dark:

| On the field or round it | Working, `--surface` | Disabled, `--sunk` |
|---|---|---|
| Its text (`--ink`, disabled `--ink-3`) | 17.17 / 15.01 | 5.43 / 4.89 |
| A placeholder (`--ink-3`) | 6.12 / 5.49 | |
| Its line, against the fill | 3.33 / 3.44 | 3.23 / 3.35 |
| Its line, against the page | 3.14 / 3.45 | 3.14 / 3.45 |
| The focus ring, in a card and on the page | 6.17 / 7.67 and 4.97 / 8.18 | |

**A password** (`PasswordField`) is a text box with a text button, "Show" or
"Hide", at its far end. The button is outside the label, so the field is
called "Password" and the button "Show", described by the label. A mouse
press on it leaves the caret where it is. The password is hidden again when
focus leaves the field and its button, and when the form is sent; the caller
holds that state. A new password's help line counts as it is typed: "At least
15 characters. A short sentence is easiest to remember.", then "4 more
characters.", then "Long enough." The browser's own reveal button is turned off.
Shown, it is a text field, so spelling checks, correction and automatic
capitals are turned off on it: a phone would otherwise change a passphrase.

A list's label is kept out of sight (`hideLabel`) only where its place on the
page says what it is, as the role in a person's row does. It is still the
list's whole name, and says whose: "Role of Meera Iyer".

`components/ui/Field.tsx` is today's screens' version, where the label wraps
the control. It goes with the last of them. Its control has no class: `index.css`
styles a bare input, list and text area, with the same two fills, so the table
above holds for it too. The test reads both stylesheets.

### Chips and segmented controls

- **Chip** (built, `components/ui/Chips.tsx`): a filter, one of several
  chosen. 36px high, 999px radius, `--rule` outline, Archivo 600 13px in
  `--ink-2`; hover outlines in `--ink-3`; the chosen chip is filled, `--on-ink`
  on `--ink`, and each carries `aria-pressed`. The group has a name. A chip can
  end in how many the list then shows ("Need a look 2"), at 400 and part of its
  name.
- **Segmented control** (built, `components/ui/SegmentedControl.tsx`): two to
  four choices in one track. Each segment 44px high, 7px radius; the chosen
  one takes `--surface`, `--ink` text and a `--control-border` outline, so it
  is told apart by a line of 3:1 and not by its ground alone. The others are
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
piece of evidence. `--paper`, a 1px `--paper-line` outline and the paper inks,
cream in both themes. The focus ring on it is `--paper-amber`. A sentence of
TenderOS's own that stands in for the source's words ("No text was
recorded.") is small, in Archivo and in `--paper-2`, so it is not taken for a
quote.

**A sheet on a sheet** (built, `compliance/Sheets.css`): the one on top has
`--paper-top` and the shadow. A strip on it says what is wrong with a proof, before
its words: `--paper-alarm` on the same colour at 14% (5.34, computed), in both themes.
A sheet that is not there has a dashed outline of 2px in `--ink-3`, no paper and no
shadow, and a heading that says so.

Text a role may not read is replaced by who can ("Only pricing roles can
read this text."), and there is then no button, because the file is refused
to the same people. The words are in `src/documents/sourceWords.ts`.

**A file's block** (built, `documents/page/FileBlock.tsx`): a file drawn as a
block of paper, 46px by 50px, with one more sheet behind for every 25 pages, 8 at
most. A 212-page tender looks heavier than a 4-page corrigendum. It stands beside
the page count and never in place of it, and is hidden from a screen reader. A
file with no page count has one sheet, a workbook a grid in place of lines, and a
file that could not be read a dashed outline and a padlock, with no paper.

### Paper figure

**Built** (`components/ui/PaperFigure.tsx`): the tender's own words. 4px
radius; a line with the file and the place in it ("RFP.pdf", "p. 67 of
240"), the place in `--paper-amber`, over a `--paper-line` hairline; the
words in Newsreader at `--text-quote-lg`, with the document's line breaks; a
citation under them. In a rail it is tighter, at `--text-quote`. It is a
`figure` named by its file and place, with a `blockquote`.

**One of two sheets that lie together** (`title`, the Compliance page) has a heading
that says what it is, "They ask", with the place beside it. The file's name stands at
its foot, with a short button: "Open p. 50". For a screen reader that button names the
file too, and the sheet is a `group` named by its heading, not a `figure`.

**The paper a page is read against** (`size="page"`, the Requirements page) can
have the clause's own heading over the words, when the place has one, and the line
a requirement came from in the band (Emphasis). When the same thing was read in
several places the others stand under it, "Also here:", each a button that puts
its place on the paper.

**It can have a strip of its file's pages** (`pages`, `components/ui/PageStrip.tsx`):
a mark on each page a requirement came from, and the page shown taller and in
`--paper-amber`. The strip is a picture of facts that are also in words, so a
screen reader is not told of it.

### Citation

**Built** (`components/ui/Citation.tsx`): the foot of a paper figure. A text
button that opens the document at the quoted page, "Open p. 67 in the
document", or "Download the document" for a file that is not a PDF. Beside
it, when it is so: "This file has been replaced by a newer version." or
"This text is no longer in the file." Where the page knows which file took its
place: "This is the old version. A newer one took its place on 21 Dec.", and both
can be opened.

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
`--text-quote`, the excerpt in Newsreader at 15px in quotation marks,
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
  and the rows are plain buttons, so its own keys reach them all. The keys are
  a part of their own (`components/ui/useArrowRows.ts`): the lists of the
  Requirements and the Compliance page have them too, and are not queues.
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
state's pill. Hover takes `--sunk`; the open item takes `--surface` and a
`--rule` border, and carries `aria-current`. One that is done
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
500px high and below, where it would take too much of the window. A page with
little on it is as high as the window, so the bar still ends it.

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
  apart. It is a `group`, named by the question, which has a line of its own at
  `--text-section`. While it is open nothing on the page matters more.
- **It is as wide as the page over it** (`width`): 1360px in a review layout,
  1120px on a page in the frame.
- **What is in the bar never moves the page.** A question that opens there, Tab
  in it and a note typed in it leave the person where they were in the list.
- **Focus** goes to the safe button ("Not yet", "Keep working"); for a
  send-back, to the first step or the note. Escape or the safe button closes
  it, and focus goes back to the button that opened it, which the question
  had replaced. While it saves, Escape does nothing.
- **A double click never answers a question, and never opens another.** The
  question stands where the buttons were, and its own answer can stand under
  the pointer. As it closes, the buttons come back there. For half a second
  after each, a press in the bar does nothing and takes no focus
  (`hooks/useHeldStill.ts`). As a question closes the bar gets lower, and as the
  review is decided it goes, so for the same half second nothing else on the page
  takes a press of the mouse or a finger either (`hooks/holdPointer.ts`). The
  keyboard is not held by that: it goes to where focus is.
- **The question that finishes can have one box to tick,** for something to be done
  first: "Confirm the 34 met ones too. Nobody has yet." It is never ticked for the
  person. When that part fails, or leaves one out, nothing is finished: the question
  stays open and says what was saved and what was not.
- **A send-back needs a note,** "What to look at again". The box grows with it,
  up to 30% of the window's height, and then scrolls. Sign-off also asks which
  step the bid goes back to, and proposes the last.
- **A refusal** is an alert in the question, which stays open. When nobody
  can say whether the decision was saved, "Check again" stands with the
  buttons.
- **What it offers comes from the review,** not from the person's role.
  With no send-backs left, the bar says so in place of the button.
- **It names who can finish:** "You, Vikram Menon or Meera Iyer can finish
  this review.", or "Waiting on" and the names for somebody who cannot, who
  has no buttons. Three people at most, then "and 4 others". A person who lost
  the role as they decided still reads why it was refused, and their note.
- **A page joins it to the decision** with `gates/GateReviewBar.tsx`, which
  knows what was sent, what came of it and the note as it was last written.

### Outcome

**Built** (`components/ui/Outcome.tsx`): what takes the place of a review and
its bar once it is decided. 760px at most: a heading at `--text-page-title`,
what happens now at `--text-lead`, and where to go next. The heading is one
whole sentence that says what is true now: "The requirements are confirmed.",
"This review was sent back to Pricing." It is in `--ink` for every outcome.
The sentences are in `src/gates/outcomeWords.ts`.

- **Who decided it** is a line of text under the heading, when it was
  somebody else.
- **The note that sent it back** is on `--sunk`, with every line of it. A note
  that is private to the pricing roles is not served to the others. In its
  place, with no label: "The reason is private to the people who decide
  pricing." The gate panel and the Bid page's record say the same sentence
  (`gates/privateNote.ts`), and never put it in quotation marks.
- **A person whose own decision came too late** is told by a `warning`
  notice, with the note they had written: "Your note was not sent".
- **Focus** goes to the heading when the review was decided while the person
  was on it.
- **On a page that stays after its review** there is no second heading: the
  page's own title is the sentence, and the same lines stand under it
  (`components/ui/OutcomeFacts.tsx`, `gates/GateOutcome.tsx`). The Requirements and
  the Compliance page are two of them.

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
soft fill, 9px radius. The icon has the meaning colour. A link in the message
is in `--ink` too, with its underline: amber on the alarm tint falls under
4.5:1 on the light page.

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

A form puts what is wrong with one field beside that field, and keeps the
notice above its button for what no field can put right: a password that
does not match, a rate limit, an outage.

### Confirm

**Built** (`components/ui/Confirm.tsx`): "are you sure", asked in the page,
next to what it is about. A question in bold and its consequence, on
`--alarm-soft` with a destructive button when something is taken away or
ended, on `--sunk` with a primary one when not. 10px radius.

- **Not a dialog.** The page stays in reach, so it is a `group` named by the
  question and described by the consequence, and Tab may leave it.
- **The safe button is first,** in every question, and has the focus when it
  opens. Focus goes back to the button that opened it when it closes. Escape
  closes it, except while the action is running.
- **A refusal** shows inside it as an alert, and both buttons work again.
- **Asked again,** because what it said is not so any more, it is a new
  question: it says why over the question, the focus goes to the safe button,
  and the reason is read out. For half a second it takes no answer, so that
  the second press of a double click never gives one.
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

### Drop zone

**Built** (`home/DropZone.tsx`): where the tender documents go on Home's
"Add the tender documents" card, under its title and its "bid · client ·
Created" line, and on New bid. Only a person who may add documents has it.

- **Waiting:** a 1.5px dashed `--drop-line` box on `--sunk`, 10px radius,
  centred. The upload icon in `--ink-2`, "Drop the tender documents here" at
  `--text-body` in `--ink`, and under it, at `--text-label` in `--ink-3`, "or
  browse. PDF, Word&nbsp;(.docx) or Excel&nbsp;(.xlsx), up to 50&nbsp;MB each." The limit is
  `UPLOAD_LIMIT_MB` (`uploads/uploadLimit.ts`), held to the api's by a test.
  That line wraps balanced (`text-wrap: balance`), so "each." never sits alone,
  and its three non-breaking spaces keep "Word (.docx)", "Excel (.xlsx)" and
  "50 MB" whole.
- **The box fills the card's spare height** when the card beside it is
  taller, with what it holds in the middle. Its own height is the least.
- **"browse" is a button** with the text button's look: `--ink`, a `--rule`
  underline that darkens on hover. A layer over it gives it 44px of height.
- **Dragging:** files dragged anywhere over the window put every drop zone on
  the page in its drop state at once: a solid `--ink` line, `--amber-soft`
  ground, the icon in `--ink`, "Drop to add them to {bid}", and "{n} files"
  under it in `--ink-2` when the browser gives the count (`--ink-3` falls
  under 4.5:1 on the amber ground in the dark theme). The drop goes to the zone
  under the pointer. It is a static change, with no motion. A file dropped
  anywhere else is not opened: the window refuses it.
- **No hover** (`hover: none`, a phone or a tablet): the box holds the
  secondary button "Choose the tender documents" (the "New bid" look, 44px),
  centred, with the types and the limit under it, and no "Drop" or "browse".
- **The box shows** while nothing is on its way, and again when nothing was
  added. While files go, the card shows only their lines, so it does not
  change shape under the pointer.
- **A note of the page's own** (`note`) is one more line under the types, at
  the same step, for what this page does with the files. New bid's is "They
  are sent once the bid is created." It is not shown while files are dragged.
- **Two on one page** (the Documents page, `documents/page/DropPlace.tsx`): one
  for what the client sent, one for what is ours. Each has its own words, and
  while files are dragged each says whose files it takes, "Drop here if the
  client sent it" and "Drop here if it is ours". Both are one line, dashed as the
  box is, on `--sunk`: "Something new from the client? Drop the corrigendum here,
  or browse". Only a bid with nothing from the client has the whole box, in the
  client's place.

### File lines

**Built** (`home/UploadList.tsx`): a bid's files on Home's card once some are
given. The title says how many: "Adding 3 documents", then "2 documents
added", counting only the files new to the bid. When every file was on the
bid already it is "Already on this bid"; when none was added, "No documents
added". A file already there says so on its own line.

- **One line a file,** a `--rule-2` line between them, `--text-data`: the
  name on the left, cut with an ellipsis, and on the right, in tabular
  figures and `--ink-3`, "Waiting", "64% of 18.2 MB" with a 3px `--ink` bar
  under the line, "Checking the file" once every byte has gone, then a check
  and "Added", or "Already on this bid". A share never says 100% before the
  last byte.
- **TenderOS busy** (a 429): "TenderOS is busy. Sending again in 20
  seconds", counted down in whole seconds. Only the words change; nothing
  moves, and the countdown is never announced.
- **Not added:** the alarm pill "Not added" before the name, a secondary
  "Try again" for that file alone when sending the same bytes again could
  change the answer, and why under it in `--ink-2`. That is no answer, a 5xx
  the bid's documents do not settle as added, a 429 after its one wait, and a
  408. A file refused in the browser (its type, empty, too large), or by the
  api as empty, forbidden, for a bid gone, too large or not of its type (400,
  403, 404, 413, 415), has no "Try again", on the card or in the line.
- **When all are in,** under the title: "TenderOS is reading them now.
  Starting the run takes the requirements from them." ("it" for one), and,
  for a person who cannot start the run, who can. It counts only the files
  new to the bid, and is left out when none was. Nothing says the
  requirements are taken as a file arrives.
- **The card keeps this** until the bid moves on: Home holds it while the
  bid's files are on their way or being read, then the bid's own card (Start
  the run, A file could not be read) takes its place.

**Held files** (built, `newbid/HeldList.tsx`): on New bid nothing is sent
until the bid exists, so a file's line has no progress. One line a file, as
above: the name, cut with an ellipsis, its size in tabular figures and
`--ink-2`, and the text button "Remove", described by the file's name.

- **A file that will not go** has the alarm pill "Will not be sent" before
  its name and why under it in `--ink-2`, in the future tense, since nothing
  has been tried: "TenderOS takes PDF, Word (.docx) and Excel (.xlsx) files.
  This one will not be sent." It is the check Home makes
  (`uploads/checkFile.ts`), and the upload store makes it again when it is
  given the files.
- **The same file added twice is held once,** and the status region says so.
- **Removing a line** moves focus to the line that takes its place, or to
  the drop zone when none is left.

### Upload line

**Built** (`shell/UploadLine.tsx`): the files this tab is adding, under the
header and the outcome lines on every page, `--surface` with a `--rule` line
below. It is in the flow, and scrolls away with the header.

- **While files go:** "Sending 2 of 3 to Port operations platform · 64%" at
  `--text-data` in `--ink-2`, cut with an ellipsis, and a 2px `--ink` bar
  along its foot for all of that bid's files. Once every byte of a file has
  gone, "· checking the file" in place of the share, the bar full.
- **A file not added stays,** with the alarm pill, "{file} · {bid}", why, and
  the text buttons "Try again" (as on the card) and "Dismiss", until it is
  sent or dismissed.
- **A bid whose card is on the page is left to the card.** On Home the "Add
  the tender documents" card alone shows that bid's files, on their way or
  not added, so the page does not grow and shrink as sending starts and ends,
  and a file not added is never shown twice. The Documents page shows its own
  bid's files in its two lists in the same way. On every other page, and once
  the card has gone, the line shows them.
- **Nothing to say, nothing drawn.** It never takes focus.
- **What a screen reader hears:** the shell's status region says when each
  file starts and ends, never a share. Each bar is a `progressbar` with its
  value, and never a live region.
- **Files go one at a time,** in the order given, across the tab. Leaving
  the page while one is on its way asks first. When the session ends (sign
  out, someone else signing in, a refresh refused), every file stops, and the
  sign-in page names those that did not arrive.

Bars move with no transition.

### Empty, loading and error states

**Built:** an empty state (`components/ui/EmptyState.tsx`) is a dashed
`--rule` box where the list will be: a title at `--text-subsection` (a styled
`<p>`, so no extra heading enters `<main>`), one sentence saying what will
fill it, and the action that does. A table always renders, `aria-busy` while
loading, with the empty state after it once the response is empty. Outside a
table, loading is grey lines in the shape of the text
(`components/ui/SkeletonLines.tsx`), hidden from a screen reader, inside a
part that carries `aria-busy`. They do not move. An error is a notice naming
what failed, with a retry where one exists.

### Navigation

**Built:** the header's `<nav aria-label="Main">`, with Home, Bids and Talent: 6px
radius, Archivo 500 14px in `--ink-2`; hover and current take `--ink` on
`--sunk`. A page joins it when it is rebuilt. The workflow nav inside a bid,
`<nav aria-label="Tender workflow">`, is still the old strip, with its
current link underlined, on the bid pages not yet rebuilt; its first link,
"The bid", goes to the Bid page. The rebuilt pages of a bid have no strip
(decision 7). In both, plain links sit directly in `<nav>` and
the current one carries `aria-current="page"`. A skip link to `#content` is
the first Tab stop.

### Account menu

**Built** (`shell/AccountMenu.tsx`): a 40px circle with the person's
initials in `--on-ink` on `--ink`, and the panel it opens, 320px wide on
`--surface` with `--shadow` and a 10px radius. The panel holds the person's
name, their role and organisation, the link "Organisation and your account",
the list of organisations when they have two or more, the theme, and Sign
out.

- **A disclosure, not an ARIA menu.** The button carries `aria-expanded`,
  and `aria-controls` while the panel is on the page. The panel comes right
  after it, so Tab walks in and on. Escape closes it and returns focus to
  the button. Tabbing out or pressing anywhere else closes it too, and so
  does a change of page under it, by Back or Forward for one. What opens and
  closes it is `components/ui/useDisclosure.ts`, which "Jump to" on the
  Requirements and the Compliance page shares.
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

**Sign in and sign up** (built, `signin/SignInScreen.tsx`, at `/sign-in` and
`/sign-up`; the old `/login` goes to `/sign-in` with its query, its fragment
and the page that was asked for). Outside the shell: the form on a
full-height `--surface` panel at the right, in a 360px column
(`--width-auth`), and from 760px a letter of bid on the page's ground at the
left. Under 760px there is the form alone.

- **Three views.** *Coming back:* this browser remembers who signed in last,
  so the title greets them as Home does ("Good morning, Asha."), their email
  stands under it with "Not you?", and only the password is asked for. *New
  device:* "Sign in", with an email and a password. *First time:* "Create
  your organisation", with the organisation's name, the person's name, a work
  email and a new password.
- **The letter** is a picture, hidden from a screen reader, of what a bidder
  signs: the organisation at its head, a line with the work email's domain,
  today's date in IST, one made-up price that is the same for everyone, the
  signature line with the person's name under it, and a place for the seal.
  What is not known is a dotted line. Coming back fills it from what the
  browser remembers; First time fills it as the form is filled; a new device
  leaves it blank until the account has been read. It is on paper in both
  themes, takes only paper tokens, and its sizes are shares of its own width,
  so it shrinks as one thing. No text in it is under 12px; the sheet grows
  taller instead, and still fits a window 760px wide and 800px high (558px
  with the longest names, measured).
- **No name is ever taken from an email address.** An email gives the line
  with its domain and nothing else, and not for a public mail host such as
  gmail.com, nor while what is typed is the start of one ("gmail.co"). A
  display name that is exactly the part of the email before the
  "@" was written by a migration, not by a person, so the letter is not
  signed with it and the greeting has no name. Two cases count as a person's
  own: the name typed at sign-up, and a name this browser already remembers
  for that email.
- **What the browser remembers** is a display name, an email and an
  organisation's name, in `localStorage`: never a token, a bid or a price. It
  is written once a sign-in or sign-up has been accepted and the account read,
  and it follows a changed name or organisation while the person is signed
  in. Signing out keeps it, "Not you?" clears it, and the next person to sign
  in replaces it. A tab that was signed out because somebody else signed in
  does not use it. Storage that is missing or throws means nobody is
  remembered.
- **While the password is typed** the price is covered by a bar in the
  words' own ink, and seen through it while the password is shown.
- **A password that does not match** says so above the button and stamps the
  letter "SIGNATURE DIFFERS", clear of every word, until the next key. A rate
  limit or an outage is said above the button with no stamp. What is wrong
  with one field is beside it, and focus goes to the first. An email that
  already has an account offers "Sign in instead", which takes that email to
  the sign-in page in the router's state: not in the address, and never the
  password. The person this browser remembers is greeted there only when the
  email is theirs, capitals ignored; anybody else is asked for by the email
  they typed. "Not you?" does nothing while a password is on its way.
- **Once the password is accepted** the address changes at once and the page
  asked for loads. Over it the letter is signed, then sealed, then leaves, in
  1.9 seconds (`signin/ceremony.ts`), one thing after the other so that
  nothing shows through anything else: the name is written from 0.1 to 0.8
  seconds, across the name's own width, the seal lands by 0.95, the letter
  goes up and out of the window from 1.32 to 1.68, the form goes from 1.46 to
  1.66, and the ground goes last, from 1.68. From the moment the address
  changes the sign-in layer is
  inert and hidden from a screen reader, and it stands before the page in the
  document, so focus and Tab meet only the page. Any key or a click ends it:
  the key still does its work on the page, the click does not. A person who
  asked for less motion, and one on a window under 760px, goes straight to
  the page.
- **The seal** has the organisation's name round its ring, in capitals as an
  office seal has it, and two initials in the middle. "Private Limited",
  "Pvt. Ltd.", "(P) Ltd.", "Limited", "Ltd." and "LLP" at the end of a name
  are never counted in the initials, and are left off the ring only when the
  whole name does not fit: "Konark Infra Systems Private Limited" is KONARK
  INFRA SYSTEMS round KS. A name still too long is cut at a whole word. A
  name in
  Devanagari, Bengali or Gurmukhi leaves the ring plain, because on a curve
  each letter turns alone and the line they hang from breaks.
- **When the account cannot be read** after the password was accepted, the
  form gives way to "You are signed in, but TenderOS could not load your
  account." and "Try again", which asks for no password.
- **There is no "Forgot password?"**, because there is no reset yet
  (KNOWN_LIMITATIONS.md). The page keeps the sentence for a tab signed out
  because somebody else signed in, and the names of files that did not
  arrive.

**Organisation** (built, `routes/Organisation.tsx`): the name, how many
people and who may change them; a row for each person; adding someone, for an
admin; what each role can do, from the server's own table; and the person's
own name, theme, organisation and Sign out. Adding someone is one form, so it
is the page's one card; the rest are sections.

- **A role is saved by its button.** Picking one shows "Not saved yet" and
  "Save role" beside it (decision 30).
- **An admin's change to themself is asked about first,** because they
  cannot undo it. What came of it is said at the top of the page, which by
  then may be another organisation's.

**Home** (built, `routes/Home.tsx`, the parts in `home/`): a title in
two sentences on two lines, which greets the person and counts what needs
them ("Good afternoon, Asha." then "Two things need you today."), the news,
the cards, then "Your bids", open bids closest deadline first. The browser
tab says "Home". The most important things look it: the title is larger than
any other in the app (Title steps), and what needs the person is in the band
(Emphasis).

- **The greeting** goes by the browser's clock: morning before 12:00,
  afternoon until 17:00, then evening. It is the person's own day, so it is
  not IST, which a deadline is. Nothing sits above the title.
- **The name** is the first word of the display name, or the whole name when
  that word is a title or an initial: it ends in a full stop, or it is one
  or two letters of Latin, Greek or Cyrillic (`format/firstName.ts`). With no
  name the greeting stands alone: "Good afternoon."
- **The news** is a list of at most two bids that are not a card: one signed
  off, one whose run failed. Each line is the bid's state pill, the same as
  in its row, then its sentence, in `--ink` at the lead step. The pill comes
  first in the reading order too. A line is whole: a failed run's says who
  can start it again, on every such line.
- **A card is one thing this person can do now,** with one button they can
  use: a review they may decide, documents to add, a file to fix, a run to
  start. `home/bidState.ts` decides each bid's card and row, so Home and Bids
  never disagree. A review's counts are the snapshot from when it opened, and
  its sentence says so. How many answers wait for somebody else is of this
  moment and this person's own, so it is a sentence by itself, and the button
  then claims no number.
- **A card's title takes the section step** (22px, 400), not the card step:
  the cards are the main things on the page. Under the title, one line names
  the bid, its client and the time; then the sentence, the tally and the
  action.
- **A row is one link to the bid,** with no other control in it: what the
  bid is, how far it has come, who holds it, and its deadline. Rows are
  parted by hairlines, with no card round the list. The deadline column is
  one width on every row from 761px up, so every row's other columns start
  at the same place: 106px, for "Due today" at the figure's size and a date
  under it. On a phone the parts wrap.
- **A closed bid's phase bar** shows how far its run got: every phase done
  only when it was signed off; otherwise as the run left it, with nothing
  marked now; with no run, nothing done. Its words read "Closed".
- **It stays current without a press:** read again while a bid is moving
  (the bounded poll), and quietly when the window comes back, at most once in
  10 seconds. A card that appears while the page is open is said once in the
  status region. A read that fails after the first keeps the list and says it
  may be out of date.
- **First time** (`home/FirstTime.tsx`) is Home while the organisation has no
  bid in any state, for everyone in it, with only the steps each person can
  take. The company's own papers and its people's are two lists of roles, so a
  person can have one of those steps without the other, and the first bid's
  words count only the steps that stand before it.
  Its title is "Welcome, {name}."; the lead begins "Here is how to set
  up {organisation}." Steps are numbered when there are two or more, each
  number on its title's line, and the first is the one primary button. A
  step's title takes the section step, as Home's cards do. "Bring your team
  in" is for an admin who is the only member, its button beside the
  sentence, under it on a phone. A member with no step to take is welcomed
  too, and told that the organisation has no bids yet and who can start one.
  It goes when the first bid exists; nothing marks a step done.

**Bids** (built, `routes/Bids.tsx`): every bid, with the chips Open, Closed
and All. The chip is in the address (`/bids?state=closed`; Open has none), so
a reload and the way back from a bid keep it, and a chip pressed replaces the
address rather than adding to the history. The rows are Home's. Open is
closest deadline first and All earliest first, both the server's order;
Closed is latest first (`home/bidOrder.ts`), so the bid closed last is at the
top. Undated bids are last in each, and the line under the title names the
order.

**New bid** (built, `routes/NewBid.tsx`, the parts in `newbid/`, at
`/tenders/new`): the bid's details on the left and its tender documents on
the right, then the bid as Home will show it across the full width, then the
buttons. From 760px down it is one column in that order. The browser tab says
"New bid". The most important things look it: the name, the days left and
the value (The serif).

- **The name is the bid's title, so its field is set as one:** Newsreader at
  26px, in a box 64px high. It is the only field that is needed. Client,
  tender number, due date, time and estimated value say "(optional)".
- **What was understood is read back under the field,** large enough to
  catch a slip: the days left with the date in full ("12 days from now",
  "Thursday, 31 Dec 2026, 15:00 IST"), and the amount in figures and in
  words ("₹38,40,00,000", "thirty-eight crore forty lakh rupees"). The
  figure is in the serif at the section step and the rest follows it at the
  body step. It is the field's description, and it is said once in the status
  region when the field is left. A date with no time reads "time not set".
  "Due today" and a near date are in ink. A date already passed reads
  "Already passed" in `--alarm`, with the date and "The bid can still be
  created." beside it as any other; it does not stop the form, and its field
  is not marked wrong.
- **The value is typed as people say it:** "38.4 crore", "50 lakh" or
  "3,84,00,000". And as a tender notice writes it: ₹, Rs or INR in front, a
  full stop after the unit ("Cr.", "Lac.") and "/-" at the end. It is
  handled as text and never as a floating-point number
  (`newbid/bidValue.ts`). A crore goes to 7 decimal places and a lakh to 5,
  which is a paisa. Refused, each in its own sentence beside the field:
  commas that are not where an amount has them, anything finer than a paisa,
  more than 14 digits of rupees, and what is not an amount. It is sent with
  two decimals.
- **An amount is not refused while it is typed:** "3,84,0" is on its way to
  "3,84,00,000". Under the field is what was understood, whenever the text
  can be read. When it cannot, the line is kept, empty and as high as a
  figure's, so nothing under it moves; it is hidden from a screen reader and
  describes nothing. The refusal appears when the field is left or the form
  is sent, as the field's error. One that is showing stays as it is until
  the amount can be read or the field is left again.
- **A date or a value that cannot be read stops the form,** as a missing
  name does, and says so beside its field: a time with no date, a date half
  typed, a refused amount. Nothing is sent as something else or left out
  without a word. While a time is first typed in, the date it needs is asked
  for in ink under it; once the two are left, or the form is sent, it is the
  field's error. "Create bid" is always enabled (decision 29): a press shows
  every error and puts focus in the first field that has one.
- **A name or a client the api would refuse stops it too,** once the form is
  sent: "A bid's name can be up to 300 characters. This is 352.", the same for
  a client's name, or "Take out the tab or line break." What was typed
  or pasted is never cut (`newbid/bidName.ts`).
- **The tender documents** are held in the tab, checked as they are added
  (File lines, held files) and sent once the bid exists. Only a role that
  may add documents has this part. The button counts what will go: "Create
  bid", or "Create bid and send 3 documents".
- **"How it will look on Home"** is the bid's row, drawn by the row's own
  parts (`BidRowParts` in `home/BidRow.tsx`), so the two cannot drift apart;
  a test holds them equal. It is not a link and has no Tab stop. Until a name
  is typed, its place says "Bid name" in `--ink-3`.
- **Creating:** the bid is created, the files held at that moment are given
  to the upload store, and the bid's page opens in place of this one, so
  Back does not return to an empty form. Nothing is sent before the bid
  exists. While it is being created the six fields are read-only, so what
  they show is what was sent: read-only and not disabled, which keeps focus
  and the Tab order. Files can still be added and removed, and what goes is
  what is held when the bid exists.
- **Each try carries a key** (`newbid/attemptKeys.ts`, the api's
  `Idempotency-Key`): the same key while the details are the same, so a try
  whose answer was lost and a second press make one bid, and a new key once
  anything typed has changed.
- **When creating fails,** a notice above the buttons says what happened,
  what became of the person's work and what to do next: "TenderOS did not
  answer, so it is not known whether the bid was created. What you typed and
  the files you added are still here. Try again: the same details will not
  make a second bid." Nothing is cleared.
- **A role that may not create a bid** sees who can, from the server's table
  of roles, and no form: "Your role in Konark Infra Systems cannot start a
  bid. Only a bid manager or an admin can start a bid. Ask one of them to
  start it. Once it is created, it is on Home for you too."
- **The bid's own page** takes over from there (Bid page, next): it reads
  the bid's documents again as each of this tab's files ends, and holds
  "Start the run" until they are in and read.

**Bid page** (built, `routes/Bid.tsx`, the parts in `bid/`, at
`/tenders/:id`): the page every bid opens on. Six parts, in this order.

- **Which bid, and how long is left.** The name, then client, value and
  number in `--ink-2`, and "Edit details" for a person who may. At the right
  the days left, in `--alarm` on an open bid due within 3 IST days that is not
  signed off. "Deadline passed" is in
  `--ink` here, never in alarm: on this page it is the bid's own top line,
  not one row among many. A closed bid has how it ended there, and "Due" until
  the deadline has passed, because a bid can go in early. A due time always
  ends in "IST".
- **Whose move it is.** The large line, one sentence, the buttons, and under
  them who else can decide and since when. One or two people who can decide
  are in the line by name; three or more, the line is about the review, and
  the people are in the sentence. An open compliance review counts only the
  answers this person can give. Those that are closed to them are said beside
  it, and with none of their own left nothing is in the band: "Priya, two
  answers wait for somebody else."
- **What that rests on,** beside it: the tender's own sentence on a paper
  figure, or the bid's files, or the spend, or the sign-off's record, or each
  part of the pack against what was signed off.
- **The bid, start to finish:** eight steps in three groups. A step is done,
  now or later, and says so in words a screen reader has before its name;
  the dot repeats it. A step's name is a link once its page has something to
  show: from the moment it is now, and the team and pricing as soon as the
  run has checked them with compliance. Pricing is never a link for a role
  that may not see pricing. On a closed bid nothing comes later, so a step
  that was not done says that ("Not written."), and never what will happen.
- **Who did what:** the newest four entries of the bid's history, in one
  size, and the way to all of it (Full history).
- **Knowledge for this bid** and **How it links up.**

**The pack** is made and downloaded here once the bid is signed off, by a
role that may. The line says "Now send it in" for a pack that is ready or
not made yet, "Make the pack again" for one that is out of date, with the
reason, and "read these two again" for one whose parts changed after the
sign-off. TenderOS does not submit bids, and the page says so. One file in
the pack is for the team and must not be sent; the sentence names it.

**How a bid ends.** "Mark as submitted", "We won" and "We lost" are one press
with no question, because each can be put right from the same place: "Marked by
mistake? Change it" opens the choices under the buttons, with "Leave it" first.
The page then says how it ended, who said so and when, from the bid's history.
When the history does not have it, the page says less and never guesses. A run
that is still going on a closed bid is said in a notice, with "Cancel this run".

"Start the run" is held while this tab's files are on their way or still
being read: it stays enabled, says why beside it, and a press says it in the
status region (decision 29). A file that was not added does not hold it and
is listed beside it. Files from another tab or another person do not hold it
(KNOWN_LIMITATIONS.md).

"Start a new run" after a run that ended is held the same way while any
file is unread or could not be read.

The page follows the run's stream, and while TenderOS works it also asks by
itself, because progress sends no message. Either way it reads again at most
once in 5 seconds.
It says one thing in the status region when the large line changes, and
nothing for a count that moves. When a button leaves because of what the
person pressed, or while focus is on it, focus goes to the large line.

**At an open sign-off** everything the page says of what blocks it comes from
one place, the last readiness report: the large line, the sentence, "Start
with this one", the steps and "What they are deciding on" (`bid/signOffNow.ts`).
When the bid has changed since that report, the page claims nothing of it. It
says that the bid has changed, and whether a complete final check has seen the
bid as it is now, from the report's `final_check_current`. Until one has, it
reads the report again every 30 seconds. With no report to go by, it says what
blocked the sign-off "when it opened".

**After a save that undoes the final check** the page says so in a notice at
the top, with the way to the check. It is read out once, as the page opens,
and goes when a report counts the change, or on a reload.

A changed bid is shown once what its words rest on is read too: its history on
a closed bid, its pack on a signed-off one, the report at an open sign-off.
Until then the page keeps what it had, whole, with the pressed button at work.
Loading lines are only for a page that has shown nothing yet. A read made again
that fails takes nothing away either: what is there stays, and says that it may
be out of date.

Any other count from a review is what TenderOS found when that review opened,
and is worded that way. What a person did has their name and the day, and no
count.

**Edit details** (built, `routes/BidEdit.tsx`, at `/tenders/:id/edit`): New
bid's six fields on the left, drawn by the same parts (`bidform/`), and beside
them what is about to change. Narrow, it is one column in that order.

- **What is changing** is counted in words, and each change has its old value
  struck through and the new one in the serif, larger. A screen reader has
  "Was" and "Now" before them. A field that is refused is not counted: its
  error is beside it. A name stored before the rule for names is judged only
  once it is changed, and a date or a value that is only passed through is
  not read out.
- **What the change does** is said in a filled box with a title of its own:
  that the final check has to run again and blocks the sign-off until it has,
  or that the pack will differ from what was signed off. Only when it is so.
  It has no link: leaving the form would lose the change, and a check run
  before the save would not count it. The Bid page has the link, after.
- **Saving sends only what changed,** and reads the bid first. When somebody
  else has changed the same detail meanwhile, nothing is saved: both values
  are shown, with a button to keep theirs, and a second Save puts this
  person's in place. When the bid has moved on, so that the save would do
  something the form had not said, nothing is saved either: the new warning is
  shown and has the focus, and a second Save saves. Both can be so at once,
  and are then one stop.
- **"Finished with this bid?"** is under the form of an open bid. "We already
  sent it in" is one press, unless a run is going or something typed would be
  lost. "Withdraw the bid" always asks (Confirm). Either cancels a run that is
  going first, and says so before it does.
- **Leaving loses what was typed,** without asking, as New bid does.
- **A role that may not edit** sees who can, and no form.

**Full history** (built, `routes/BidHistory.tsx`, at `/tenders/:id/history`):
who did what on a bid, newest first, under India's days.

- **Large entries** are a review decided or sent back, the bid created,
  marked, withdrawn or opened again, and a run started, cancelled or stopped.
  Every other entry is at the lead step in the interface's face.
- **A person's mark is a circle with their initials,** TenderOS's a square
  with round corners. It is hidden from a screen reader: the sentence says who.
- **A sentence says only what the api's rows can bear out:** "several" where
  the number is not known, a day where the time is not, and nothing for the
  name of something that has been removed. `bid/historyWords.ts` has words for
  every kind of entry, and a new kind does not build without them.
- **"Show earlier"** adds the next ones, under the same day's heading when the
  day goes on, and says how many came and how far back they go. Focus stays on
  the button; when it goes with the last part, on that part's first entry.

**Documents** (built, `routes/Documents.tsx`, the parts in `documents/page/`, at
`/tenders/:id/documents`): what the client sent, what is ours, and what this
tender asks the bidder to send. It starts no run and decides no review. Under the
title, two columns that wrap: the files, and the list on paper.

- **The title says the first of these that is true:** a file could not be read or
  has no text in it; before a run has read the tender, files on their way, no
  documents, or none from the client; a file no run has read; a required paper is
  missing; one needs another look; nothing is left. Under it are what follows from
  that and the buttons for it. `documents/page/titleWords.ts` has every line. Once
  a run has read the tender, a file on its way changes neither the title nor its
  buttons.
- **A file is in the list of its kind,** wherever it was dropped. Its row has the
  file's block, its name, one word for how it stands, "Change", and its kind,
  pages, version, who and when. Where the row is 520px wide or more the details run
  under that word up to "Change". A person's name and a time never break inside
  (`Held.tsx`).
- **How it stands:** "Read" until a run has read the tender. After that "In the
  bid", "Partly in the bid", "Not in the bid yet", or for one of ours "Goes in the
  pack" or "Not in the pack yet". A pill only where somebody has to do something:
  alarm for "Could not be read" and "No text in it", slate for what a new run has
  to read.
- **One question at a time,** on the whole page. It opens where its button was,
  and opening another closes it. Focus goes to the safe answer, or to the choice
  that stands, and comes back to the button when it closes; to the row's "Change"
  if the button has gone, and to the title if that has too. "Replace it", "Remove
  it" and "Say what it is" each say what will follow on this bid before anything is
  sent.
- **An Excel file that is to take a file's place is asked about first,** when
  everyone can open the old one: "Does Rates.xlsx hold our prices?"
  (`PriceQuestion.tsx`, the one "Which file is it?" asks). For a file of ours each
  answer goes on to "Put Rates.xlsx in its place?". For one of the client's, "Yes"
  replaces nothing: the file goes in under "What is ours" as the price workbook,
  and both files are read out. A person who will not be able to open it reads so
  under "Yes".
- **A file sent from this page as the price workbook that the bid still has open**
  says "Everyone in Konark Infra Systems can open this file." in its row, in slate,
  over "Keep it to the pricing roles", which has the look of "Not the tender? Say
  what it is" (`KeepOffer.tsx`). It stays until it is pressed, the file is closed
  by somebody else, or the page is left. While "Which file is it?" has the same
  button, the row does not.
- **What this tender asks you to send:** each paper with a box, its name, how it
  stands and where the tender asks for it. Only required ones are counted, and only
  a required one that is missing is in alarm. "We have it" and "Change" ask "Which
  file is it?".
- **"Go through them"** opens the first paper that is missing. Each save opens the
  next, then those to look at again, and after the last focus goes to the title.
- **The lists keep still.** Each is put in order as the page opens: a file with a
  problem or a missing paper first. After that nothing moves while the person
  works, and what is new joins at the end.
- **A role that may only look** has the same words, who can do each thing, and no
  button.

**Requirements** (built, `routes/Requirements.tsx`, the parts in `requirements/`,
at `/tenders/:id/requirements`): what the tender asks of the bidder, each with the
page it came from, and the review that confirms them.

- **The title says the first of these that is true:** the bid is closed; TenderOS
  is reading the tender; nothing is taken out of it yet; the bid is signed off;
  the run has ended, and what came of the review; some need a look; the review
  waits for a yes; what came of it, while the run goes on. What TenderOS does now
  is said only of a run that is going: a run that ended keeps its last step.
- **The lead claims only what the rows prove.** That TenderOS took 38 out and
  checked each mandatory one is said of a list nobody has touched. After that it
  says how many there are. Once somebody has looked at every one, only the review
  waits for a yes, and the title and the lead say that. What a person must
  not miss is bold: two were taken as they stood, without a look, or 23 came from
  a file that was replaced.
- **The list keeps still.** Those that need a look come first, then the groups,
  then those set aside. The order is made as the page opens: a row that is settled
  stays where it was and says who settled it, under a chip too.
- **One row is open at a time.** Its page of the tender is on the screen once:
  beside the list, or in the row under 960px. Settling one that needed a look
  opens the next. "Set it aside" does not, because "Bring it back" stands in its
  place. In a row that opened by itself a press counts only after half a second,
  so a double click, or Enter twice, cannot settle one nobody has read.
- **Each thing is said once.** On a phone an open row leaves out "Confirmed by you"
  beside its words, because "Confirmed by you today." is the next line. Under "Set
  aside" one sentence says that TenderOS checks nothing against these, and a row
  there says only who and when.
- **A requirement with no compliance answer** has the slate pill "No compliance
  answer", unless it already has one for needing a look, and "Check its
  compliance" as a secondary button. Both are there only when a compliance review
  has opened on the latest run and the run will not check it next by itself: not
  while this review is open, or sent back on a run that is going.
- **What a save will do is said before it,** and only when it will: the compliance
  answer is asked again when the words change, and not for a space or a capital.
- **Before each change the requirement is read again,** when the page's copy is
  older than 10 seconds. When a colleague changed it, its file was replaced, or
  TenderOS has checked it since and now asks for a look, nothing is sent and what
  is new is shown. "Keep mine and save" sends only the fields
  this person touched.
- **While TenderOS reads,** the list of the last run stands there with no states
  and no buttons: until its check has come, a requirement would say "Not checked".
- **After the review the list stays** and can still be changed, until the bid is
  signed off or closed. Requirements the review was finished without a look at
  keep their state, and the lead counts them.
- **A list of more than 60 can be searched,** and "Jump to" goes to a section. The
  row with both stays at the top of the window, opaque and with no shadow, but not
  in a window 500px high or less. The list narrows from the first letter with no
  request, and no row opens by itself. The line under the box always has the same
  height.
- **The page never leaves a person lost.** Typing brings the first found under the
  row. Clearing goes back to where they were, or keeps the row they opened where it
  is on the screen. On a phone the keyboard covers the results, so at 760px wide
  and below the box goes to the top of the window when the first found would be
  under the keyboard.
- **When what has focus goes,** out of the open row or off its paper ("Try again" that
  worked, a button a colleague's change took away), focus goes to that row's own
  button and the page does not move. When the row has gone too, or it stood anywhere
  else, focus goes to the title and the page goes up to it (`bid/useFocusKept.ts`).
- **"Did TenderOS miss anything?"** stands under the list while the review waits:
  each file of the client's, a mark on each page a requirement came from, and in
  bold what gave none. "No requirement came from" is said only of a file that was
  read whole. A run of pages is named from 10 pages and a quarter of the file.
- **"Split it" and "Join it"** are on a row that needs no look, and their forms take
  the place of its buttons. Each part of a split opens with all of the words, five
  at most, so a person only deletes. A join opens with nothing chosen, because it
  deletes the other one: what will happen is said once one is chosen, with the code
  that goes and that it cannot be undone. The box then has both sentences, or one of
  them when they say the same. That two are joined is said only when the record of
  the one that stays shows it: a join, by this person, that the page had not seen.
- **What was split or joined stays open where it was,** and the next one that needs
  a look does not open, because the person wants to see what they made. A new part
  stands right under the first until the page is opened again.
- **A row in hand does not move** as its form is saved or left, "Change it" too,
  unless its head is over the window: then it comes to the top edge. Where a save
  opens the next one that needs a look, that one comes into view.
- **For half a second after one of these forms has gone, has changed under the hand
  or was refused, nothing in the list takes a press,** because a form that gets
  shorter brings the next row to where the hand is. The same after a press that
  moved the page: "Jump to", "See all", "Clear the search". As "Split it" or "Join
  it" opens, it is their own row. Each split and join is sent once, and a join that
  nobody meant cannot be sent by a double click.
- **A role that may only look** has the same list, states and paper, can search it
  and jump in it, reads who confirms them, and has no button that changes anything.

**Compliance** (built, `routes/Compliance.tsx`, the parts in `compliance/`, at
`/tenders/:id/compliance`): each requirement beside what the company can show for it,
and the review that confirms the answers. The order that keeps still, one open row,
the chips, the search, "Jump to", the half second, where focus goes and a role that
may only look are as on Requirements, from the same code (`requirementList/`).

- **Two sheets of paper answer the page's question.** "They ask" has the tender's
  words, with the line a requirement came from in the band. "You have" lies over its
  lower edge, 30px to the right, with the company's own. Under 960px both stand in the
  open row, over its buttons. With no proof the second is dashed and empty, "You have
  nothing yet", so a gap looks like a gap in both themes.
- **What is wrong with a proof stands before its words,** on a strip: it ran out,
  nobody has verified it, it was archived, it is not in the library any more. A file
  that was replaced, or a text that is no longer in its file, is said without the
  strip, because that proof still counts.
- **Where an answer and TenderOS's latest one rest on different proof,** the sheet has
  two parts, "Your answer rests on this" and "TenderOS now goes by this".
- **The title goes by what is left to do,** and the bold sentence under it by what it
  costs: "Three of the other four block the sign-off." "Met" here is met with proof
  that counts, so it can be fewer than on the Bid page. With nothing left to answer
  the page still says what blocks, and why.
- **The list goes by what an answer costs the bid:** those that need a person again,
  those not checked, those that block the sign-off, those that need a look and block
  nothing, those that wait for somebody else, then the met ones by the groups of the
  Requirements page. A row that is settled stays where it was, so a heading counts
  only those it is still true of.
- **An answer that is closed to the reader says so in the place of its reason.**
  TenderOS read a money paper for it, and their role cannot open that paper. The
  status, the papers' names and the tender's words stay. The sentence says what
  happened ("TenderOS read Audited accounts 2025-26 for this answer, and your role
  cannot open it.") and never that the answer is about money, which the page does not
  know. Under it stands who can answer, from the api's own list of roles. Nothing is
  in alarm: it is no failure.
- **Nobody is sent to an answer that is closed to them.** The title, the chip "Need
  you", the row that opens first and the one that opens next, "Confirm all" and the
  finish box go by what this person can answer, and say beside it how many wait for
  somebody else. "Block the sign-off" counts all of them, because all of them do. A
  button the api would refuse is not there. Somebody who can read such an answer is
  told who cannot, and so why a colleague left it.
- **The pills are for whoever has to act.** "Met" is a word with no pill, or 34 of them
  would be louder than the four that need a person. "Not met", "No proof" and "No
  valid proof" are in alarm. "Partly met", "Look again", "Ask the client" and "Not
  checked" are in slate: here the last two ask somebody to do something, and elsewhere
  in the app they only tell, with no hue (Status mapping).
- **In a row that needs a person the sentence is the news:** 19px in the serif, in
  `--ink`. In a met row it is small. A closed row has as many whole sentences as fit in
  180 characters, and is never cut beside a number or an amount.
- **What blocks is the api's word** (`blocks`). The page works it out in one place
  only, the form, for an answer that is not saved yet (`compliance/consequence.ts`),
  and `consequenceCases.json` holds that to the api from both sides.
- **The consequence stands over the buttons,** and a button names what it confirms:
  "Confirm it is not met", "Keep my answer, met". The bold one is the act that settles
  the row. Where two acts are offered, it is the one that leaves nothing blocking.
  Where a proof is missing or does not count, it is the way to one.
- **The buttons never change places as the proof arrives,** only which one is bold.
- **"Change the answer"** opens in the place of the buttons: the five answers, with
  TenderOS's own marked, a reason, and what the picked one would mean for the
  sign-off, before it is saved. "Met" without proof that counts says that it still
  blocks. When TenderOS's own is picked, no reason is asked. What stands under the
  reason is as large as the rest of the form (15px), not a field's small help.
- **Where TenderOS and a person say different things** both are on the page, with the
  name and the day. When a check comes to say the same as the person did, both acts
  are still there, because the proof behind the two can differ.
- **"Confirm all" confirms what the person saw:** the met ones that need nobody, as they
  were when the question opened. A read that comes meanwhile takes some out and adds
  none. What was left out is named with its reason, in plain words and not in alarm:
  it is what came of it, and no failure. When some are closed to this person the
  button has both numbers, "Confirm 31 of these 33".
- **"What to ask the client"** has the question on `--sunk`, and copies it. When the
  browser refuses, the words are selected instead. TenderOS sends nothing to anybody,
  and nothing here sounds as if it did.
- **"Add the proof" goes to the library,** and Back comes to the same row, open and with
  focus. The dashed sheet says what the library takes today, and what to do with a
  proof it does not.
- **When another answer is there than the one that was pressed,** it is shown, what
  happened stands over the buttons, and nothing is sent again by itself. A form stays
  with what was typed.

Today's screens keep their patterns until rebuilt:

- **Register tables** (findings, talent): status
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

## Do's and Don'ts

### Do:
- **Do** read tokens by name in component CSS; raw values live in
  `tokens.css` only.
- **Do** put a label beside every colour, fill and bar.
- **Do** set `font-variant-numeric: tabular-nums` on every number column.
- **Do** keep real `<table>`, `<section>` and heading-then-sibling
  structure; the end-to-end specs depend on it.
- **Do** show money through the shared INR formatter only.
- **Do** write by Words below. The canvas's own copy is a good guide to tone,
  short, plain and specific, but where the two differ, Words holds.

### Don't:
- **Don't** use a theme colour on paper, or put TenderOS's own text on
  paper.
- **Don't** use Newsreader for anything but a title or a document's words, or
  under 400.
- **Don't** emphasise a word to make a sentence look better (Emphasis).
- **Don't** do what a template does (Not the template), or use its words
  (Words).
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
  grounds in both themes. The tightest pair is `--ink-3`: 4.92 on `--bg` in
  light, 4.89 on `--sunk` in dark.
- **Buttons (measured):** `--on-ink` on `--ink` 16.34 / 16.01, on
  `--amber` 5.87 / 8.18, on `--alarm` 6.24 / 6.82 (light / dark).
- **Pills (measured):** each meaning colour on its own soft fill, over each
  ground. The tightest is the alarm pill over `--sunk` in dark (4.57) and
  the amber pill over `--bg` in light (4.61, the reason light `--amber-soft`
  is 10%, not 17%).
- **Paper (measured):** `--paper-ink` 15.80, `--paper-ink-2` 11.97,
  `--paper-2` 5.66; the paper constants 6.26 to 6.64.
- **Lines and shapes (measured):** the meaning colours and `--ink-3` pass
  3:1 on every ground; `--control-border` 3.14 to 3.45; `--alarm-fill`
  3.09 or more. The amber and slate fills in light do not, and are held by
  The Label Beside Rule. So the Bid page's dot for the step that is now, in
  `--amber-fill` (2.31 on the light ground), never says it alone: the step's
  words are in `--ink` at 600, and before its name a screen reader has
  "Now: ", as every step has "Done: " or "Later: ".
- **Focus ring:** 2px solid `--amber`, 2px offset, on `:focus-visible`
  only (4.97 or more on every ground, measured). Checkbox and radio ticks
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
  `--dur-panel` 240ms; ease-out only; no page-load sequences in the app. The
  landing page has one: its heading's band (Emphasis). **One exception in the
  app:** the sign-in letter moves. Its price is covered over 360ms, the stamp
  lands in 160ms, and once the password is accepted the name is signed, the
  seal lands and the letter leaves, 1.9 seconds in all and never 2.3 (Screen
  patterns). Two of its curves are not ease-out: the name is written on one
  that starts and ends slowly, as a hand does, and the letter speeds up as it
  leaves, the one ease-in, because it is going out of the window and not
  arriving in it. It follows something the person did, holds back nothing,
  ends at a key or a click, and is not shown at all under `reduce`.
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
  under it hidden. A state that is only about size may be checked in light
  alone, with its reason (`onlyLight`); `screens.test.ts` lists them, and there
  is one, 300 requirements. An exception covers one finding on one state,
  with a reason and the date it was approved. `motion.test.ts` checks the
  stylesheets for motion outside the media query. Live regions are not
  checked by these. On a screen, axe asks for targets of 24px, not our 44;
  and it checks only that a name contains the visible label, not that it
  equals it.

## Words

For everything a person reads, in the app and on the landing page.

- **A heading says what is here or what happened.** "The six mandatory
  criteria in this tender, and the page each is on", not a promise. The line
  under it adds something; it does not say the heading again.
- **Whole sentences.** No clipped pairs ("Approved. Carrying on."), no three
  short ones in a row for effect, no "not only this, but that".
- **A number is shown only if it comes from data.** On the landing page the
  data is made up, the footer says so, and a count in the text is read from
  the same list the page draws.
- **A button says what it does,** and the same one is not on a page twice.
- **A person signs in and signs out.** Not "log in", "login" or "log out",
  anywhere a person reads. The two pages are "Sign in" and "Create your
  organisation".
- **A middle dot stands between separate facts** on one line of details, such
  as a file, a page and a date ("R-012 · p. 67"). Inside a sentence it is a
  comma or two sentences.

**Words that are not used:** real, actually, quietly, worth, named, seamless,
unlock, powerful, effortless, leverage, streamline, elevate. They add weight
and no fact. A tender's own words are left as they are ("net worth", "all
subcontractors shall be named"), because they are quoted.

**Not "AI-powered", and no model's name as a claim.** "AI-powered",
"AI-verified" and "Powered by Gemini" say nothing about what the product
does. Two things are allowed:

- saying what a run is waiting for ("Waiting on the AI provider");
- **the stack, beside the source.** The landing page's "Built with LangGraph,
  Gemini, PostgreSQL and Neo4j." stands under "See the code on GitHub", as a
  plain line for a reader who opens the code. It is stated once, there.

`notTheTemplate.test.ts` finds the words, the claims and the model names, with
each exception listed by its file and phrase, the stack line among them. It
cannot see a slogan, a clipped pair, a number from nowhere, a repeated heading
or a dot inside a sentence. A person reads for those.

### Copy rules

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
  - **Amounts in words,** in full, where an amount is read back as it is
    typed: `rupeesInWords` in `apps/web/src/format/inrWords.ts`. "thirty-eight
    crore forty lakh rupees", "one rupee and fifty paise", "zero rupees". In
    lower case, with crore, lakh and thousand as people count them, by
    whole-number arithmetic on the decimal string, up to the api's 14 digits.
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
  - `formatDueInFull`, a due date read back as it is typed: `Thursday, 31 Dec
    2026, 15:00 IST`, always with the weekday, the year and IST, or
    `Thursday, 31 Dec 2026, time not set`.
  - `formatDaysLeft`, beside a due date: `18 days`, `1 day`, `due today`,
    `deadline passed`, counted in IST calendar days. On the day itself it
    turns to `deadline passed` when the due time comes, or when the day ends
    if no time was set. Never `overdue`: TenderOS cannot know whether the bid
    went in outside it.
  - `formatDayOf`, the IST day of an instant with no time: `30 Nov`, with
    the year when it is not the current year in IST.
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
- No orchestrated page-load animation, no decorative motion. The sign-in
  letter is the one thing that moves (Accessibility).
- No name taken from an email address, for a person or an organisation.
- No "Forgot password?" link while there is no way to reset one.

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
  screen by Colors and by Elevation and shape above, which keeps shadows for
  what lies over the page. The Three Signals Rule
  (hue, icon and label) holds for today's status badge; on a rebuilt screen
  The Label Beside Rule replaces it, and a pill has no icon. The One Serif
  Rule (one Newsreader line per screen) is replaced by The Serif Rule. A
  comment
  citing "Restyle batches", a batch number or the previous system refers to
  History.

- **Headings in a colour.** The old trace drawer has a label in slate, and the
  graph's contradictions one in alarm: each is the state of what is under it.
  A rebuilt screen says the state in a pill and keeps the heading in ink.

## Decisions

Decisions 1 to 9 were made for the previous system (History). Those still
in force are restated here with their numbers, because code cites them.

1. **Fonts (in force):** self-hosted woff2 under `apps/web/public/`, OFL;
   no runtime request to a font host, no font package.
2. *Dark only.* Replaced by decision 10.
3. *Amber is never a state.* Replaced by decision 10: amber now means met.
4. **Newsreader for page titles and empty states (in force),** at the steps
   and weights of decision 31, and for the other titles too.
5. **INR (in force, reworded for the canvas):** one shared formatter on
   `Intl.NumberFormat('en-IN')`, with `words` (`₹1.2 crore`) for sentences,
   facts and cards and `figures` (`₹1,20,00,000`) for table columns. The
   `Cr` and `L` abbreviations are gone. Amounts stay decimal strings until
   they are shown; no new dependency.
6. **Gates (in force):** `rejected` is Failed and `changes_requested` is
   Blocked, mirroring the run's own coarse mapping, so a gate never
   disagrees with its run.
7. **Workflow nav (in force on the bid pages not yet rebuilt):** a
   horizontal tab strip under the header, scrolling at 390px. Its first
   link, "The bid", goes to the Bid page. The rebuilt pages of a bid have no
   strip. The Bid page links to each step from its start-to-finish line;
   Documents, Edit details and the full history have an arrow and the bid's
   name above their title. The strip's "Documents" link stays on the pages not yet
   rebuilt, and leads to a page without one.
8. **Money inside backend prose (in force):** only structured amounts are
   formatted; an amount the backend wrote into a sentence stays as written,
   and this file says so rather than hide it.
9. **Bid list status (replaced):** the old bid list showed no Status
   column, because nothing wrote the stored status. A person now sets it,
   and Home and Bids use it only to tell an open bid from a closed one: a
   closed bid's pill says Submitted, Won, Lost or Withdrawn. Where a bid is
   comes from its run and its reviews (KNOWN_LIMITATIONS.md).
10. **Paper trail replaces the previous system:** light and dark, following
    the system setting; amber, slate and alarm carry meaning, each with its
    label beside it.
11. **A theme choice per browser,** applied before the page draws by
    `public/theme-boot.js`, a file because the Content Security Policy
    forbids inline script. The account menu's theme control writes it.
12. **The focus ring and ticks use `--amber`,** not the amber fill, which
    measures 2.31 to 2.87 on the light grounds.
13. **`--control-border` marks fields, selects, checkboxes and radios.**
    The canvas's hairline measures 1.3 to 1.5, so a field would be marked
    by a line almost nobody can see.
14. **Light `--amber-soft` is 10%,** not the canvas's 17%: at 17% an amber
    pill on the page measures 4.37. The amber text colour is
    unchanged.
15. **The fills stay as drawn,** held by The Label Beside Rule, rather
    than darkened to pass alone.
16. **Paper has its own colour constants,** and a theme colour is never
    used on paper.
17. **`--surface` means a card and `--bg` the page,** as on the canvas;
    the old page-ground uses were renamed in place, so no name means two
    things.
18. *Five display steps* (52, 48, 40, 28 and 23px). Replaced by decision 31.
19. **Transition names keep old screens working** while screens are rebuilt
    one at a time, and are removed with the last one.
20. **One variable file per subset,** as Google serves them, keeping
    Newsreader's optical-size axis. The first page a browser opens fetches
    132,000 bytes instead of the 58,212 of the weight-300 file it replaces.
21. **The Noto families are in the serif stack too,** after Newsreader, so a
    Hindi or Tamil title or quotation gets Noto, not a system face. Their
    rules claim 300 to 600, which titles at weight 300 needed until decision
    31.
22. **Every time is IST, for every viewer.** A deadline is an IST time, so
    two people reading one screen must read the same hour. A viewer whose
    browser is in another zone sees "IST" after the time. Days left count
    IST calendar days, so the number changes at midnight in India.
23. **What a colour means decides a status's colour,** not how the status
    was grouped before: no proof, a major finding, a bid that is not
    ready and a person removed from the roster are alarm, because each is
    something wrong, not something unfinished. "Ask the client" has no
    hue. The compliance answers read Met, Partly met, Not met, No proof, Ask the
    client and Not checked, on every page.
24. **A confirm is a group, not an alert dialog** as the canvas marks it. An
    alert dialog tells a screen reader that the rest of the page is out of
    reach, and here it is not.
25. **No slanted letters.** Text in a face with no italic stays upright, by
    one line for the whole app, so no later use has to remember it. Since
    decision 31 that is every face.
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
31. **The look of a template is out,** in the app and on the landing page. A
    large thin serif with one amber italic word, soft shadows, glows and small
    labels above headings are what a generated page looks like, so they said
    the opposite of what this product is for. **The tell was the thin,
    oversized serif with an italic word, not the serif.** With every title in
    Archivo the pages were plain and belonged to no product in particular, and
    nothing in them said that a bid is a document. So titles are Newsreader at
    400, 500 at the smallest step, upright, in one colour and smaller than
    before. Emphasis is kept for what means something. The light page is a
    warmer cream with no grain or light on it. This replaces the canvas's thin
    titles, its italic word and its card shadow, decision 18, and the rule
    that the landing page kept the type and words of its first version. The
    canvas still holds for layout and behaviour. The cost is a canvas that no
    longer shows the type that is built, and 132,000 bytes of Newsreader on
    the first page.
32. **The sign-in page shows a letter of bid, and it is the one place with
    exceptions to the rules.** A person signs in to send a bid under their
    own name, so the page shows that letter, with their organisation and
    their name on it, and signs it when the password is accepted. It is a
    picture of a real object, and it is drawn as one: on paper though the
    words are TenderOS's (The Paper Rule), with one shadow under the sheet
    (Elevation and shape), a signature in a handwriting face (Typography), a
    seal in the violet an office seal has (Paper), a refusal and the seal's
    ring stamped in capitals, and motion as it is signed, with the one
    ease-in as the letter leaves (Accessibility). Each exception is
    written where its rule is, and holds for the letter alone. What the
    prototype had and the build does not: a title larger than 32px, a letter
    that tilts with the pointer, a seal and a stamp that overshoot as they
    land, and text under 12px. The cost is 18,812 bytes for the signature's
    face, fetched only when a person starts on the form or sends it, 86,608
    for the ₹ on a wide window, and 1.9 seconds that a key or a click ends.
33. **New bid reads a date and an amount back in the title face, in ink but
    for a date already passed.**
    The serif is for titles and for one figure, a bid's days left in its row
    (The serif). On New bid the days left and the amount are that kind of
    figure: what a person checks before the button, because a slip in either
    costs the bid. So they take the section step in Newsreader, and the
    name's field takes the serif as the title it is. A date two days off, or
    one due today, is read back in ink and not in alarm: the page is
    repeating what was typed, not giving the bid's state. "Already passed"
    alone is in `--alarm`. On Home a passed deadline is quiet, because the
    bid may have gone in elsewhere; here it is a date just typed, and one
    behind today is more often last year's or the wrong month than meant.
    It still does not stop the form and its field is not marked wrong: a bid
    can be recorded after its deadline. The cost is two more rules that may
    use the serif, each listed in `notTheTemplate.test.ts`.
34. **A win is in the band, for everybody.** The band means "this needs you",
    and a win asks nothing, so it is an exception and is written as one (What
    matters looks it, rule 4). Won is the news the whole product is for, and
    a page that said it as quietly as "withdrawn" would be wrong. A lost bid
    has no mark and no colour. The cost is that the band no longer always
    means a task: on a closed bid it never does.

## History

The previous system was "The Custody Ledger": dark only, taken from the
landing page's warm near-black, its ink ramp, its amber and its two
typefaces, and applied to the existing screens in a restyle. It was
replaced by "Paper trail", drawn on a design canvas: light and dark,
following the system setting, with the screens themselves redesigned. The
earlier text, including the restyle's batches and decisions 1 to 9 as
first written, can be read in this file at commit `a9b4186`.

"Paper trail" itself first had thin serif titles with an amber italic word and
cards on a shadow. Decision 31 took them out; the text before it is in this
file at commit `f084667`.

The Compliance page was a register table until 2026-12-31, with a status box and
"Approve" in each row and an "Approved" column of its own. "No proof", "Ask the
client" and "Not checked" were "No evidence", "Clarification needed" and "Not
reviewed" until then.
