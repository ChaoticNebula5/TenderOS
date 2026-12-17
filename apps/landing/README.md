# TenderOS landing page

The public landing page for TenderOS. Six chapters of text scroll over one fixed "world" of real
HTML documents (tender pages, evidence files, bid drafts) that rearrange per chapter: a turning
sphere, a helix, an eligibility board, an evidence wall with a traced thread, a change-impact graph
and a submission stack you can throw pages from.

It is a port of `reference/tenderos-v3.html`, a working single-file version of the page. That file
is the specification for layout, copy, motion and interaction, but no longer for colour or for the
header's theme button: its light theme, its dark default and the button's word were replaced (see
"Theme").

## Run, build, check

```
npm install
npm run dev          # Vite dev server
npm run build        # type-check, then production build to dist/
npm run preview      # serve dist/ (use this for any performance measurement)
npm run lint
npm run typecheck
npm test             # unit tests: the colours and their contrast, the theme's rules
npm run test:e2e     # browser tests against a fresh production build
```

The browser tests need Playwright's Chromium once (`npx playwright install chromium`) and port 4173
free. They run axe in every chapter, in both themes at 1440 and 380 px; measure the contrast of all
text against the pixels really drawn behind it, which axe cannot decide here because the document
world lies behind every text; and check the keyboard's focus ring, reduced motion, the theme and the
page's Content Security Policy.

The page takes its fonts from Google, and so do the browser tests. If Google's font hosts are slow
or unreachable the run fails and says so, instead of judging a page drawn in a fallback font.

The page was first built in phases, each verified with a scripted browser harness; the method and
results are in `docs/landing-v3-v1-report.md` to `docs/landing-v3-v6-report.md`.

## Theme

The page follows the system's light or dark setting. The header's button switches to the other theme
and stores that choice in the browser under `tenderos.theme`, the key the web app uses. A browser
shares storage only within one origin, so one choice serves both only if they are served from the
same one. `public/theme-boot.js` applies a stored choice before the first paint; it is a copy of the
web app's file.

The button is an icon: a moon in light, a sun in dark. Its accessible name says what it does ("Switch
to dark theme"). It stands outside the header's `<nav>`, because it is not a link. `src/world/theme.ts`
holds both drawings and keeps the icon and the name in step.

Light takes its colours from the web app's tokens (`apps/web/src/styles/tokens.css`). Dark is this
page's own palette. `src/styles/tokens.test.ts` fails if light drifts from the app. The documents
are paper, in the same colours in both themes.

## Hosting

Nothing in this repository serves the page yet. Whatever does must send this Content Security
Policy, which `npm run preview` sends and the browser tests run under (`vite.config.ts`):

```
default-src 'self'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'
```

## Comparing with the reference

Serve the reference next to the app and open both at the same size and scroll position:

```
cd reference && python -m http.server 4180   # http://localhost:4180/tenderos-v3.html
npm run preview                               # http://localhost:4173/
```

Both pages take their motion from `requestAnimationFrame` timestamps, so for a pixel comparison
drive both with the same actions at the same frame numbers (or emulate reduced motion, which removes
the sphere's spin). The V6 report describes the harness that does this.

## Architecture rules

From `docs/landing-v3-rebuild.md`. Breaking any of them brings the lag back.

1. All text is DOM. Nothing that must be read is drawn into a canvas or texture.
2. One `requestAnimationFrame` loop drives the whole world. It advances by elapsed seconds, clamped
   at 0.05. A reduced-motion path snaps instead of animating.
3. React renders the document DOM once. The loop mutates refs and writes styles directly. No
   per-frame `setState`, no per-frame re-render; zero commits while the page idles.
4. Every document is three nested layers: wrapper `.cw` (translate, rotate, a fine scale of a few
   percent), inner `.sc` (coarse scale quantized with `QSTEP = 24`), page `.card` (never scaled).
5. Final on-screen scale is capped at 1; a document being read lands exactly on scale 1.
6. Nothing inside a document animates a paint property. State rings switch instantly; glows are
   separate layers that fade by opacity.
7. No per-frame writes to root CSS custom properties. The atmosphere layer moves by transform.
8. Write only what changed: transform, opacity, z-index, label and SVG path strings are cached.
9. Read layout (`getBoundingClientRect`) once at the start of a frame, before any writes.
10. No `mix-blend-mode` or `backdrop-filter` over the world. Grain lives in the page background.
11. Framing is computed from geometry and the live aspect, never hand-tuned distances.
12. All money in INR, Indian context throughout, no em dashes in any copy.

## Where things are

The module map is in `docs/landing-v3-v0-report.md`, section 4. In short: `src/data` holds the
copy and data, `src/documents` the document templates, `src/world` the engine (store, arrangements,
layout, labels, wires, thread, manipulation, frame loop), `src/chapters` and `src/components` the
React markup, `src/styles` the reference CSS split by section. Outbound link destinations are in
`src/data/links.ts`.

## Known limitations

- The four outbound buttons point at in-page anchors from the reference (`src/data/links.ts`);
  real destinations are not chosen yet.
- The 0.45 s theme fade (kept from the reference) restyles the whole page on every frame because
  `body` transitions the inherited text colour. At device pixel ratio 2 the longest task per fade
  measured 13.4 to 19.4 ms (median 16.5), against 11.7 to 18.2 ms (median 15.3) on the reference, so
  both cross 16 ms at times. If it stutters on a real device, the documented fix is to fade only
  `body`'s background colour and let text colour switch at once. Details in the V6 report.
- Every text colour meets WCAG AA. Some lines stay under 3:1 (the documents' state rings, wires where
  they cross paper, hairlines and button outlines, the empty tick box): each has its meaning in text
  beside it. `src/styles/tokens.test.ts` lists them, each with a floor.
- Tabbing down to a control scrolls it only just into view, so the window's edge can cut the lowest
  5 px of its focus ring (Reset at 1440 x 900).
- On a phone, unpinned chapters let the text column scroll over the bottom edge of the world.
- Left and right safe-area insets are not handled (landscape notches); the top inset is.
- Safe areas and touch were verified by emulation only, not on a real device.
