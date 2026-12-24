import { describe, expect, it } from "vitest";
import { rupeesInWords } from "./inrWords";

// All amounts here are fake test values, not data from any tender. They are
// decimal strings because that is what the api takes and sends.

describe("rupeesInWords", () => {
  it.each([
    ["0", "zero rupees"],
    ["0.00", "zero rupees"],
    ["0.50", "fifty paise"],
    ["0.5", "fifty paise"],
    ["0.01", "one paisa"],
    ["0.02", "two paise"],
    ["0.99", "ninety-nine paise"],
    ["1", "one rupee"],
    ["1.00", "one rupee"],
    ["1.01", "one rupee and one paisa"],
    ["1.10", "one rupee and ten paise"],
    ["2", "two rupees"],
    ["2.01", "two rupees and one paisa"],
  ])("%s -> %s", (value, expected) => {
    expect(rupeesInWords(value)).toBe(expected);
  });

  it.each([
    ["10", "ten rupees"],
    ["11", "eleven rupees"],
    ["19", "nineteen rupees"],
    ["20", "twenty rupees"],
    ["21", "twenty-one rupees"],
    ["40", "forty rupees"],
    ["99", "ninety-nine rupees"],
    ["100", "one hundred rupees"],
    ["101", "one hundred one rupees"],
    ["110", "one hundred ten rupees"],
    ["999", "nine hundred ninety-nine rupees"],
    ["1000", "one thousand rupees"],
    ["1001", "one thousand one rupees"],
    ["12345", "twelve thousand three hundred forty-five rupees"],
  ])("%s -> %s", (value, expected) => {
    expect(rupeesInWords(value)).toBe(expected);
  });

  it.each([
    ["99999", "ninety-nine thousand nine hundred ninety-nine rupees"],
    ["100000", "one lakh rupees"],
    ["9999999", "ninety-nine lakh ninety-nine thousand nine hundred ninety-nine rupees"],
    ["10000000", "one crore rupees"],
    ["10000001", "one crore one rupees"],
    ["384000000.00", "thirty-eight crore forty lakh rupees"],
    ["34875000", "three crore forty-eight lakh seventy-five thousand rupees"],
    ["1000000000", "one hundred crore rupees"],
    ["1000000000000", "one lakh crore rupees"],
    ["10000000000000", "ten lakh crore rupees"],
  ])("the Indian system: %s -> %s", (value, expected) => {
    expect(rupeesInWords(value)).toBe(expected);
  });

  it("writes the api's largest value in full, to the last paisa", () => {
    const almostALakh = "ninety-nine lakh ninety-nine thousand nine hundred ninety-nine";
    expect(rupeesInWords("99999999999999.99")).toBe(
      `${almostALakh} crore ${almostALakh} rupees and ninety-nine paise`,
    );
  });

  // A float holds 99999999999999.98 and 99999999999999.99 as one value.
  it("tells apart two amounts a paisa apart at the top of the range", () => {
    expect(rupeesInWords("99999999999999.98")).toMatch(/and ninety-eight paise$/);
    expect(rupeesInWords("99999999999999.99")).toMatch(/and ninety-nine paise$/);
    expect(rupeesInWords("9007199254740993")).toMatch(/nine hundred ninety-three rupees$/);
  });

  it("does not count zeros in front", () => {
    expect(rupeesInWords("007.50")).toBe("seven rupees and fifty paise");
  });

  it.each([null, undefined, "", "abc", "-5", "1.234", "1.", ".5", "1,000", "1e7", " 5"])(
    "%s -> null",
    (value) => {
      expect(rupeesInWords(value)).toBeNull();
    },
  );
});
