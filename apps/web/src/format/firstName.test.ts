import { describe, expect, it } from "vitest";
import { firstName } from "./firstName";

describe("firstName", () => {
  it.each([
    ["Asha Rao", "Asha"],
    ["  Vikram   Menon ", "Vikram"],
    ["Rohan", "Rohan"],
    ["आशा राव", "आशा"],
    ["அருண் குமார்", "அருண்"],
  ])("greets %s by the first word", (name, greeting) => {
    expect(firstName(name)).toBe(greeting);
  });

  it.each([
    ["K. Ramesh", "K. Ramesh"],
    ["Dr. Meera Iyer", "Dr. Meera Iyer"],
    ["KR Sharma", "KR Sharma"],
    ["J Smith", "J Smith"],
  ])("greets %s by the whole name, its first word being an initial or a title", (name, whole) => {
    expect(firstName(name)).toBe(whole);
  });

  it("takes three letters as a name", () => {
    expect(firstName("Ana Sousa")).toBe("Ana");
  });

  it("has no name to give for a blank one", () => {
    expect(firstName("")).toBeNull();
    expect(firstName("   ")).toBeNull();
  });
});
