import { describe, expect, it } from "vitest";
import {
  COMMAS_MISPLACED,
  FINER_THAN_A_PAISA,
  NOT_AN_AMOUNT,
  TOO_MANY_DIGITS,
  readBidValue,
} from "./bidValue";

// Every amount here is made up. What is checked is the text sent to the api,
// character for character, because the api reads it as a decimal and a float
// on the way would change the last paisa.

const sent = (typed: string) => {
  const value = readBidValue(typed);
  return value.kind === "read" ? value.sent : value;
};
const refusal = (typed: string) => {
  const value = readBidValue(typed);
  return value.kind === "refused" ? value.reason : value;
};

// The api's rule for the field (ESTIMATED_VALUE_PATTERN in its schema).
const API_TAKES = /^[0-9]{1,14}(\.[0-9]{1,2})?$/;

describe("nothing typed", () => {
  it.each(["", " ", "\t  "])("%j is no value, which a bid may have", (typed) => {
    expect(readBidValue(typed)).toEqual({ kind: "none" });
  });
});

describe("the three ways the field's own hint shows", () => {
  it.each([
    ["38.4 crore", "384000000.00"],
    ["50 lakh", "5000000.00"],
    ["3,84,00,000", "38400000.00"],
  ])("%s -> %s", (typed, expected) => {
    expect(sent(typed)).toBe(expected);
  });
});

describe("crore moves the point 7 places, lakh 5", () => {
  it.each([
    ["1 crore", "10000000.00"],
    ["1.2 crore", "12000000.00"],
    ["0.5 crore", "5000000.00"],
    ["100 crore", "1000000000.00"],
    ["1,00,000 crore", "1000000000000.00"],
    // The seventh decimal of a crore is one rupee, the ninth is one paisa.
    ["1.0000001 crore", "10000001.00"],
    ["1.000000001 crore", "10000000.01"],
    ["38.123456789 crore", "381234567.89"],
    ["1 lakh", "100000.00"],
    ["42.5 lakh", "4250000.00"],
    ["0.07 lakh", "7000.00"],
    // The fifth decimal of a lakh is one rupee, the seventh is one paisa.
    ["1.00001 lakh", "100001.00"],
    ["1.0000001 lakh", "100000.01"],
    ["12.3456789 lakh", "1234567.89"],
  ])("%s -> %s", (typed, expected) => {
    expect(sent(typed)).toBe(expected);
  });

  it.each([
    ["2 crores", "20000000.00"],
    ["2 cr", "20000000.00"],
    ["2 CR", "20000000.00"],
    ["2 Crore", "20000000.00"],
    ["2crore", "20000000.00"],
    ["3 lakhs", "300000.00"],
    ["3 lac", "300000.00"],
    ["3 lacs", "300000.00"],
    ["3 LAKH", "300000.00"],
    ["3lakh", "300000.00"],
  ])("%s is the same unit, however it is written", (typed, expected) => {
    expect(sent(typed)).toBe(expected);
  });
});

describe("plain rupees", () => {
  it.each([
    ["0", "0.00"],
    ["1", "1.00"],
    ["0.5", "0.50"],
    ["0.50", "0.50"],
    ["0.01", "0.01"],
    ["1234.5", "1234.50"],
    ["1234.56", "1234.56"],
    ["007", "7.00"],
    ["000", "0.00"],
    ["  384  ", "384.00"],
  ])("%s -> %s", (typed, expected) => {
    expect(sent(typed)).toBe(expected);
  });

  it.each([
    ["₹3,84,00,000", "38400000.00"],
    ["₹ 50 lakh", "5000000.00"],
    ["Rs 50 lakh", "5000000.00"],
    ["Rs. 50 lakh", "5000000.00"],
    ["rs.50 lakh", "5000000.00"],
    ["RS 1,000", "1000.00"],
  ])("%s: a rupee sign or Rs in front is allowed", (typed, expected) => {
    expect(sent(typed)).toBe(expected);
  });

  it("does not count a zero at the end as finer than a paisa", () => {
    expect(sent("1.500")).toBe("1.50");
    expect(sent("1.5000 lakh")).toBe("150000.00");
    expect(sent("2.000000000 crore")).toBe("20000000.00");
  });
});

