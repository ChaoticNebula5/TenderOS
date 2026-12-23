import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LOGOUT_MARKER_KEY } from "../api/client";
import { forgetLeftBehind, keepLeftBehind } from "../uploads/leftBehind";
import { CEREMONY_MS } from "./ceremony";
import { readRememberedPerson, rememberPerson } from "./rememberedPerson";
import {
  accountOf,
  ASHA,
  fakeApi,
  fill,
  held,
  json,
  openPage,
  PHRASE,
  press,
  stubWindow,
} from "./testSignIn";

// The letter being signed over the page that was asked for: when it is there,
// what may be reached meanwhile, and everything that ends it. How it looks and
// how long it really takes is e2e/sign-in.spec.ts's.

const load = vi.fn<(face: string) => Promise<unknown>>(() => Promise.resolve([]));
let fontIsHere = true;

beforeEach(() => {
  stubWindow();
  fontIsHere = true;
  load.mockClear();
  // Missing in jsdom.
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { load, check: () => fontIsHere },
  });
});

afterEach(() => {
  cleanup();
  forgetLeftBehind();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
  localStorage.clear();
  sessionStorage.clear();
});

const layer = () => document.querySelector<HTMLElement>(".sign-in");
const pen = () => document.querySelector(".letter__pen");

// Presses the button with the clock held, so the letter stays until a test ends it.
async function signIn(entry?: Parameters<typeof openPage>[0]) {
  await openPage(entry);
  fill({ Email: ASHA.email, Password: PHRASE });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await press("Sign in");
}

function expectGone() {
  expect(layer()).toBeNull();
  expect(screen.getByText("the home page")).toBeInTheDocument();
}

