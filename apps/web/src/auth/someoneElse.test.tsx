import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LOGOUT_MARKER_KEY,
  SIGNED_IN_USER_KEY,
  currentUserId,
  getAccessToken,
  getTender,
  startSession,
} from "../api/client";
import type { GateResponse } from "../api/client";
import { GateDecisionPanel } from "../components/GateDecisionPanel";
import { openGate } from "../gates/testGates";
import { AppShell } from "../shell/AppShell";
import { useAnnounce } from "../shell/announce";
import { readRememberedPerson, rememberPerson } from "../signin/rememberedPerson";
import { SignInScreens } from "../signin/SignInScreens";
import { AuthProvider } from "./AuthContext";
import { RequireAuth } from "./RequireAuth";
import { accessTokenOf, person } from "./testPeople";

// What a person sees when somebody else signs in on the same browser. The real
// provider, guard, sign-in page, shell and client; only the network, and the
// other tab, are made up.

const ASHA = "u-asha";
const MEERA = "u-meera";
const A = accessTokenOf(ASHA);
const M = accessTokenOf(MEERA);
const NAMES: Record<string, string> = { [A]: "Asha", [M]: "Meera" };
const PEOPLE: Record<string, unknown> = {
  Asha: person({ id: ASHA, display_name: "Asha Rao" }),
  Meera: person({ id: MEERA, display_name: "Meera Iyer" }),
};
const SENTENCE = "You were signed out of this tab because someone else signed in on this browser.";

type Answer = (who: string) => Response | Promise<Response>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const meOf: Answer = (who) =>
  PEOPLE[who] ? json(200, PEOPLE[who]) : json(401, { detail: "Not authenticated" });

function held() {
  let answer: (response: Response) => void = () => {};
  const promise = new Promise<Response>((resolve) => (answer = resolve));
  return { promise, answer: (response: Response) => act(async () => answer(response)) };
}
// Everything already on its way arrives.
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

let sent: string[];
let answers: Record<string, Answer>;
const calls = (path: string) => sent.filter((one) => one.startsWith(path));

beforeEach(() => {
  // jsdom has none, and no layout to observe.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  sent = [];
  answers = {
    "/auth/me": meOf,
    "/auth/refresh": () => json(200, { access_token: M }),
    "/auth/login": () => json(200, { access_token: M }),
    "/tenders/t1": () => json(200, { name: "Kaveri Metro" }),
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(url);
    const { Authorization } = init.headers as Record<string, string | undefined>;
    const who = NAMES[Authorization?.replace("Bearer ", "") ?? ""] ?? "nobody";
    sent.push(`${pathname} as ${who}`);
    return answers[pathname](who);
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

const SIGN_OFF = {
  ...openGate(),
  gate_type: "final_readiness",
  send_back_steps: ["requirements", "pricing"],
  summary: { ready: false, blockers: [], counts: null, degraded_stages: [] },
} as unknown as GateResponse;

function Review() {
  const announce = useAnnounce();
  return (
    <main>
      <GateDecisionPanel gate={SIGN_OFF} onDecided={() => {}} />
      <button onClick={() => announce("Saved for Asha")}>Announce</button>
    </main>
  );
}

function Home() {
  return (
    <main>
      the home page <Link to="/review">To the review</Link>
    </main>
  );
}

function WhereAmI() {
  return <p data-testid="path">{useLocation().pathname}</p>;
}

// A page load: what is in the tab's storage is all that is left of the last.
function load(entry: string | { pathname: string; state: unknown } = "/review") {
  cleanup();
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <AuthProvider>
        <SignInScreens />
        <Routes>
          <Route path="/sign-in" element={null} />
          <Route
            element={
              <RequireAuth>
                <AppShell />
              </RequireAuth>
            }
          >
            <Route path="/" element={<Home />} />
            <Route path="/review" element={<Review />} />
          </Route>
        </Routes>
        <WhereAmI />
      </AuthProvider>
    </MemoryRouter>,
  );
}

const shows = (name: string) => screen.findByRole("button", { name: new RegExp(`${name}$`) });

async function openAsAsha(entry?: string) {
  startSession(A);
  load(entry);
  await shows("Asha Rao");
  sent = [];
}

// What another tab's sign-in does to this one: the value, then the event.
function elsewhere(value: string | null) {
  if (value === null) localStorage.removeItem(SIGNED_IN_USER_KEY);
  else localStorage.setItem(SIGNED_IN_USER_KEY, value);
  return act(async () => {
    const init = { key: SIGNED_IN_USER_KEY, newValue: value };
    window.dispatchEvent(new StorageEvent("storage", init));
  });
}

function expectSignedOutWithTheSentence() {
  expect(screen.getByTestId("path")).toHaveTextContent("/sign-in");
  expect(screen.getByRole("status")).toHaveTextContent(SENTENCE);
  expect(screen.queryByText(/Asha|Meera/)).toBeNull();
  expect(getAccessToken()).toBeNull();
  // Either would sign Meera out.
  expect(calls("/auth/logout")).toEqual([]);
  expect(localStorage.getItem(LOGOUT_MARKER_KEY)).toBeNull();
}

async function logIn() {
  const form = screen.getByLabelText("Email").closest("form")!;
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "m@example.com" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "a-password" } });
  await act(async () => void fireEvent.submit(form));
}

