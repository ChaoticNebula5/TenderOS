// The face a name is signed in on the letter: Mrs Saint Delafield
// (styles/tokens.css). It is used for that one line, for about a second, so
// nothing may wait for it:
//
// - it is not preloaded, and no text on the page uses it before the signature
//   does, so the browser does not fetch it with the page;
// - it is asked for when a person starts on the form, and again when they send
//   it, and only where a letter can be signed (SignInScreen.tsx);
// - if it has not come by then, the name is written upright (Letter.css). The
//   letter never waits, and never changes face halfway.

const FACE = '48px "Mrs Saint Delafield"';

// What the file holds: ASCII, and the letters of Latin-1. It has no Devanagari
// or Tamil, and none of the marked letters used to write Indian names in Latin
// script (ā, ṇ, ś). A name with any other character is written upright as a
// whole, never half in one face and half in another.
const CAN_WRITE = /^[\x20-\x7e\u00c0-\u00ff\u2018\u2019]+$/;

export function askForSignatureFont(): void {
  // Missing in jsdom. A failed fetch leaves the name upright.
  document.fonts?.load(FACE).catch(() => {});
}

export function canSignInScript(name: string): boolean {
  return CAN_WRITE.test(name) && (document.fonts?.check(FACE) ?? false);
}
