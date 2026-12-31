import { describe, expect, it } from "vitest";
import { place, requirement } from "../requirements/testRequirements";
import { finds, foundIn, prefixesOf, readTyped } from "./find";

const CODES = prefixesOf([requirement("EXP-001"), requirement("ELIG-001"), requirement("SEC-001")]);

const saying = (words: string, code = "ELIG-001") => requirement(code, { requirement_text: words });

const matches = (typed: string, one: Parameters<typeof finds>[1]) => {
  const query = readTyped(typed, CODES);
  if (query === null) throw new Error(`"${typed}" is nothing to look for`);
  return finds(query, one);
};

// The words that are underlined, as they are written.
const underlined = (typed: string, words: string) =>
  foundIn(readTyped(typed, CODES)!, saying(words)).map(({ start, end }) => words.slice(start, end));

describe("words", () => {
  it.each([
    ["turnover", "An average annual turnover", ["turnover"]],
    ["turn", "An average annual turnover", ["turnover"]],
    ["TURNover", "Turnover, audited", ["Turnover"]],
    ["over", "Works over the last three years", ["over"]],
    ["annual turnover", "The turnover of each annual report", ["turnover", "annual"]],
    ["  annual   turnover ", "annual turnover", ["annual", "turnover"]],
    // Two pieces that find the same word.
    ["turn turnover", "Its turnover", ["turnover"]],
    ["annexure a", "As Annexure A says", ["As", "Annexure", "A"]],
    ["bidder’s", "The bidder's own", ["bidder's"]],
    ["bidders", "The bidder’s own", ["bidder’s"]],
    ["(turnover)", "Its turnover", ["turnover"]],
    ["“turnover”", "Its turnover", ["turnover"]],
    ["cafe", "A café", ["café"]],
    ["café", "A cafe\u0301", ["cafe\u0301"]],
    ["e.g.", "Papers, e.g. a certificate", ["e.g"]],
  ])("“%s” finds it in “%s”", (typed, words, marked) => {
    expect(matches(typed, saying(words))).toBe(true);
    expect(underlined(typed, words)).toEqual(marked);
  });

  it.each([
    ["turn", "The return of the deposit", "a word in the middle of another"],
    ["over", "An annual turnover", "the end of a word"],
    ["annual turnover", "Only a turnover", "one of the two"],
    ["turnovers", "Its turnover", "a longer word"],
    ["Rs 48", "₹48 crore", "Rs is a word that is not there"],
    ["४८", "48 hours", "Hindi digits are other characters"],
    ["annexure b", "What Annexure A says", "another letter"],
  ])("“%s” does not find “%s”: %s", (typed, words) => {
    expect(matches(typed, saying(words))).toBe(false);
  });

  it("does not look in the names of files", () => {
    const one = requirement("ELIG-001", {
      requirement_text: "Trains of four cars.",
      citations: [place({ document_filename: "Annexure_A.pdf" })],
    });
    expect(matches("annexure", one)).toBe(false);
  });
});

describe("numbers and money", () => {
  it.each([
    ["48,00,000", "A deposit of ₹48,00,000 only", ["48,00,000"]],
    ["4800000", "A deposit of ₹48,00,000 only", ["48,00,000"]],
    ["48,0", "A deposit of ₹48,00,000 only", ["48,00,000"]],
    ["4,800,000", "A deposit of ₹48,00,000 only", ["48,00,000"]],
    ["₹48", "₹48 crore", ["₹48"]],
    ["₹ 48", "₹48 crore", ["₹48"]],
    ["₹48", "₹ 48 crore", ["₹ 48"]],
    ["₹", "₹ 48 crore", ["₹ 48"]],
    ["48", "₹48 crore within 48 hours", ["48", "48"]],
    ["99.9", "Open 99.98% of the time", ["99.98"]],
    ["10", "Clauses 10,15 and 20", ["10"]],
    ["15", "Clauses 10,15 and 20", ["15"]],
    ["10,15", "Clauses 10,15 and 20", ["10,15"]],
    ["4.2(a)", "As clause 4.2(a) says", ["4.2(a"]],
  ])("“%s” finds it in “%s”", (typed, words, marked) => {
    expect(matches(typed, saying(words))).toBe(true);
    expect(underlined(typed, words)).toEqual(marked);
  });

  it.each([
    ["4800000", "₹48 lakh"],
    ["₹48", "48 hours"],
    ["₹48", "$48 a day"],
    ["48", "148 cars"],
    ["9.9", "99.98%"],
  ])("“%s” does not find “%s”", (typed, words) => {
    expect(matches(typed, saying(words))).toBe(false);
  });
});

describe("letters next to digits", () => {
  const WRITTEN = ["ISO9001", "ISO 9001", "ISO-9001"];
  it.each(WRITTEN.flatMap((typed) => WRITTEN.map((words) => [typed, words])))(
    "“%s” finds “%s”",
    (typed, words) => {
      expect(matches(typed, saying(`Certified to ${words} today`))).toBe(true);
    },
  );

  it.each([
    ["SIL4", "SIL 4"],
    ["SIL 4", "SIL4"],
    ["EN50128", "EN 50128"],
    ["EN 50128", "EN50128"],
    ["ISO9", "ISO 9001"],
    ["ISO9001", "ISO : 9001"],
    ["four-car", "four-car trains"],
    ["four-car", "four car trains"],
  ])("“%s” finds “%s”", (typed, words) => {
    expect(matches(typed, saying(words))).toBe(true);
  });

  it.each([
    ["ISO9001", "ISO 27001, and 9001 screws", "the parts stand apart"],
    ["SIL4", "SIL 2 for 4 cars", "the parts stand apart"],
    ["SIL4", "SIL. 4 cars", "a sentence ends between them"],
    ["ISO9001", "ISOLATED 9001", "only the last part may be begun"],
    ["four-car", "four trains of one car", "the parts stand apart"],
  ])("“%s” does not find “%s”: %s", (typed, words) => {
    expect(matches(typed, saying(words))).toBe(false);
  });

  it("underlines both parts as one", () => {
    expect(underlined("iso9001", "To ISO 9001:2015")).toEqual(["ISO 9001"]);
  });
});

