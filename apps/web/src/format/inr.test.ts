import { describe, expect, it } from "vitest";
import { formatInr } from "./inr";

// All amounts here are fake test values, not data from any tender. They are
// decimal strings because that is what the API sends.

describe("formatInr in figures, for table columns", () => {
  it.each([
    ["0.00", "₹0"],
    ["99999.00", "₹99,999"],
    ["100000.00", "₹1,00,000"],
    ["9999999.00", "₹99,99,999"],
    ["10000000.00", "₹1,00,00,000"],
    ["12000000.00", "₹1,20,00,000"],
    ["12000000", "₹1,20,00,000"],
    ["-4500000.00", "-₹45,00,000"],
  ])("%s -> %s", (value, expected) => {
    expect(formatInr(value, "figures")).toBe(expected);
  });

  it("shows paise, always two digits, only when the amount is not whole", () => {
    expect(formatInr("1234.50", "figures")).toBe("₹1,234.50");
    expect(formatInr("1234.5", "figures")).toBe("₹1,234.50");
    expect(formatInr("1234.05", "figures")).toBe("₹1,234.05");
    expect(formatInr("1234.00", "figures")).toBe("₹1,234");
  });

  it("rounds a longer decimal to paise, half up", () => {
    expect(formatInr("1234.564", "figures")).toBe("₹1,234.56");
    expect(formatInr("1234.565", "figures")).toBe("₹1,234.57");
    expect(formatInr("1234.999", "figures")).toBe("₹1,235");
  });

  it("shows no minus sign on an amount that rounds to zero", () => {
    expect(formatInr("-0.001", "figures")).toBe("₹0");
  });
});

describe("formatInr in words, for sentences, facts and cards", () => {
  it.each([
    // The canvas's own amounts.
    ["960000000.00", "₹96 crore"],
    ["384000000.00", "₹38.4 crore"],
    ["1240000.00", "₹12.4 lakh"],
    // Trailing zeros dropped, two decimals at most.
    ["111111.00", "₹1.11 lakh"],
    ["12000000.00", "₹1.2 crore"],
    ["12050000.00", "₹1.21 crore"],
    ["10500000.00", "₹1.05 crore"],
    ["4200000.00", "₹42 lakh"],
    ["4250000.00", "₹42.5 lakh"],
    ["100000000.00", "₹10 crore"],
    ["1000000.00", "₹10 lakh"],
    // A thousand crore and more is grouped the Indian way.
    ["12345670000000.00", "₹12,34,567 crore"],
    ["-4500000.00", "-₹45 lakh"],
  ])("%s -> %s", (value, expected) => {
    expect(formatInr(value, "words")).toBe(expected);
  });

  it("is the full figure below one lakh", () => {
    expect(formatInr("0.00", "words")).toBe("₹0");
    expect(formatInr("19800.00", "words")).toBe("₹19,800");
    expect(formatInr("99999.00", "words")).toBe("₹99,999");
    expect(formatInr("99999.99", "words")).toBe("₹99,999.99");
  });

  it("starts at one lakh, judged on the amount rounded to paise", () => {
    expect(formatInr("100000.00", "words")).toBe("₹1 lakh");
    expect(formatInr("99999.994", "words")).toBe("₹99,999.99");
    expect(formatInr("99999.995", "words")).toBe("₹1 lakh");
  });

  it("chooses lakh or crore after rounding, so never 100 lakh", () => {
    expect(formatInr("9999499.99", "words")).toBe("₹99.99 lakh");
    expect(formatInr("9999500.00", "words")).toBe("₹1 crore");
    expect(formatInr("9999999.00", "words")).toBe("₹1 crore");
    expect(formatInr("10000000.00", "words")).toBe("₹1 crore");
  });

  it("rounds half up at two decimals, in lakh and in crore", () => {
    expect(formatInr("100499.99", "words")).toBe("₹1 lakh");
    expect(formatInr("100500.00", "words")).toBe("₹1.01 lakh");
    expect(formatInr("10049999.99", "words")).toBe("₹1 crore");
    expect(formatInr("10050000.00", "words")).toBe("₹1.01 crore");
  });
});

// numeric(16,2) holds 14 digits before the point. In paise that passes
// 2^53 (9,007,199,254,740,992), so a float cannot hold the last digits.
describe("formatInr at the top of numeric(16,2)", () => {
  it("keeps every digit of the largest amounts", () => {
    expect(formatInr("99999999999999.99", "figures")).toBe("₹9,99,99,99,99,99,999.99");
    expect(formatInr("90071992547409.93", "figures")).toBe("₹9,00,71,99,25,47,409.93");
    expect(formatInr("-99999999999999.98", "figures")).toBe("-₹9,99,99,99,99,99,999.98");
  });

  it("rounds the largest amount in words", () => {
    expect(formatInr("99999999999999.99", "words")).toBe("₹1,00,00,000 crore");
    expect(formatInr("99999999949999.99", "words")).toBe("₹99,99,999.99 crore");
  });
});

// Every rupee from 99,98,000 to 1,00,02,000: no value may read as 100 lakh
// or as less than 1 crore.
describe("formatInr across the lakh to crore boundary", () => {
  it("shows lakh below 100 and crore from 1, at every rupee", () => {
    const failures: string[] = [];
    for (let rupees = 9_998_000; rupees <= 10_002_000; rupees += 1) {
      const shown = formatInr(`${rupees}.00`, "words");
      const expected = rupees < 9_999_500 ? /^₹99\.9[89] lakh$/ : /^₹1 crore$/;
      if (!expected.test(shown)) failures.push(`${rupees} -> ${shown}`);
    }
    expect(failures).toEqual([]);
  });
});

describe("formatInr with no amount", () => {
  it.each([null, undefined, "", "-", "abc", "1,000", "1.", ".5", "1e7", "1E+16", " 1", "NaN"])(
    "%s -> -",
    (value) => {
      expect(formatInr(value, "words")).toBe("-");
      expect(formatInr(value, "figures")).toBe("-");
    },
  );
});