describe("somebody else signs in in another tab", () => {
  it("signs this one out at once, and it asks the API nothing", async () => {
    await openAsAsha();
    await elsewhere(MEERA);

    expectSignedOutWithTheSentence();
    expect(sent).toEqual([]);
  });

  it("does not greet whoever this browser remembers, who may be them", async () => {
    await openAsAsha();
    const meera = { email: "m@example.com", name: "Meera Iyer", organisation: "Iyer Works" };
    rememberPerson(meera);
    await elsewhere(MEERA);

    expectSignedOutWithTheSentence();
    expect(screen.getByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByLabelText("Email")).toHaveValue("");
    expect(document.body).not.toHaveTextContent(/Iyer|m@example\.com/);
    // Theirs, so this tab leaves it alone.
    expect(readRememberedPerson()).toEqual(meera);

    // The same after a reload.
    load("/review");
    await settled();
    expectSignedOutWithTheSentence();
    expect(document.body).not.toHaveTextContent(/Iyer|m@example\.com/);
  });

  it.each<[string, string | null]>([
    ["the same person signed in again", ASHA],
    ["the value was taken away", null],
  ])("changes nothing when %s", async (_case, value) => {
    await openAsAsha();
    await elsewhere(value);
    await settled();

    expect(await shows("Asha Rao")).toBeInTheDocument();
    expect(currentUserId()).toBe(ASHA);
  });

  it("goes by who is signed in now, not by an older message", async () => {
    await openAsAsha();
    // Meera was first, and Asha signed in again before this tab heard of it.
    act(() => {
      const init = { key: SIGNED_IN_USER_KEY, newValue: MEERA };
      window.dispatchEvent(new StorageEvent("storage", init));
    });
    await settled();

    expect(await shows("Asha Rao")).toBeInTheDocument();
  });

  it("says nothing on a sign-in page where nobody was signed in", async () => {
    answers["/auth/refresh"] = () => json(401, {});
    load("/sign-in");
    await settled();
    await elsewhere(MEERA);

    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByLabelText("Email")).toBeInTheDocument();
  });
});

describe("a refresh that brings somebody else", () => {
  it("shows the sign-in page with the sentence", async () => {
    await openAsAsha();
    answers["/tenders/t1"] = () => json(401, {});
    await act(() => getTender("t1").catch(() => {}));

    expectSignedOutWithTheSentence();
    expect(sent).toEqual(["/tenders/t1 as Asha", "/auth/refresh as nobody"]);
  });

  it("does so when it is the quiet re-read of who is signed in that needed it", async () => {
    await openAsAsha();
    answers["/auth/me"] = (who) => (who === "Asha" ? json(401, {}) : meOf(who));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000);
    await act(async () => void window.dispatchEvent(new Event("focus")));
    await settled();

    expectSignedOutWithTheSentence();
    expect(sent).toEqual(["/auth/me as Asha", "/auth/refresh as nobody"]);
  });
});

