// The overview's highlight: the band over "against its source" draws in once, and as it
// ends the same band appears on the cited line of one document (frame.ts, desired()). So
// the motion shows what the sentence says. The band moves by a CSS transition of its own,
// outside the world; the document changes once, at once (rule 6).

import { motion } from "./math";
import { els, input } from "./store";

/** Milliseconds the documents are left alone once the fonts are on them. */
const SETTLE = 600;

/** Draws the band once for this page load. Scrolling away and back does nothing. */
export function drawHighlight(signal: AbortSignal) {
  const band = els.cited;
  if (!band) return;
  band.addEventListener("transitionend", () => (input.cited = true), { signal });
  document.fonts.ready.then(() => {
    const timer = setTimeout(() => {
      band.classList.add("drawn");
      // With reduced motion the band was there from the start, so nothing ends.
      if (motion.reduced) input.cited = true;
    }, SETTLE);
    if (signal.aborted) clearTimeout(timer);
    signal.addEventListener("abort", () => clearTimeout(timer));
  });
}
