import { describe, expect, it } from "vitest";
import { companyDomain } from "./companyDomain";

describe("companyDomain", () => {
  it.each([
    ["asha.rao@coastalinfra.in", "coastalinfra.in"],
    ["  Asha@CoastalInfra.IN ", "coastalinfra.in"],
    ["asha@bids.coastalinfra.co.in", "bids.coastalinfra.co.in"],
    // A company whose first word is a mail host's.
    ["asha@live.coastalinfra.in", "live.coastalinfra.in"],
  ])("shows the domain of a work email: %s", (email, domain) => {
    expect(companyDomain(email)).toBe(domain);
  });

  it.each([
    "asha@gmail.com",
    "Asha@GMAIL.com",
    "asha@rediffmail.com",
    "asha@yahoo.co.in",
    "asha@outlook.com",
  ])("shows nothing for a public mail host: %s", (email) => {
    expect(companyDomain(email)).toBeNull();
  });

  // Every key on the way to a whole address.
  const typing = (email: string) => [...email].map((_, at) => email.slice(0, at + 1));

  it.each(["asha@gmail.com", "asha.rao@yahoo.co.in"])(
    "shows nothing at any key while a public host is typed: %s",
    (email) => {
      expect(typing(email)).toHaveLength(email.length);
      expect(typing(email).filter((typed) => companyDomain(typed) !== null)).toEqual([]);
    },
  );

  it("still shows a company's own domain, once it has a dot and a letter after it", () => {
    const shown = typing("asha@coastalinfra.in").map(companyDomain);
    const untilTheDot = "asha@coastalinfra.".length;
    expect(shown.slice(0, untilTheDot).filter((domain) => domain !== null)).toEqual([]);
    expect(shown.at(-1)).toBe("coastalinfra.in");
  });

  it("shows nothing for a domain that is the start of a public host", () => {
    expect(companyDomain("asha@mail.co")).toBeNull();
    expect(companyDomain("asha@mail.co.in")).toBe("mail.co.in");
  });

  it.each([
    "",
    "asha",
    "asha@",
    "@coastalinfra.in",
    "asha@coastalinfra",
    "asha@a.in@b.in",
    "a@b..in",
  ])("shows nothing until the email is whole: %j", (email) => {
    expect(companyDomain(email)).toBeNull();
  });
});
