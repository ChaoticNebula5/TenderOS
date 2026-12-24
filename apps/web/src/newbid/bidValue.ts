// A bid's estimated value as a person types it on New bid, read into the text
// the api takes (DESIGN.md, Copy rules: amounts in words).
//
// It is text from the first character to the last. A value is numeric(16,2) on
// the server, and at the top of that range a JavaScript number is a paisa out,
// so nothing here is ever a number: "38.4 crore" becomes "384000000.00" by
// moving the decimal point 7 places along the text itself.
//
// What it takes: digits, commas where an amount has them, a decimal part, and
// then nothing, or crore, crores, cr, lakh, lakhs, lac or lacs. And what a
// tender notice puts round an amount, since one is often pasted from there: a
// rupee sign, "Rs" or "INR" in front, a full stop after the unit ("Cr.",
// "Lac.") and "/-" at the end ("Rs. 3,84,00,000/-").
//
// What it refuses, each with its own sentence and never by rounding: commas in
// the wrong places, anything finer than a paisa, and more digits than the api
// holds.

export type BidValue =
  // Nothing typed: the bid has no value, which is allowed.
  | { kind: "none" }
  // The text the api takes, always with two decimals.
  | { kind: "read"; sent: string }
  | { kind: "refused"; reason: string };

export const VALUE_EXAMPLES = "38.4 crore, 50 lakh or 3,84,00,000";
export const WRITE_IT_LIKE = `Write it like ${VALUE_EXAMPLES}.`;

export const NOT_AN_AMOUNT = `TenderOS could not read this as an amount. ${WRITE_IT_LIKE}`;
export const COMMAS_MISPLACED =
  "The commas are not where an amount has them. Write it like 3,84,00,000, or leave the commas out.";
export const FINER_THAN_A_PAISA =
  "This is finer than a paisa. A crore goes to 7 decimal places, a lakh to 5 and a rupee to 2.";
export const TOO_MANY_DIGITS =
  "This is more than TenderOS can hold. A value has at most 14 digits before the decimal point.";

// The api's own limit (ESTIMATED_VALUE_PATTERN in its schema): 14 digits of
// rupees and 2 of paise.
const MOST_RUPEE_DIGITS = 14;
const PAISE_DIGITS = 2;

// How far each unit moves the decimal point. A Map, not an object: an object
// would answer for "constructor" too, and that is not a unit.
const PLACES: ReadonlyMap<string, number> = new Map([
  ["crore", 7],
  ["crores", 7],
  ["cr", 7],
  ["lakh", 5],
  ["lakhs", 5],
  ["lac", 5],
  ["lacs", 5],
]);

// 1: the digits before the point, commas and all. 2: the digits after it.
// 3: the unit. A digit is needed on both sides of a point, so "5." and
// "38. crore" are not amounts: a full stop is taken only after a unit.
const AMOUNT = /^(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*)(?:\.([0-9]+))?\s*(?:([a-z]+)\.?)?\s*(?:\/-)?$/i;

// Commas the Indian way (3,84,00,000) or in threes (384,000,000). Either way
// they change nothing about the amount; they are only checked.
const INDIAN_COMMAS = /^[0-9]{1,2}(,[0-9]{2})*,[0-9]{3}$/;
const COMMAS_IN_THREES = /^[0-9]{1,3}(,[0-9]{3})+$/;

export function readBidValue(typed: string): BidValue {
  const text = typed.trim();
  if (text === "") return { kind: "none" };

  const match = AMOUNT.exec(text);
  if (!match) return { kind: "refused", reason: NOT_AN_AMOUNT };
  const [, grouped, decimals = "", unit = ""] = match;

  const places = unit === "" ? 0 : PLACES.get(unit.toLowerCase());
  if (places === undefined) return { kind: "refused", reason: NOT_AN_AMOUNT };

  if (grouped.includes(",") && !INDIAN_COMMAS.test(grouped) && !COMMAS_IN_THREES.test(grouped)) {
    return { kind: "refused", reason: COMMAS_MISPLACED };
  }

  // The point moves right by `places`: that many decimals join the rupees,
  // with zeros where the person wrote fewer.
  const padded = decimals.padEnd(places, "0");
  const rupees = (grouped.replaceAll(",", "") + padded.slice(0, places)).replace(
    /^0+(?=[0-9])/,
    "",
  );
  // A zero at the end says nothing ("1.500 lakh" is 1,50,000), so it is not
  // counted as finer than a paisa.
  const paise = padded.slice(places).replace(/0+$/, "");

  if (paise.length > PAISE_DIGITS) return { kind: "refused", reason: FINER_THAN_A_PAISA };
  if (rupees.length > MOST_RUPEE_DIGITS) return { kind: "refused", reason: TOO_MANY_DIGITS };

  return { kind: "read", sent: `${rupees}.${paise.padEnd(PAISE_DIGITS, "0")}` };
}
