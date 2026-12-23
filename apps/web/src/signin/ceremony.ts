// The moment after an accepted sign-in: the letter is signed and sealed, then
// leaves, while the page asked for loads under it (SignInScreens.tsx).

// From the layer being marked as leaving, a moment before the address changes
// (SignInScreen.tsx), to the last of the letter. The stylesheets hold
// the steps inside it: the signature from 0.1 to 0.8s and the seal to 0.95s
// (Letter.css); then the letter goes up from 1.32 to 1.68s, the form goes from
// 1.46 to 1.66s, and the ground from 1.68s to this (SignInScreen.css).
export const CEREMONY_MS = 1900;

// Only where there is a letter to see, which is from DESIGN.md's 760px up
// (SignInScreen.css), and for a person who has not asked for less motion.
// Everyone else goes straight to the page.
const LETTER_CAN_MOVE = "(min-width: 760px) and (prefers-reduced-motion: no-preference)";

export function letterCanBeSigned(): boolean {
  // Missing in jsdom.
  return window.matchMedia?.(LETTER_CAN_MOVE).matches ?? false;
}
