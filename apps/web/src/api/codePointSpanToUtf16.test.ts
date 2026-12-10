import { describe, expect, it } from "vitest";

import { codePointSpanToUtf16 } from "./codePointSpanToUtf16";

// PR 58: the server's claim spans count code points (Python's str indexing).
// Each case states the span as Python computes it, written out by hand, and
// checks that the converted span slices the claim back out of the text.

function slice(text: string, start: number, end: number): string {
  const [from, to] = codePointSpanToUtf16(text, start, end);
  return text.slice(from, to);
}

describe("codePointSpanToUtf16", () => {
  it("leaves a span in text with no character outside the BMP as it is", () => {
    const text = "We deliver on time. Café staff are certified.";
    // Python: text.index("Café") == 20; "é" is one code point and one unit.
    expect(codePointSpanToUtf16(text, 20, 45)).toEqual([20, 45]);
    expect(slice(text, 20, 45)).toBe("Café staff are certified.");
  });

  it("moves a span that follows a character outside the BMP by one unit", () => {
    const text = "Rated 😀 by users. We run the platform.";
    // Python: len("Rated 😀 by users. ") == 18, so the claim is 18 to 38.
    expect(codePointSpanToUtf16(text, 18, 38)).toEqual([19, 39]);
    expect(slice(text, 18, 38)).toBe("We run the platform.");
  });

  it("widens a span that holds a character outside the BMP", () => {
    const text = "Intro. We ship 🚀 weekly. End.";
    // Python: the claim "We ship 🚀 weekly." is 7 to 24 (17 code points).
    expect(codePointSpanToUtf16(text, 7, 24)).toEqual([7, 25]);
    expect(slice(text, 7, 24)).toBe("We ship 🚀 weekly.");
  });

  it("handles a span at the very start, with an empty prefix", () => {
    const text = "𝐁old start. Then more.";
    // Python: "𝐁old start." is 0 to 11; 𝐁 is outside the BMP.
    expect(codePointSpanToUtf16(text, 0, 11)).toEqual([0, 12]);
    expect(slice(text, 0, 11)).toBe("𝐁old start.");
  });

  it("handles a span that ends at the end of the text", () => {
    const text = "First. Last 😀";
    // Python: len(text) == 13, and "Last 😀" is 7 to 13.
    expect(codePointSpanToUtf16(text, 7, 13)).toEqual([7, 14]);
    expect(slice(text, 7, 13)).toBe("Last 😀");
  });

  it("gives an empty span on empty text", () => {
    expect(codePointSpanToUtf16("", 0, 0)).toEqual([0, 0]);
  });

  it("refuses a span past the text or turned around", () => {
    expect(() => codePointSpanToUtf16("Short 😀", 0, 8)).toThrow(RangeError);
    expect(() => codePointSpanToUtf16("Text.", 3, 2)).toThrow(RangeError);
    expect(() => codePointSpanToUtf16("Text.", -1, 2)).toThrow(RangeError);
    expect(() => codePointSpanToUtf16("Text.", 0.5, 2)).toThrow(RangeError);
  });
});
