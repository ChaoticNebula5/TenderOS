import { initials } from "../format/initials";

// The words on the letter's seal: the organisation's name round the ring, in
// capitals as an office seal has it, and its initials in the middle. A short
// name goes round again and again, and one that does not fit once is cut at a
// whole word. The whole name is always in the letterhead.
//
// The ring holds about this many capitals at 12px, the smallest text there is
// (Seal.tsx draws it, Letter.css sizes it).
const ROOM = 36;
const GAP = " • ";

// Hindi, Bengali and Punjabi letters hang from one line that runs along the
// word. On a curve each letter turns on its own and the line breaks, so a name
// in one of them leaves the ring plain.
const HANGS_FROM_A_LINE = /[\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}]/u;

// What the law has a company's name end in: "Private Limited", "Pvt. Ltd.",
// "(P) Ltd.", "Limited", "Ltd." and "LLP". It says what kind of company this
// is and not which, so the initials never count it, and it is the first thing
// a name too long for the ring gives up. Only as the last words, after others.
const COMPANY_FORM = /[\s,]+(?:(?:(?:private|pvt\.?|\(p\))\s*)?(?:limited|ltd\.?)|llp\.?)$/iu;

const withoutCompanyForm = (name: string) => name.replace(COMPANY_FORM, "");

const lengthOf = (text: string) => [...text].length;

/** The ring's words, or null for a plain ring. */
export function sealRing(organisation: string): string | null {
  if (HANGS_FROM_A_LINE.test(organisation)) return null;
  const most = ROOM - GAP.length;
  const whole = organisation.trim().toUpperCase();
  const once = (lengthOf(whole) <= most ? whole : cut(withoutCompanyForm(whole), most)) + GAP;
  return once.repeat(Math.max(1, Math.floor(ROOM / lengthOf(once))));
}

/** The letters in the middle: two, or one for a script whose letters join. */
export function sealInitials(organisation: string): string {
  return initials(withoutCompanyForm(organisation.trim()));
}

function cut(name: string, most: number): string {
  const letters = [...name];
  if (letters.length <= most) return name;
  // The ellipsis takes the place of the space after the last whole word, or of
  // the last letter when there is no word to end at.
  const kept = letters.slice(0, most).join("");
  const wordEnd = kept.lastIndexOf(" ");
  const whole = wordEnd > 0 ? kept.slice(0, wordEnd) : letters.slice(0, most - 1).join("");
  return `${whole.replace(/[\s,;:&-]+$/, "")}…`;
}
