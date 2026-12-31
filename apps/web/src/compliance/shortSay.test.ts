import { describe, expect, it } from "vitest";

import { LONGEST_SAY, shortSay, startOf } from "./shortSay";

// Where a long reason may end. The shapes are those a model writes, and every
// name and number in them is made up.

const LONG = "and this sentence goes on for a good while so that it does not fit beside the first";

describe("a reason that fits", () => {
  it("is said whole, on one line", () => {
    expect(shortSay("Your policy keeps logs for 90 days.")).toBe(
      "Your policy keeps logs for 90 days.",
    );
    expect(shortSay("  Two lines\n  become one.  ")).toBe("Two lines become one.");
  });
});

// Each: what stands at the start and stays, and what comes after it and goes.
describe("a reason of several sentences ends with a whole one", () => {
  it.each<[string, string]>([
    ["a full stop", "Your security policy keeps access logs for 90 days."],
    ["a question mark", "Does the certificate cover the depot?"],
    ["an exclamation mark", "The certificate has run out!"],
    ["a quotation mark after the stop", "The tender says “180 days.”"],
    ["a bracket after the stop", "It covers two lines (Reach 1 and Reach 2.)"],
    ["a rupee amount", "Your average turnover is ₹96 lakh against ₹48 crore."],
    ["Rs. and its amount", "Your average turnover is Rs. 96 lakh against Rs. 48 crore."],
    ["a clause", "The answer goes by cl. 4.2 of the annexure."],
    ["a page", "It is on p. 14 of the statement."],
    ["a number with a point", "The rate of failure is 0.05 for each train."],
    ["No. and its number", "It is Form No. 3 of the annexure."],
    ["a title", "Dr. Rao signed the certificate."],
    ["a company", "Kaveri Signals Pvt. Ltd. holds the certificate."],
    ["e.g.", "It covers rail works, e.g. interlocking."],
    ["i.e.", "It covers the last year, i.e. 2025."],
    ["an initial", "K. Rao leads the team."],
    ["approx.", "The team has approx. 40 engineers."],
    ["a clause number at the end", "The answer goes by clause 4.2."],
    ["Hindi in Latin letters", "Yah praman patra 2027 tak manya hai."],
    ["a name with a point in it", "The plan is kept in Plan.v2 for each site."],
  ])("%s", (_name, start) => {
    expect(shortSay(`${start} Then ${LONG}, ${LONG}.`)).toBe(start);
  });

  it("has as many whole ones as fit", () => {
    const one = "The first sentence is about this long, more or less.";
    expect(shortSay(`${one} ${one} ${one} ${one} ${one}`)).toBe(`${one} ${one} ${one}`);
    expect(`${one} ${one} ${one}`.length).toBeLessThanOrEqual(LONGEST_SAY);
  });
});

describe("a first sentence that is too long by itself", () => {
  const upTo = (length: number, then: string) => `${"word ".repeat(length / 5)}${then}`;
  const short = (then: string) => shortSay(`${upTo(150, then)} ${LONG}.`);

  it("ends after a whole word, with three dots", () => {
    const said = short("the certificate names the depot");
    expect(said).toMatch(/ [a-z]+\.\.\.$/);
    expect(said.length).toBeLessThanOrEqual(LONGEST_SAY);
    expect(short("the certificate, names, the depot")).not.toMatch(/,\.\.\.$/);
  });

  // The cut would come just after or just before the amount, or inside it.
  it.each([
    "your turnover is ₹96 lakh only",
    "your turnover is ₹ 96 lakh only",
    "your turnover is Rs. 96 lakh only",
    "your turnover is INR 96 lakh only",
    "the logs stay for 180 days there",
    "the works cost ₹4,80,00,000 in all",
    "the certificate of 30 September 2026 ran",
  ])("never parts an amount from what it counts: %s", (then) => {
    for (let at = 1; at < 60; at += 1) {
      const text = `${upTo(150, "")}${"x".repeat(at)} ${then} ${LONG}.`;
      const said = shortSay(text).replace(/\.\.\.$/, "");
      expect(text.startsWith(said)).toBe(true);
      // The last word is whole, and neither it nor the next has a number.
      const next = text.slice(said.length).trimStart().split(" ")[0];
      expect(text[said.length]).toMatch(/[\s,;:]/);
      expect(said).not.toMatch(/([\d₹][^\s]*|Rs\.|INR)$/);
      expect(next).not.toMatch(/[\d₹]/);
    }
  });
});

describe("a long excerpt of a proof", () => {
  it("is begun in the same way, with its lines as they are", () => {
    const text = `We have done this.\nTwo lines of it. ${"And more. ".repeat(30)}`;
    expect(startOf(text, 40)).toBe("We have done this.\nTwo lines of it.");
    expect(startOf("Short.", 600)).toBe("Short.");
  });
});
