import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAccessToken } from "../api/client";
import { greeting } from "../home/homeWords";
import { forgetLeftBehind, keepLeftBehind } from "../uploads/leftBehind";
import { readRememberedPerson, rememberPerson } from "./rememberedPerson";
import {
  accountOf,
  ASHA,
  cameAlong,
  ENTRY_KEY,
  fakeApi,
  fill,
  held,
  json,
  NOT_THE_PHRASE,
  openPage,
  PHRASE,
  press,
  stubWindow,
  TOO_SHORT,
} from "./testSignIn";

// What the two pages show, send and remember. A person who asks for less
// motion, so the page asked for opens with nothing over it; the letter being
// signed is SignInScreens.test.tsx's.

beforeEach(() => stubWindow({ lessMotion: true }));

afterEach(() => {
  cleanup();
  forgetLeftBehind();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

const refused = (status: number, code: string, headers = {}) =>
  json(status, { error: { code, message: "The api's words." } }, headers);
const WRONG = () => refused(401, "INVALID_CREDENTIALS");
const WRONG_WORDS = "That email and password don't match an account.";

const heading = () => screen.getByRole("heading", { level: 1 });
const letter = () => document.querySelector<HTMLElement>(".letter")!;
const NEW = {
  "Organisation name": ASHA.organisation,
  "Your name": ASHA.name,
  "Work email": ASHA.email,
  Password: PHRASE,
};

describe("a new device", () => {
  it("takes nothing from the email but a work domain", async () => {
    fakeApi();
    await openPage();
    expect(heading()).toHaveTextContent(/^Sign in$/);
    expect(document.title).toBe("Sign in, TenderOS");

    fill({ Email: ASHA.email });
    expect(letter()).toHaveTextContent("coastalinfra.in");
    expect(letter()).not.toHaveTextContent(/asha|rao/i);
    expect(heading()).toHaveTextContent(/^Sign in$/);

    fill({ Email: "asha.rao@gmail.com" });
    expect(letter()).not.toHaveTextContent(/gmail/);
  });

  it("keeps the letter from a screen reader", async () => {
    fakeApi();
    await openPage();
    expect(letter().closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("offers a new organisation, and no way to reset a password", async () => {
    fakeApi();
    await openPage();
    expect(screen.getByRole("link", { name: "Create an organisation" })).toHaveAttribute(
      "href",
      "/sign-up",
    );
    expect(document.body).not.toHaveTextContent(/forgot/i);
  });

  it("sends what was typed, opens the page asked for, and remembers the account", async () => {
    const { sent } = fakeApi();
    await openPage({ pathname: "/sign-in", state: { from: "/review" } });
    // Not trimmed: a space is part of a password.
    fill({ Email: ` ${ASHA.email} `, Password: " spaced " });
    await press("Sign in");

    expect(await screen.findByText("the review")).toBeInTheDocument();
    expect(sent).toEqual([
      { path: "/auth/login", body: { email: ASHA.email, password: " spaced " } },
    ]);
    expect(readRememberedPerson()).toEqual(ASHA);
    expect(screen.queryByRole("heading", { name: "Sign in" })).toBeNull();
  });

  it("does not remember a name that nobody gave", async () => {
    fakeApi({ "/auth/me": () => json(200, accountOf("asha.rao")) });
    await openPage();
    fill({ Email: ASHA.email, Password: PHRASE });
    await press("Sign in");
    await screen.findByText("the home page");
    expect(readRememberedPerson()).toEqual({ ...ASHA, name: null });
  });
});

describe("somebody this browser remembers", () => {
  beforeEach(() => rememberPerson(ASHA));

  it("is greeted as Home greets them, with their letter, and asked only for a password", async () => {
    const { sent } = fakeApi();
    await openPage();
    expect(heading()).toHaveTextContent(greeting("Asha"));
    expect(screen.getByText(ASHA.email)).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();
    expect(screen.queryByRole("link", { name: "Create an organisation" })).toBeNull();
    for (const words of [ASHA.name, ASHA.organisation, "coastalinfra.in"]) {
      expect(letter()).toHaveTextContent(words);
    }

    fill({ Password: PHRASE });
    await press("Sign in");
    await screen.findByText("the home page");
    expect(sent[0].body).toEqual({ email: ASHA.email, password: PHRASE });
  });

  // For a password manager.
  it("still has the email in the form", async () => {
    fakeApi();
    await openPage();
    const email = document.querySelector<HTMLInputElement>("form input[name='email']")!;
    expect(email).toHaveValue(ASHA.email);
    expect(email).toHaveAttribute("autocomplete", "username");
    expect(email).not.toBeVisible();
  });

  it("is greeted with no name when none was given", async () => {
    rememberPerson({ ...ASHA, name: null });
    fakeApi();
    await openPage();
    expect(heading()).toHaveTextContent(greeting(null));
    expect(letter()).not.toHaveTextContent(/asha/i);
  });

  it("keeps a name that was typed, though it is the email's own first part", async () => {
    rememberPerson({ ...ASHA, name: "asha.rao" });
    fakeApi({ "/auth/me": () => json(200, accountOf("asha.rao")) });
    await openPage();
    fill({ Password: PHRASE });
    await press("Sign in");
    await screen.findByText("the home page");
    expect(readRememberedPerson()?.name).toBe("asha.rao");
  });

  it('is forgotten with "Not you?", and the email is asked for', async () => {
    fakeApi();
    await openPage();
    fill({ Password: PHRASE.slice(0, 12) });
    await press("Not you?");

    expect(localStorage.getItem(ENTRY_KEY)).toBeNull();
    expect(heading()).toHaveTextContent(/^Sign in$/);
    expect(screen.getByLabelText("Email")).toHaveFocus();
    expect(screen.getByLabelText("Email")).toHaveValue("");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(document.body).not.toHaveTextContent(/Rao|Coastal/);
  });

  it('does nothing at "Not you?" while the password is on its way', async () => {
    const login = held();
    const { answers } = fakeApi();
    const accept = answers["/auth/login"];
    answers["/auth/login"] = () => login.promise;
    await openPage();
    fill({ Password: PHRASE });
    await press("Sign in");
    await press("Not you?");

    expect(readRememberedPerson()).toEqual(ASHA);
    expect(heading()).toHaveTextContent(greeting("Asha"));
    expect(screen.queryByLabelText("Email")).toBeNull();
    await login.answer(await accept());
    expect(await screen.findByText("the home page")).toBeInTheDocument();
  });

  it("does not lead a new organisation's page", async () => {
    fakeApi();
    await openPage("/sign-up");
    expect(heading()).toHaveTextContent("Create your organisation");
    expect(document.body).not.toHaveTextContent(/Rao|Coastal/);
    expect(screen.getByLabelText("Work email")).toHaveValue("");
  });
});

describe("a new organisation", () => {
  it("fills the letter as the form is filled", async () => {
    fakeApi();
    await openPage("/sign-up");
    expect(letter().querySelectorAll(".letter__blank")).toHaveLength(2);
    expect(document.title).toBe("Create your organisation, TenderOS");

    fill({ "Organisation name": ASHA.organisation });
    expect(letter()).toHaveTextContent(ASHA.organisation);
    fill({ "Your name": ASHA.name });
    expect(letter()).toHaveTextContent(ASHA.name);
    expect(letter().querySelector(".letter__blank")).toBeNull();
    fill({ "Work email": ASHA.email });
    expect(letter()).toHaveTextContent("coastalinfra.in");
    // Spaces alone are no name.
    fill({ "Your name": "  " });
    expect(letter().querySelectorAll(".letter__blank")).toHaveLength(1);
  });

  it("sends the four, and remembers the account it made", async () => {
    const { sent } = fakeApi();
    await openPage("/sign-up");
    fill(NEW);
    await press("Create organisation");
    await screen.findByText("the home page");
    expect(sent).toEqual([
      {
        path: "/auth/register",
        body: {
          email: ASHA.email,
          password: PHRASE,
          organization_name: ASHA.organisation,
          display_name: ASHA.name,
        },
      },
    ]);
    expect(readRememberedPerson()).toEqual(ASHA);
  });

  it("counts the name that was typed, though it is the email's own first part", async () => {
    fakeApi({ "/auth/me": () => json(200, accountOf("asha.rao")) });
    await openPage("/sign-up");
    fill({ ...NEW, "Your name": "asha.rao" });
    await press("Create organisation");
    await screen.findByText("the home page");
    expect(readRememberedPerson()?.name).toBe("asha.rao");
  });

  it("says what is wrong beside each field, goes to the first, and sends nothing", async () => {
    const { sent } = fakeApi();
    await openPage("/sign-up");
    fill({ "Organisation name": ASHA.organisation, "Work email": "asha", Password: TOO_SHORT });
    await press("Create organisation");

    expect(sent).toEqual([]);
    expect(screen.getByLabelText("Organisation name")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText("Your name")).toHaveAccessibleDescription("Enter your name.");
    expect(screen.getByLabelText("Your name")).toHaveFocus();
    expect(screen.getByLabelText("Password")).toHaveAccessibleDescription(
      "10 more characters. Use at least 15 characters. This is 5.",
    );

    // Each goes as its own field changes.
    fill({ "Your name": "A" });
    expect(screen.getByLabelText("Your name")).not.toHaveAttribute("aria-invalid");
    expect(screen.getByLabelText("Password")).toHaveAttribute("aria-invalid", "true");
  });

  it("offers to sign in when the email has an account, and keeps the page asked for", async () => {
    const { sent, answers } = fakeApi({
      "/auth/register": () => refused(409, "EMAIL_ALREADY_REGISTERED"),
    });
    await openPage({ pathname: "/sign-up", state: { from: "/review" } });
    fill(NEW);
    await press("Create organisation");

    expect(screen.getByLabelText("Work email")).toHaveAccessibleDescription(
      "This email already has an account. Sign in instead",
    );
    expect(screen.getByLabelText("Work email")).toHaveFocus();
    expect(letter()).not.toHaveTextContent("SIGNATURE DIFFERS");

    // The email goes along, out of the address, and the password does not.
    const instead = screen.getByRole("link", { name: "Sign in instead" });
    expect(instead).toHaveAttribute("href", "/sign-in");
    instead.click();
    expect(await screen.findByLabelText("Email")).toHaveValue(ASHA.email);
    expect(cameAlong()).toEqual({ from: "/review", email: ASHA.email });
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(heading()).toHaveTextContent(/^Sign in$/);

    answers["/auth/me"] = () => json(200, accountOf(ASHA.name));
    fill({ Password: PHRASE });
    await press("Sign in");
    expect(await screen.findByText("the review")).toBeInTheDocument();
    expect(sent.at(-1)).toEqual({
      path: "/auth/login",
      body: { email: ASHA.email, password: PHRASE },
    });
  });

  it("takes no email along on the page's other link", async () => {
    fakeApi();
    await openPage("/sign-up");
    fill(NEW);
    screen.getByRole("link", { name: "Sign in" }).click();
    expect(await screen.findByLabelText("Email")).toHaveValue("");
    expect(cameAlong()).toEqual({ from: "/" });
  });
});

// From "Sign in instead", on a browser that remembers Asha.
describe("somebody sent on from sign-up, with the email they typed", () => {
  const BINA = {
    "Organisation name": "Konark Infra Systems",
    "Your name": "Bina Shah",
    "Work email": "bina.shah@konarkinfra.in",
    Password: PHRASE,
  };

  async function sentOnWith(typed: Record<string, string>) {
    rememberPerson(ASHA);
    const api = fakeApi({ "/auth/register": () => refused(409, "EMAIL_ALREADY_REGISTERED") });
    await openPage({ pathname: "/sign-up", state: { from: "/review" } });
    fill(typed);
    await press("Create organisation");
    screen.getByRole("link", { name: "Sign in instead" }).click();
    await screen.findByRole("button", { name: "Sign in" });
    return api;
  }

  it("is asked for by that email when the browser remembers somebody else", async () => {
    const { sent, answers } = await sentOnWith(BINA);
    expect(heading()).toHaveTextContent(/^Sign in$/);
    expect(screen.getByLabelText("Email")).toHaveValue(BINA["Work email"]);
    expect(document.body).not.toHaveTextContent(/Asha|Rao|Coastal|coastalinfra/);
    expect(letter()).toHaveTextContent("konarkinfra.in");
    // Not forgotten either: nobody said it is not them.
    expect(readRememberedPerson()).toEqual(ASHA);

    const bina = accountOf(BINA["Your name"], BINA["Work email"], BINA["Organisation name"]);
    answers["/auth/me"] = () => json(200, bina);
    fill({ Password: PHRASE });
    await press("Sign in");
    expect(await screen.findByText("the review")).toBeInTheDocument();
    expect(sent.at(-1)!.body).toEqual({ email: BINA["Work email"], password: PHRASE });
    expect(readRememberedPerson()?.name).toBe("Bina Shah");
  });

  it("is greeted when the email is the remembered person's, capitals ignored", async () => {
    await sentOnWith({ ...NEW, "Work email": " Asha.Rao@CoastalInfra.IN" });
    expect(heading()).toHaveTextContent(greeting("Asha"));
    expect(screen.getByText(ASHA.email)).toBeInTheDocument();
    expect(screen.queryByLabelText("Email")).toBeNull();

    // And is not them after all: the email that came along goes too.
    await press("Not you?");
    expect(screen.getByLabelText("Email")).toHaveValue("");
  });
});

describe("a refused sign-in", () => {
  const signIn = async () => {
    await openPage();
    fill({ Email: ASHA.email, Password: NOT_THE_PHRASE });
    await press("Sign in");
  };

  it("stamps the letter for a wrong password, until the next key", async () => {
    fakeApi({ "/auth/login": WRONG });
    await signIn();
    expect(screen.getByRole("alert")).toHaveTextContent(WRONG_WORDS);
    expect(letter()).toHaveTextContent("SIGNATURE DIFFERS");
    expect(readRememberedPerson()).toBeNull();

    fill({ Password: NOT_THE_PHRASE.slice(0, -1) });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(letter()).not.toHaveTextContent("SIGNATURE DIFFERS");
  });

  // fetch is stubbed and not the client, so the real path runs: client.ts reads
  // Retry-After, and formatErrorDetail words it (decision 0041). One request:
  // nothing here tries again on its own.
  it.each([
    [503, "LOGIN_UNAVAILABLE", "30", "Sign-in is briefly unavailable. Try again in 30 seconds."],
    [503, "LOGIN_UNAVAILABLE", null, "Sign-in is briefly unavailable. Try again in a moment."],
    [429, "RATE_LIMITED", "41", "Too many attempts. Please wait 41 seconds and try again."],
  ])("says so without the stamp: %i %s, after %s", async (status, code, after, words) => {
    const { sent } = fakeApi({
      "/auth/login": () => refused(status, code, after === null ? {} : { "Retry-After": after }),
    });
    await signIn();
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    expect(letter()).not.toHaveTextContent("SIGNATURE DIFFERS");
    expect(sent).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("keeps somebody remembered when their password is wrong", async () => {
    rememberPerson(ASHA);
    fakeApi({ "/auth/login": WRONG });
    await openPage();
    fill({ Password: NOT_THE_PHRASE });
    await press("Sign in");
    expect(heading()).toHaveTextContent(greeting("Asha"));
    expect(readRememberedPerson()).toEqual(ASHA);
  });
});

describe("the price, while a password is typed", () => {
  it("is covered, seen through while the password is shown, and covered to send it", async () => {
    const login = held();
    fakeApi({ "/auth/login": () => login.promise });
    await openPage();
    const cover = () => letter().querySelector(".letter__price")!.className;
    expect(cover()).toBe("letter__price");
    fill({ Email: ASHA.email, Password: PHRASE });

    screen.getByLabelText("Password").focus();
    await vi.waitFor(() => expect(cover()).toContain("--covered"));
    await press("Show");
    expect(cover()).toContain("--peek");
    await press("Sign in");
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "password");
    expect(cover()).toContain("--covered");

    await login.answer(WRONG());
    screen.getByRole("button", { name: "Sign in" }).focus();
    await vi.waitFor(() => expect(cover()).toBe("letter__price"));
  });
});

describe("the account behind an accepted password", () => {
  const signIn = async () => {
    await openPage({ pathname: "/sign-in", state: { from: "/review" } });
    fill({ Email: ASHA.email, Password: PHRASE });
    await press("Sign in");
  };

  it("is waited for before anybody is remembered or named", async () => {
    const me = held();
    fakeApi({ "/auth/me": () => me.promise });
    await signIn();
    expect(screen.getByRole("button", { name: "Signing in..." })).toBeInTheDocument();
    expect(localStorage.getItem(ENTRY_KEY)).toBeNull();
    expect(letter()).not.toHaveTextContent(/Asha/);

    await me.answer(json(200, accountOf(ASHA.name)));
    expect(await screen.findByText("the review")).toBeInTheDocument();
    expect(readRememberedPerson()).toEqual(ASHA);
  });

  // A 429 is not tried again by the provider, so this is at once.
  it("can be asked for again when it does not load", async () => {
    const { sent, answers } = fakeApi({ "/auth/me": () => refused(429, "RATE_LIMITED") });
    await signIn();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You are signed in, but TenderOS could not load your account.",
    );
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
    expect(readRememberedPerson()).toBeNull();

    const me = held();
    answers["/auth/me"] = () => me.promise;
    await press("Try again");
    expect(screen.getByRole("button", { name: "Trying again..." })).toBeInTheDocument();
    await me.answer(json(200, accountOf(ASHA.name)));
    expect(await screen.findByText("the review")).toBeInTheDocument();
    // The password was sent once.
    expect(sent).toHaveLength(1);
  });

  it("asks for the password again when the session is gone", async () => {
    fakeApi({ "/auth/me": () => json(403, {}) });
    await signIn();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "You were signed out before your account could be loaded. Please try again.",
    );
    expect(getAccessToken()).toBeNull();
    expect(letter()).not.toHaveTextContent("SIGNATURE DIFFERS");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });
});

describe("a browser that keeps nothing", () => {
  it("signs in all the same", async () => {
    const real = window.localStorage;
    vi.stubGlobal("localStorage", {
      ...Object.fromEntries(
        (["getItem", "setItem", "removeItem"] as const).map((name) => [
          name,
          (key: string, value: string) => {
            if (key === ENTRY_KEY) throw new Error("blocked");
            return real[name](key, value);
          },
        ]),
      ),
    });
    fakeApi();
    await openPage();
    fill({ Email: ASHA.email, Password: PHRASE });
    await press("Sign in");
    expect(await screen.findByText("the home page")).toBeInTheDocument();
  });
});

describe("files the session's end stopped", () => {
  it("says nothing when no file was on its way", async () => {
    fakeApi();
    await openPage();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("names those that did not arrive, and those TenderOS may have added", async () => {
    keepLeftBehind({ notSent: ["volume 2.pdf", "schedule.xlsx"], maybe: ["volume 1.pdf"] });
    fakeApi();
    await openPage();
    expect(screen.getByRole("status")).toHaveTextContent(
      "volume 2.pdf and schedule.xlsx did not arrive. Add them again once you are signed in. " +
        "volume 1.pdf had been sent when the session ended, and TenderOS may have added it. " +
        "Check the bid's documents to see whether it arrived.",
    );
  });
});