// A tender notice writes "Rs. 3,84,00,000/-", "INR 3.84 Cr." and "50 Lac.",
// and an amount is often pasted from one.
describe("an amount as a tender notice writes it", () => {
  it.each([
    ["₹ 3,84,00,000/-", "38400000.00"],
    ["3,84,00,000/-", "38400000.00"],
    ["Rs. 3,84,00,000/-", "38400000.00"],
    ["Rs.50,000.50/-", "50000.50"],
    ["5 /-", "5.00"],
    ["50 lakh/-", "5000000.00"],
  ])("%s: /- at the end is allowed", (typed, expected) => {
    expect(sent(typed)).toBe(expected);
  });

  it.each([
    ["INR 3,84,00,000", "38400000.00"],
    ["INR3,84,00,000", "38400000.00"],
    ["inr 50 lakh", "5000000.00"],
    ["INR 3,84,00,000/-", "38400000.00"],
  ])("%s: INR in front is allowed", (typed, expected) => {
    expect(sent(typed)).toBe(expected);
  });

  it.each([
    ["3.84 Cr.", "38400000.00"],
    ["50 Lac.", "5000000.00"],
    ["Rs. 3.84 Cr.", "38400000.00"],
    ["2 crores.", "20000000.00"],
    ["INR 3.84 Cr./-", "38400000.00"],
  ])("%s: a unit may end in a full stop", (typed, expected) => {
    expect(sent(typed)).toBe(expected);
  });

  // A full stop is taken after a unit only. After a figure it is a decimal
  // point with nothing behind it, which is more often a slip than an ending.
  it.each([
    "5.",
    "38. crore",
    "38. Cr.",
    "5./-",
    "5 cr..",
    "5/",
    "5-",
    "/-",
    "5/-/-",
    "5/- lakh",
    "-/5",
    "INR",
    "INR. 5",
    "Rs INR 5",
    "5 INR",
    "Cr. 5",
  ])("%s is still not an amount", (typed) => {
    expect(refusal(typed)).toBe(NOT_AN_AMOUNT);
  });
});

describe("commas", () => {
  it.each([
    ["1,000", "1000.00"],
    ["12,000", "12000.00"],
    ["1,00,000", "100000.00"],
    ["12,34,567", "1234567.00"],
    ["3,84,00,000.50", "38400000.50"],
    ["9,99,99,99,99,99,999", "99999999999999.00"],
    // In threes, as a spreadsheet set to another country writes them.
    ["384,000,000", "384000000.00"],
    ["100,000", "100000.00"],
    ["1,200 crore", "12000000000.00"],
  ])("%s is grouped as an amount is", (typed, expected) => {
    expect(sent(typed)).toBe(expected);
  });

  it.each([
    "38,4 crore",
    "38,40",
    "1,00",
    "1,0000",
    "1,00,00",
    "12,345,67",
    "1,,000",
    "1,",
    "1,000,",
    "1234,567",
    "3,84,00,000,0",
  ])("%s is refused, because a comma in the wrong place is often a slip for a point", (typed) => {
    expect(refusal(typed)).toBe(COMMAS_MISPLACED);
  });
});

describe("finer than a paisa is refused, never rounded", () => {
  it.each([
    "0.001",
    "0.005",
    "1.005",
    "1234.567",
    "1.00000001 lakh",
    "1.0000000001 crore",
    "38.1234567891 crore",
  ])("%s", (typed) => {
    expect(refusal(typed)).toBe(FINER_THAN_A_PAISA);
  });
});

describe("the api's 14 digits", () => {
  it("takes its largest value, to the paisa", () => {
    expect(sent("99999999999999.99")).toBe("99999999999999.99");
    expect(sent("9999999.999999999 crore")).toBe("99999999999999.99");
    expect(sent("999999999.9999999 lakh")).toBe("99999999999999.99");
  });

  it.each(["100000000000000", "1,00,00,000 crore", "10000000 crore", "1000000000 lakh"])(
    "%s has a fifteenth digit and is refused",
    (typed) => {
      expect(refusal(typed)).toBe(TOO_MANY_DIGITS);
    },
  );

  it("does not count zeros in front as digits", () => {
    expect(sent("00099999999999999")).toBe("99999999999999.00");
  });
});

describe("what is not an amount", () => {
  it.each([
    "abc",
    "crore",
    "-5",
    "+5",
    "5 rupees",
    "5 thousand",
    "5 constructor",
    "1e7",
    "1 2 3",
    "38.4.1",
    ".5",
    "5.",
    "38. crore",
    "3 crore 40 lakh",
    "$500",
    "50%",
    "५०",
  ])("%s", (typed) => {
    expect(refusal(typed)).toBe(NOT_AN_AMOUNT);
  });
});

describe("whatever is read, the api takes", () => {
  it.each([
    "0",
    "0.5",
    "38.4 crore",
    "50 lakh",
    "3,84,00,000",
    "99999999999999.99",
    "1.000000001 crore",
    "₹ 12,34,567.8",
  ])("%s", (typed) => {
    const value = readBidValue(typed);
    expect(value.kind).toBe("read");
    if (value.kind !== "read") return;
    expect(value.sent).toMatch(API_TAKES);
    expect(value.sent).toMatch(/\.[0-9]{2}$/);
  });
});

describe("each refusal says what to do next", () => {
  it.each([NOT_AN_AMOUNT, COMMAS_MISPLACED, FINER_THAN_A_PAISA, TOO_MANY_DIGITS])(
    "%s",
    (reason) => {
      // Two sentences: what is wrong, then what to write.
      expect(reason.split(". ").length).toBeGreaterThanOrEqual(2);
      expect(reason.endsWith(".")).toBe(true);
    },
  );
});