describe("a page load", () => {
  it("keeps the signed-out tab on the sign-in page, and asks for nobody", async () => {
    await openAsAsha();
    await elsewhere(MEERA);

    load({ pathname: "/sign-in", state: { from: "/review" } });
    await settled();
    expectSignedOutWithTheSentence();

    // Also where a link opens a page in it.
    load("/review");
    await settled();
    expectSignedOutWithTheSentence();
    expect(sent).toEqual([]);
  });

  it("signs out a tab that heard nothing while it was asleep", async () => {
    startSession(A);
    localStorage.setItem(SIGNED_IN_USER_KEY, MEERA);
    load();
    await settled();

    expectSignedOutWithTheSentence();
    expect(sent).toEqual([]);

    // And the next load, too, whoever is named by then.
    localStorage.removeItem(SIGNED_IN_USER_KEY);
    load();
    await settled();
    expectSignedOutWithTheSentence();
    expect(sent).toEqual([]);
  });

  it.each<[string, () => void]>([
    ["the last to sign in is the same person", () => {}],
    ["nobody is named", () => localStorage.removeItem(SIGNED_IN_USER_KEY)],
  ])("keeps a person signed in when %s", async (_case, change) => {
    startSession(A);
    change();
    load();

    expect(await shows("Asha Rao")).toBeInTheDocument();
    expect(sent[0]).toBe("/auth/me as Asha");
  });

  it("restores whoever is signed in, in a tab that has nobody", async () => {
    load();

    expect(await shows("Meera Iyer")).toBeInTheDocument();
    expect(screen.getByTestId("path")).toHaveTextContent("/review");
  });

  it("keeps them signed in at the next one, whoever was named before", async () => {
    // Meera signed in where the id was not written: an older version of the app.
    localStorage.setItem(SIGNED_IN_USER_KEY, ASHA);
    load();
    expect(await shows("Meera Iyer")).toBeInTheDocument();
    expect(localStorage.getItem(SIGNED_IN_USER_KEY)).toBe(MEERA);

    load();
    expect(await shows("Meera Iyer")).toBeInTheDocument();
  });
});

describe("signing in on the tab that was signed out", () => {
  const atOnce = async () => {
    await openAsAsha("/review");
    await elsewhere(MEERA);
  };
  const atALoad = async () => {
    startSession(A);
    localStorage.setItem(SIGNED_IN_USER_KEY, MEERA);
    load("/review");
    await settled();
  };

  it.each<[string, () => Promise<void>]>([
    ["at once", atOnce],
    ["at a page load", atALoad],
  ])("starts at Home, not on the last person's page: signed out %s", async (_when, signedOut) => {
    await signedOut();
    await logIn();

    expect(await shows("Meera Iyer")).toBeInTheDocument();
    expect(screen.getByText("the home page")).toBeInTheDocument();
    expect(screen.queryByText(SENTENCE)).toBeNull();
    load();
    expect(await shows("Meera Iyer")).toBeInTheDocument();
  });

  it("leaves nothing of the last person's: the note, the box, the step, the words said", async () => {
    const note = () => screen.getByRole("textbox");
    const box = () => screen.getByRole("checkbox", { name: "Waive outstanding blockers" });
    const step = () => screen.getByRole("radio", { name: "Pricing" });
    const said = () => screen.getAllByRole("status").map((one) => one.textContent);
    await openAsAsha();
    fireEvent.change(note(), { target: { value: "Half a reason" } });
    fireEvent.click(box());
    fireEvent.click(step());
    fireEvent.click(screen.getByRole("button", { name: "Announce" }));
    expect(said()).toContain("Saved for Asha");
    expect(box()).toBeChecked();

    await elsewhere(MEERA);
    await logIn();
    await shows("Meera Iyer");
    fireEvent.click(screen.getByRole("link", { name: "To the review" }));

    expect(note()).toHaveValue("");
    expect(box()).not.toBeChecked();
    expect(step()).not.toBeChecked();
    expect(said().join("")).toBe("");
  });
});

