// An amount of rupees written out, as a cheque writes it: "thirty-eight crore
// forty lakh rupees" (DESIGN.md, Copy rules: amounts in words). New bid shows
// it under the value typed, so a slip of one zero is read before the bid is
// made. Beside it the figure still comes from formatInr (inr.ts).
//
// The value is the decimal text the api takes ("384000000.00"), never a
// number: like inr.ts, the digits are read into a BigInt count of paise, and
// every step after that is whole-number arithmetic.
//
// The Indian system: thousand, lakh, crore, and above a crore the count of
// crores is itself written out, so 1,00,000 crore is "one lakh crore". No
// "and" inside the rupees; one "and" before the paise.
//
// null for anything that is not plain digits with at most two decimals.

const DECIMAL = /^([0-9]+)(?:\.([0-9]{1,2}))?$/;

const ONES = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];

const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

const THOUSAND = 1_000n;
const LAKH = 100_000n;
const CRORE = 10_000_000n;

// 1 to 999.
function underAThousand(n: number): string {
  if (n >= 100) {
    const rest = n % 100;
    const hundreds = `${ONES[Math.floor(n / 100)]} hundred`;
    return rest === 0 ? hundreds : `${hundreds} ${underAThousand(rest)}`;
  }
  if (n < 20) return ONES[n];
  const unit = n % 10;
  return unit === 0 ? TENS[Math.floor(n / 10)] : `${TENS[Math.floor(n / 10)]}-${ONES[unit]}`;
}

// Any whole count above zero. The parts under a crore are small enough to be
// plain numbers; the count of crores can be large, so it comes back through
// here.
function counted(n: bigint): string {
  const parts: string[] = [];
  if (n >= CRORE) parts.push(`${counted(n / CRORE)} crore`);
  const lakhs = Number((n % CRORE) / LAKH);
  if (lakhs > 0) parts.push(`${underAThousand(lakhs)} lakh`);
  const thousands = Number((n % LAKH) / THOUSAND);
  if (thousands > 0) parts.push(`${underAThousand(thousands)} thousand`);
  const rest = Number(n % THOUSAND);
  if (rest > 0) parts.push(underAThousand(rest));
  return parts.join(" ");
}

export function rupeesInWords(value: string | null | undefined): string | null {
  const match = DECIMAL.exec(value ?? "");
  if (!match) return null;
  const rupees = BigInt(match[1]);
  const paise = Number((match[2] ?? "").padEnd(2, "0"));

  const paiseWords = paise === 1 ? "one paisa" : `${underAThousand(paise)} paise`;
  if (rupees === 0n) return paise === 0 ? "zero rupees" : paiseWords;
  const rupeeWords = rupees === 1n ? "one rupee" : `${counted(rupees)} rupees`;
  return paise === 0 ? rupeeWords : `${rupeeWords} and ${paiseWords}`;
}
