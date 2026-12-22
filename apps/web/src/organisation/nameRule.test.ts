import { describe, expect, it } from "vitest";
import { checkName } from "./nameRule";

// The api counts code points (core/display_name.py). Each of these is longer or
// shorter by another count, so counting another way fails a line here.
const SAMPLES = [
  // A family of four, joined: 7 code points, 11 UTF-16 units, 1 to the eye.
  ["a joined emoji", "\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}", 7, 11, 1],
  // The flag of India: 2 code points, 4 units, 1 to the eye.
  ["a flag", "\u{1F1EE}\u{1F1F3}", 2, 4, 1],
  // "Lakshmi" in Devanagari, with the conjunct kshmi: 8 code points.
  ["Devanagari with a conjunct", "लक्ष्मी", 7, 7, null],
  // "Sri" in Tamil: sa, virama, ra, ii.
  ["Tamil", "ஸ்ரீ", 4, 4, null],
] as const;

describe("the length of a name", () => {
  it.each(SAMPLES)("counts code points, as the api does: %s", (_what, text, points, units, eye) => {
    expect([...text]).toHaveLength(points);
    expect(text).toHaveLength(units);
    const seen = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text)].length;
    if (eye === null) expect(seen).toBeLessThan(points);
    else expect(seen).toBe(eye);

    const most = text.repeat(Math.floor(80 / points)) + "a".repeat(80 % points);
    expect(checkName(most)).toEqual({ name: most, error: null });
    expect(checkName(`${most}b`)).toEqual({
      error: expect.stringMatching(/^Use at most 80 characters\. This is 81\. Some letters/),
    });
  });

  it("says only the number when every letter counts as one", () => {
    expect(checkName("a".repeat(93))).toEqual({
      error: "Use at most 80 characters. This is 93.",
    });
  });

  it("is counted without the spaces at either end", () => {
    const name = "a".repeat(80);
    expect(checkName(`  ${name}  `)).toEqual({ name, error: null });
  });
});

describe("what a name may hold", () => {
  it.each(["", "   ", "\n"])("is something: %j", (raw) => {
    expect(checkName(raw)).toEqual({ error: "Enter your name." });
  });

  it("is asked for in the caller's own words", () => {
    expect(checkName(" ", "Enter your organisation name.")).toEqual({
      error: "Enter your organisation name.",
    });
  });

  it.each([0x09, 0x0a, 0x07, 0x2028, 0x2029])("is no control character: %i", (code) => {
    expect(checkName(`Asha${String.fromCharCode(code)}Rao`)).toEqual({
      error: "Take out the tab or line break.",
    });
  });

  it("may be a joiner, which ordinary names in Indian scripts hold", () => {
    expect(checkName("क्‍ष")).toEqual({ name: "क्‍ष", error: null });
  });
});
