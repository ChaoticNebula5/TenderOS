// The one INR formatter (DESIGN.md Copy rules, decision 5). Every money
// value on screen goes through formatInr; nothing else in src formats rupees.
//
// Two modes, named for what they show:
// - "words": for sentences, facts and cards. "₹96 crore", "₹1.2 crore",
//   "₹42 lakh": at most two decimals, trailing zeros dropped. Below one lakh
//   it is the full figure.
// - "figures": for table columns, where amounts are compared. The whole
//   amount with Indian digit grouping, "₹1,20,00,000", with paise only when
//   the amount is not whole.
//
// The value is the API's decimal string ("1500000.00"), never a number. A
// bid's estimated value is numeric(16,2), and at the top of that range the
// amount in paise passes 2^53, so a float would show the wrong paise. The
// digits are read into a BigInt count of paise and every step after that is
// whole-number arithmetic.
//
// null, undefined and anything that is not plain digits return "-", the
// placeholder the screens use for a missing value.

export type InrMode = "words" | "figures";

const PLACEHOLDER = "-";

// What the API writes: digits, an optional minus, an optional decimal part.
// Never an exponent (the server's money schema writes plain digits).
const DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

const PAISE_PER_RUPEE = 100n;
const PAISE_PER_LAKH = 100_000n * PAISE_PER_RUPEE;
const PAISE_PER_CRORE = 10_000_000n * PAISE_PER_RUPEE;

const GROUPED = new Intl.NumberFormat("en-IN");

// A count of hundredths as a grouped figure. Both modes end here: an amount
// in paise is hundredths of a rupee, and an amount in words is hundredths of
// a lakh or a crore. They differ only in whether a trailing zero stays.
function wholeAndHundredths(hundredths: bigint): [string, string] {
  return [GROUPED.format(hundredths / 100n), String(hundredths % 100n).padStart(2, "0")];
}

// Half up, on a value that is never negative.
function divideRounded(value: bigint, by: bigint): bigint {
  return (value + by / 2n) / by;
}

// A sheet's total can carry more than two decimals; it is rounded to paise
// once, here, so every later choice (whole or not, below a lakh or not, zero
// or not) is made on the amount that is displayed.
function paiseOf(whole: string, decimals: string): bigint {
  const paise = BigInt(whole + decimals.slice(0, 2).padEnd(2, "0"));
  return decimals.charAt(2) >= "5" ? paise + 1n : paise;
}

function inFigures(paise: bigint): string {
  const [rupees, rest] = wholeAndHundredths(paise);
  return rest === "00" ? rupees : `${rupees}.${rest}`;
}

// The unit is chosen AFTER rounding: 99,99,999 is 99.99999 lakh, which two
// decimals turn into 100, so it is "1 crore" and never "100 lakh".
function inWords(paise: bigint): string {
  const lakhs = divideRounded(paise * 100n, PAISE_PER_LAKH);
  const [amount, unit] =
    lakhs < 100n * 100n ? [lakhs, "lakh"] : [divideRounded(paise * 100n, PAISE_PER_CRORE), "crore"];
  const [whole, rest] = wholeAndHundredths(amount);
  const decimals = rest.replace(/0+$/, "");
  return `${whole}${decimals === "" ? "" : `.${decimals}`} ${unit}`;
}

export function formatInr(value: string | null | undefined, mode: InrMode): string {
  const match = DECIMAL.exec(value ?? "");
  if (!match) return PLACEHOLDER;
  const paise = paiseOf(match[2], match[3] ?? "");
  // Sign from the rounded amount, so "-0.001" is "₹0", not "-₹0".
  const sign = match[1] === "-" && paise > 0n ? "-" : "";
  const amount = mode === "words" && paise >= PAISE_PER_LAKH ? inWords(paise) : inFigures(paise);
  return `${sign}₹${amount}`;
}
