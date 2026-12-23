import { describe, expect, it } from "vitest";
import { checkNewPassword, newPasswordHelp } from "./passwordRule";

const long = (count: number) => "x".repeat(count);

// The same edges as the api's own test (tests/unit/test_password_rule.py).
describe("a new password", () => {
  it.each([15, 16, 128])("may have %i characters", (count) => {
    expect(checkNewPassword(long(count))).toBeNull();
  });

  it("may not be missing, or shorter, or longer", () => {
    expect(checkNewPassword("")).toBe("Choose a password.");
    expect(checkNewPassword(long(14))).toBe("Use at least 15 characters. This is 14.");
    expect(checkNewPassword(long(129))).toBe("Use at most 128 characters. This is 129.");
  });

  it("is counted as the api counts it: an emoji is one, and so is a space at the end", () => {
    expect(checkNewPassword("\u{1F511}".repeat(14))).toMatch(/This is 14\.$/);
    expect(checkNewPassword("\u{1F511}".repeat(128))).toBeNull();
    expect(checkNewPassword(`${long(14)} `)).toBeNull();
  });
});

describe("the line under it", () => {
  it.each([
    ["", "At least 15 characters. A short sentence is easiest to remember."],
    [long(1), "14 more characters."],
    [long(14), "1 more character."],
    [long(15), "Long enough."],
    [long(128), "Long enough."],
    [long(129), "1 character too many."],
    [long(131), "3 characters too many."],
  ])("for %j", (password, words) => {
    expect(newPasswordHelp(password)).toBe(words);
  });
});