describe("the letter, once the password is accepted", () => {
  it("is signed over the page asked for, which is open already", async () => {
    fakeApi();
    await signIn({ pathname: "/sign-in", state: { from: "/review" } });
    expect(screen.getByText("the review")).toBeInTheDocument();
    expect(layer()).toHaveClass("sign-in--leaving");
    expect(pen()).toHaveTextContent("Asha Rao");
    expect(layer()).toHaveTextContent(ASHA.organisation);
  });

  it("is out of reach from that moment, and only it", async () => {
    fakeApi();
    await openPage();
    expect(layer()).not.toHaveAttribute("aria-hidden");
    expect(layer()!.firstElementChild).not.toHaveAttribute("inert");

    await signIn();
    expect(layer()).toHaveAttribute("aria-hidden", "true");
    expect(layer()!.firstElementChild).toHaveAttribute("inert");
    // The page under it has the only heading, main and link a person can meet.
    expect(screen.queryByRole("button", { name: /Signing in/ })).toBeNull();
    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Skip to content" })).toBeInTheDocument();
    // Tab starts at that page's first stop, because the letter comes before it.
    const skip = screen.getByRole("link", { name: "Skip to content" });
    expect(layer()!.compareDocumentPosition(skip)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("starts when the account has been read, and ends by itself in its own time", async () => {
    const me = held();
    fakeApi({ "/auth/me": () => me.promise });
    await signIn();
    expect(layer()).not.toHaveClass("sign-in--leaving");
    expect(pen()).toBeEmptyDOMElement();
    await me.answer(json(200, accountOf(ASHA.name)));
    expect(layer()).toHaveClass("sign-in--leaving");

    act(() => vi.advanceTimersByTime(CEREMONY_MS - 1));
    expect(layer()).not.toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expectGone();
  });

  // DESIGN.md's longest time for it.
  it("is over well before 2.3 seconds", () => {
    expect(CEREMONY_MS).toBeLessThan(2300);
  });

  it("ends at a key, which the page under it still gets", async () => {
    fakeApi();
    await signIn();
    const heard = vi.fn();
    document.body.addEventListener("keydown", heard);
    expect(fireEvent.keyDown(document.body, { key: "Tab" })).toBe(true);
    document.body.removeEventListener("keydown", heard);
    expect(heard).toHaveBeenCalledTimes(1);
    expectGone();
  });

  // Enter, still down from sending the form.
  it("does not end at a key that was held down", async () => {
    fakeApi();
    await signIn();
    fireEvent.keyDown(document.body, { key: "Enter", repeat: true });
    expect(layer()).not.toBeNull();
  });

  it("ends at a click, which goes no further", async () => {
    fakeApi();
    await signIn();
    fireEvent.click(layer()!);
    expectGone();
  });

  it("goes when the session ends under it, and the page asks again", async () => {
    fakeApi();
    await signIn();
    act(() => {
      const init = { key: LOGOUT_MARKER_KEY, newValue: "now" };
      window.dispatchEvent(new StorageEvent("storage", init));
    });
    expect(layer()).not.toHaveClass("sign-in--leaving");
    expect(layer()).not.toHaveAttribute("aria-hidden");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("still names the files, which the page under it has forgotten", async () => {
    keepLeftBehind({ notSent: ["volume 2.pdf"], maybe: [] });
    fakeApi();
    await signIn();
    expect(layer()).toHaveTextContent("volume 2.pdf did not arrive.");
  });

  it("is signed with the name typed at sign-up, also the email's own first part", async () => {
    fakeApi({ "/auth/me": () => json(200, accountOf("asha.rao")) });
    await openPage("/sign-up");
    fill({
      "Organisation name": ASHA.organisation,
      "Your name": "asha.rao",
      "Work email": ASHA.email,
      Password: PHRASE,
    });
    await press("Create organisation");
    expect(pen()).toHaveTextContent("asha.rao");
  });

  it("is signed by nobody when nobody gave the name", async () => {
    fakeApi({ "/auth/me": () => json(200, accountOf("asha.rao")) });
    await signIn();
    expect(layer()).toHaveClass("sign-in--leaving");
    expect(pen()).toBeEmptyDOMElement();
    expect(document.querySelector(".letter")).not.toHaveTextContent("asha.rao");
  });
});

// While the letter is signed the address is the next page's already, and
// nothing the form shows may be read from it again.
describe("the page beside the letter, while it is signed", () => {
  const BINA = {
    email: "bina.shah@konarkinfra.in",
    name: "Bina Shah",
    organisation: "Konark Infra Systems",
  };

  // Everything beside the letter, with what each field holds, and without the
  // one button that says the form is on its way. Found by its kind and not by
  // its words: "Sign in" is the title too.
  function beside(): string {
    const panel = document.querySelector(".sign-in__panel")!;
    const copy = panel.cloneNode(true) as HTMLElement;
    const fields = [...panel.querySelectorAll("input")];
    copy.querySelectorAll("input").forEach((field, at) => {
      field.setAttribute("value", fields[at].value);
    });
    copy.querySelector('button[type="submit"]')!.remove();
    return copy.innerHTML;
  }

  const WAYS_IN: [string, string, () => Promise<void>][] = [
    [
      "coming back",
      "Sign in",
      async () => {
        rememberPerson(ASHA);
        fakeApi();
        await openPage();
        fill({ Password: PHRASE });
      },
    ],
    [
      "on a new device",
      "Sign in",
      async () => {
        fakeApi();
        await openPage();
        fill({ Email: ASHA.email, Password: PHRASE });
      },
    ],
    [
      // As "Sign in instead" opens the page (SignInScreen.test.tsx holds what
      // the link takes along).
      "sent on from sign-up, in a browser that remembers somebody else",
      "Sign in",
      async () => {
        rememberPerson(ASHA);
        fakeApi({
          "/auth/me": () => json(200, accountOf(BINA.name, BINA.email, BINA.organisation)),
        });
        await openPage({ pathname: "/sign-in", state: { from: "/", email: BINA.email } });
        fill({ Password: PHRASE });
      },
    ],
    [
      "the first time",
      "Create organisation",
      async () => {
        fakeApi();
        await openPage("/sign-up");
        fill({
          "Organisation name": ASHA.organisation,
          "Your name": ASHA.name,
          "Work email": ASHA.email,
          Password: PHRASE,
        });
      },
    ],
  ];

  it.each(WAYS_IN)(
    "is as it was before the button was pressed: %s",
    async (_way, button, arrive) => {
      await arrive();
      const before = beside();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await press(button);
      expect(layer()).toHaveClass("sign-in--leaving");
      expect(beside()).toBe(before);
    },
  );
});

describe("no letter is signed", () => {
  it.each([
    ["for a person who asks for less motion", { lessMotion: true }],
    ["where the window has no room for it", { width: 759 }],
  ])("%s", async (_who, window) => {
    stubWindow(window);
    fakeApi();
    await signIn();
    expectGone();
    expect(load).not.toHaveBeenCalled();
  });

  it("for somebody who is signed in already and opens the page", async () => {
    fakeApi({ "/auth/refresh": () => json(200, { access_token: "a.b.c" }) });
    await openPage();
    await waitFor(expectGone);
  });
});

describe("the signature's face", () => {
  it("is asked for once a person starts on the form, not before", async () => {
    fakeApi();
    await openPage();
    expect(load).not.toHaveBeenCalled();
    act(() => screen.getByLabelText("Email").focus());
    expect(load).toHaveBeenCalledWith('48px "Mrs Saint Delafield"');
  });

  // A password manager filled the form, or the browser does not focus a button
  // that is clicked: no field was ever entered.
  it("is asked for when the form is sent, by a person who entered no field", async () => {
    fakeApi();
    await openPage();
    fill({ Email: ASHA.email, Password: PHRASE });
    expect(load).not.toHaveBeenCalled();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await press("Sign in");
    expect(load).toHaveBeenCalledWith('48px "Mrs Saint Delafield"');
  });

  it.each([
    ["is used for a name it can write", "Asha Rao", true, true],
    ["is used for a name with Latin-1 letters", "José O’Brien", true, true],
    ["is not used before it has come", "Asha Rao", false, false],
    ["is not used for Devanagari", "आशा राव", true, false],
    ["is not used for Tamil", "மீரா", true, false],
    ["is not used for a letter it lacks", "Kṛṣṇa Rao", true, false],
  ])("%s: %s", async (_what, name, here, script) => {
    fontIsHere = here;
    fakeApi({ "/auth/me": () => json(200, accountOf(name)) });
    await signIn();
    expect(pen()).toHaveTextContent(name);
    expect(pen()!.classList.contains("letter__pen--script")).toBe(script);
  });
});

describe("the remembered person, in the shell", () => {
  it("follows the account while they are signed in, and stays after they sign out", async () => {
    const { answers } = fakeApi();
    await signIn();
    expect(readRememberedPerson()).toEqual(ASHA);
    fireEvent.click(layer()!);
    vi.useRealTimers();

    // What another tab, or an admin, changed: read again on a return to the window.
    answers["/auth/me"] = () => json(200, accountOf("Asha R. Rao", ASHA.email, "Konark Infra"));
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 61_000);
    act(() => void window.dispatchEvent(new Event("focus")));
    const changed = { ...ASHA, name: "Asha R. Rao", organisation: "Konark Infra" };
    await waitFor(() => expect(readRememberedPerson()).toEqual(changed));
    vi.mocked(Date.now).mockRestore();

    answers["/auth/logout"] = () => json(200, {});
    fireEvent.click(screen.getByRole("button", { name: /account: Asha R\. Rao$/ }));
    await press("Sign out");
    expect(await screen.findByText(ASHA.email)).toBeInTheDocument();
    expect(readRememberedPerson()).toEqual(changed);
  });
});