describe("an answer about who is signed in that comes late", () => {
  const signedOutElsewhere = () =>
    act(async () => {
      const init = { key: LOGOUT_MARKER_KEY, newValue: "now" };
      window.dispatchEvent(new StorageEvent("storage", init));
    });

  it.each<[string, () => Response]>([
    ["names the person", () => json(200, PEOPLE.Asha)],
    ["is a refusal", () => json(403, {})],
    ["is an error", () => json(400, {})],
  ])("changes nothing once the session has ended, when it %s", async (_case, answer) => {
    startSession(A);
    const me = held();
    answers["/auth/me"] = () => me.promise;
    load();
    await signedOutElsewhere();
    await me.answer(answer());
    await settled();

    expect(screen.getByTestId("path")).toHaveTextContent("/sign-in");
    expect(screen.queryByText(/Asha/)).toBeNull();
    expect(calls("/auth/refresh")).toEqual([]);
  });

  it.each<[string, () => Response]>([
    ["names the last person", () => json(200, PEOPLE.Asha)],
    ["is a refusal", () => json(403, {})],
    ["is an error", () => json(400, {})],
  ])("leaves the next person's session alone, when it %s", async (_case, answer) => {
    startSession(A);
    const me = held();
    answers["/auth/me"] = (who) => (who === "Asha" ? me.promise : meOf(who));
    load();
    await elsewhere(MEERA);
    await logIn();
    await shows("Meera Iyer");
    await me.answer(answer());
    await settled();

    expect(await shows("Meera Iyer")).toBeInTheDocument();
    expect(currentUserId()).toBe(MEERA);
  });

  it("is not asked for again once the session has ended", async () => {
    vi.useFakeTimers();
    startSession(A);
    answers["/auth/me"] = () => json(503, {});
    load();
    await act(() => vi.advanceTimersByTimeAsync(500));
    await signedOutElsewhere();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    vi.useRealTimers();

    expect(sent).toEqual(["/auth/me as Asha"]);
  });

  it("restores nobody once another tab has signed out", async () => {
    vi.useFakeTimers();
    answers["/auth/refresh"] = () => json(503, {});
    load();
    await act(() => vi.advanceTimersByTimeAsync(500));
    await signedOutElsewhere();
    answers["/auth/refresh"] = () => json(200, { access_token: M });
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    vi.useRealTimers();

    expect(getAccessToken()).toBeNull();
    expect(calls("/auth/refresh")).toHaveLength(1);
  });
});

it("a restore that fails after somebody has signed in leaves them there", async () => {
  const restore = held();
  answers["/auth/refresh"] = () => restore.promise;
  load("/sign-in");
  await logIn();
  await shows("Meera Iyer");
  await restore.answer(json(401, {}));
  await settled();

  expect(await shows("Meera Iyer")).toBeInTheDocument();
  expect(currentUserId()).toBe(MEERA);
});

it("a sign-in over somebody the tab was still restoring never opens as them", async () => {
  // A new tab: the sign-in page shows while the cookie, Meera's, is tried.
  const restore = held();
  const login = held();
  const me = held();
  answers["/auth/refresh"] = () => restore.promise;
  answers["/auth/login"] = () => login.promise;
  load("/sign-in");
  await logIn();
  // Meera's account is read, but a password is on its way: the form waits.
  await restore.answer(json(200, { access_token: M }));
  await settled();
  expect(calls("/auth/me")).toEqual(["/auth/me as Meera"]);
  expect(screen.getByRole("button", { name: "Signing in..." })).toBeInTheDocument();

  answers["/auth/me"] = () => me.promise;
  await login.answer(json(200, { access_token: A }));
  await settled();
  expect(currentUserId()).toBe(ASHA);
  // Not opened with the account it still had, and that one is not remembered.
  expect(screen.getByTestId("path")).toHaveTextContent("/sign-in");
  expect(readRememberedPerson()).toBeNull();

  await me.answer(json(200, PEOPLE.Asha));
  expect(await shows("Asha Rao")).toBeInTheDocument();
  expect(readRememberedPerson()?.name).toBe("Asha Rao");
});

it("a person signing in again over themselves does not wait for their account twice", async () => {
  const restore = held();
  const login = held();
  answers["/auth/refresh"] = () => restore.promise;
  answers["/auth/login"] = () => login.promise;
  load("/sign-in");
  await logIn();
  await restore.answer(json(200, { access_token: M }));
  await settled();
  answers["/auth/me"] = () => held().promise;
  await login.answer(json(200, { access_token: M }));
  await settled();

  const header = within(screen.getByRole("banner"));
  expect(header.getByRole("button", { name: /Meera Iyer$/ })).toBeInTheDocument();
});