describe("Hindi", () => {
  it("finds the start of a word and underlines all of it", () => {
    expect(underlined("तुलन", "लेखापरीक्षित तुलन पत्र")).toEqual(["तुलन"]);
    expect(underlined("पत", "लेखापरीक्षित तुलन पत्र")).toEqual(["पत्र"]);
  });

  it("does not see a joiner inside a word", () => {
    expect(underlined("क्ष", "क्\u200dष देखें")).toEqual(["क्\u200dष"]);
    expect(matches("क्\u200cष", saying("क्ष"))).toBe(true);
  });

  it("takes both ways to write a letter with a dot under it", () => {
    expect(matches("\u0958लम", saying("\u0915\u093cलम"))).toBe(true);
    expect(matches("\u0915\u093cलम", saying("\u0958लम"))).toBe(true);
  });
});

describe("codes", () => {
  const LIST = ["001", "002", "012", "020", "029", "100", "200", "299"].map((n) =>
    requirement(`EXP-${n}`),
  );
  const found = (typed: string) =>
    LIST.filter((one) => matches(typed, one)).map((one) => one.display_code.slice(4));

  it.each([
    ["EXP-2", ["002", "020", "029", "200", "299"]],
    ["exp2", ["002", "020", "029", "200", "299"]],
    ["EXP-02", ["020", "029"]],
    ["EXP-0", ["001", "002", "012", "020", "029"]],
    ["EXP-00", ["001", "002"]],
    ["exp-002", ["002"]],
    ["exp002", ["002"]],
    ["(EXP-002),", ["002"]],
    ["EXP–002", ["002"]],
    ["EXP-", ["001", "002", "012", "020", "029", "100", "200", "299"]],
    ["EXP-9", []],
    ["ELIG-0", []],
  ])("“%s”", (typed, codes) => {
    expect(found(typed)).toEqual(codes);
  });

  it("is a word without its hyphen or a digit", () => {
    expect(matches("sec", requirement("SEC-001", { requirement_text: "A guard." }))).toBe(false);
    expect(matches("sec", saying("Its security"))).toBe(true);
    expect(matches("exp", saying("Its experience", "SEC-001"))).toBe(true);
  });

  it("is a word when no code of the list starts that way", () => {
    expect(readTyped("TECH-0", CODES)).toMatchObject({ codes: [], phrases: [{ typed: "TECH-0" }] });
  });

  it("underlines nothing", () => {
    expect(underlined("ELIG-001", "What ELIG-001 asks for.")).toEqual([]);
  });
});

describe("pages", () => {
  const on = (...pages: (number | null)[]) =>
    requirement("EXP-001", {
      requirement_text: "Two similar works.",
      citations: pages.map((page_num) => place({ page_num })),
    });

  it.each(["p. 17", "p.17", "p17", "p 17", "P. 17", "page 17", "Page17", "page  17", "(p. 17)"])(
    "“%s” is the page",
    (typed) => {
      expect(matches(typed, on(17))).toBe(true);
      expect(matches(typed, on(3, 17))).toBe(true);
      expect(matches(typed, on(170))).toBe(false);
      expect(matches(typed, on(1))).toBe(false);
      expect(matches(typed, on(null))).toBe(false);
      expect(matches(typed, on())).toBe(false);
    },
  );

  it("is page 1 alone until the 7 is typed", () => {
    expect(matches("p. 1", on(1))).toBe(true);
    expect(matches("p. 1", on(17))).toBe(false);
  });

  it("goes together with words", () => {
    expect(matches("p. 17 works", on(17))).toBe(true);
    expect(matches("p. 17 trains", on(17))).toBe(false);
    expect(matches("p. 18 works", on(17))).toBe(false);
  });

  it("does not look for the page in the words", () => {
    expect(matches("page 17", { ...on(3), requirement_text: "As page 17 says." })).toBe(false);
  });

  it("does not understand a range: a page, and a number", () => {
    expect(readTyped("p. 25-127", CODES)).toMatchObject({
      pages: [25],
      phrases: [{ typed: "127" }],
    });
  });

  it.each(["stop 17", "p. 1.5", "p. 17a", "pp. 17", "p. १७"])("“%s” is not a page", (typed) => {
    expect(readTyped(typed, CODES)?.pages).toEqual([]);
  });
});

it.each(["", "   ", "%", "-", "( )", "…"])("“%s” is nothing typed", (typed) => {
  expect(readTyped(typed, CODES)).toBeNull();
});

it("finds in a requirement's new words after it changed", () => {
  const before = saying("Its turnover");
  expect(matches("turnover", before)).toBe(true);
  expect(matches("turnover", { ...before, requirement_text: "Its profit" })).toBe(false);
});
