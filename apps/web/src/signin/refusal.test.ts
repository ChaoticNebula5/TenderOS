import { describe, expect, it } from "vitest";
import { ApiError } from "../api/client";
import { problemsIn, refusalOf } from "./refusal";

const envelope = (status: number, code: string, message = "The api's words.") =>
  new ApiError(status, { error: { code, message } });
const invalid = (field: string, msg: string) =>
  new ApiError(422, { detail: [{ loc: ["body", field], msg }] });

const PHRASE = "a long made up sentence";
const TOO_SHORT = "short";
const GOOD = {
  organisation: "Coastal Infra Projects",
  name: "Asha Rao",
  email: "asha.rao@coastalinfra.in",
  password: PHRASE,
};
const NOTHING = { organisation: "", name: "", email: "", password: "" };

describe("problemsIn", () => {
  it("finds none in a form that is filled in", () => {
    expect(problemsIn("sign-up", GOOD)).toEqual([]);
    expect(problemsIn("sign-in", GOOD)).toEqual([]);
  });

  it("names every empty field of a sign-up, in the form's order", () => {
    expect(problemsIn("sign-up", NOTHING)).toEqual([
      { at: "organisation", words: "Enter your organisation name." },
      { at: "name", words: "Enter your name." },
      { at: "email", words: "Enter your work email." },
      { at: "password", words: "Choose a password." },
    ]);
  });

  it("asks a sign-in for its own two only", () => {
    expect(problemsIn("sign-in", NOTHING)).toEqual([
      { at: "email", words: "Enter your email." },
      { at: "password", words: "Enter your password." },
    ]);
  });

  // An account made before the rule signs in with the password it has.
  it("holds a new password to the rule, and never one that signs in", () => {
    const short = { ...GOOD, password: TOO_SHORT };
    expect(problemsIn("sign-up", short)).toEqual([
      { at: "password", words: "Use at least 15 characters. This is 5." },
    ]);
    expect(problemsIn("sign-in", short)).toEqual([]);
  });

  it.each(["asha", "asha@", "@coastalinfra.in", "asha rao@coastalinfra.in"])(
    "asks for a whole email: %s",
    (email) => {
      expect(problemsIn("sign-in", { ...GOOD, email })).toEqual([
        { at: "email", words: "Enter a whole email address, like asha@yourcompany.in." },
      ]);
    },
  );
});

describe("refusalOf", () => {
  it("is the letter's to stamp for a wrong password alone", () => {
    expect(refusalOf(envelope(401, "INVALID_CREDENTIALS"))).toEqual({
      at: "form",
      words: "That email and password don't match an account.",
      differs: true,
    });
  });

  it.each([
    ["a rate limit", envelope(429, "RATE_LIMITED")],
    ["an outage", envelope(503, "LOGIN_UNAVAILABLE")],
    ["a fault", new ApiError(500, null)],
    ["no connection", new TypeError("Failed to fetch")],
  ])("says so above the button, with no stamp, for %s", (_what, error) => {
    expect(refusalOf(error)).toEqual({
      at: "form",
      words: expect.stringMatching(/\S/),
      differs: false,
    });
  });

  it("puts an email that has an account beside the email", () => {
    expect(refusalOf(envelope(409, "EMAIL_ALREADY_REGISTERED"))).toEqual({
      at: "email",
      words: "This email already has an account.",
      taken: true,
    });
  });

  it("puts the api's own check of a field beside that field", () => {
    expect(refusalOf(envelope(422, "PASSWORD_REFUSED"))).toEqual({
      at: "password",
      words: "The api's words.",
    });
    expect(refusalOf(invalid("organization_name", "Value error, Enter a name."))).toEqual({
      at: "organisation",
      words: "Enter a name.",
    });
    expect(refusalOf(invalid("email", "a library's words"))).toEqual({
      at: "email",
      words: "Enter a whole email address, like asha@yourcompany.in.",
    });
  });

  it("says a 422 about anything else above the button", () => {
    expect(refusalOf(invalid("something", "Field required")).at).toBe("form");
    // A name every object has is not a field either.
    expect(refusalOf(invalid("constructor", "Field required")).at).toBe("form");
  });
});
