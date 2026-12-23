import { describe, expect, it } from "vitest";
import { signatory } from "./signatory";

const account = (display_name: string, email: string) => ({ display_name, email });
const EMAIL = "asha.rao@coastalinfra.in";
const remembered = (email: string, name: string | null) => ({ email, name, organisation: null });

describe("signatory", () => {
  it("is the account's display name", () => {
    expect(signatory(account("Asha Rao", EMAIL), null)).toBe("Asha Rao");
  });

  it("is not a name that is only the email's own first part", () => {
    expect(signatory(account("asha.rao", EMAIL), null)).toBeNull();
  });

  it("knows that part when the migration cut it to 80 characters", () => {
    const local = "a".repeat(90);
    expect(signatory(account("a".repeat(80), `${local}@coastalinfra.in`), null)).toBeNull();
  });

  it("counts any other name, also one close to it", () => {
    expect(signatory(account("Asha.Rao", EMAIL), null)).toBe("Asha.Rao");
    expect(signatory(account("asha", EMAIL), null)).toBe("asha");
  });

  it("is that name after all where this browser remembers somebody gave it", () => {
    const typed = account("asha.rao", EMAIL);
    expect(signatory(typed, remembered(EMAIL, "asha.rao"))).toBe("asha.rao");
  });

  it.each([
    ["another person", remembered("asha.rao@elsewhere.in", "asha.rao")],
    ["another name", remembered(EMAIL, "Asha Rao")],
    ["no name", remembered(EMAIL, null)],
  ])("is still not known where it remembers %s", (_what, entry) => {
    expect(signatory(account("asha.rao", EMAIL), entry)).toBeNull();
  });
});
