import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getAccessToken, getTender, startSession } from "../api/client";
import type { MeResponse, PermissionAction } from "../api/client";
import { AuthProvider } from "./AuthContext";
import type { AuthState } from "./authContextValue";
import { organizationKey } from "./organizationChoice";
import { membership, person } from "./testPeople";
import { useAuth } from "./useAuth";
import { useCan } from "./useCan";

// PR 69: /auth/me is read again on window focus and after a 403, so a role an
// admin changed reaches an open tab. The real AuthProvider and client, with
// only fetch and the clock replaced. No browser test covers the focus half:
// headless Chromium sends no focus event when a tab is returned to.

const ME = "/auth/me";
const START = 1_800_000_000_000;

let now: number;
let auth: AuthState;
let calls: string[];
let answerMe: () => Response | Promise<Response>;
let answerLogout: () => Response | Promise<Response>;
// What a screen's own request gets.
let answerOthers: () => Response;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

const reads = () => calls.filter((path) => path === ME).length;

// One person, as a bid manager who may do `actions` in their organisations.
function inOrganizations(ids: string[], actions: PermissionAction[] = []): MeResponse {
  return person(
    {},
    ids.map((id) => membership({ organization_id: id, organization_name: id, actions })),
  );
}

const MAY_NOT = inOrganizations(["org-1", "org-2"]);
const MAY = inOrganizations(["org-1", "org-2"], ["create_bid"]);

function Screen() {
  auth = useAuth();
  const canCreateBid = useCan("create_bid");
  if (auth.meResponse === undefined) return <p>loading</p>;
  if (auth.meResponse === null) return <p>signed out</p>;
  return (
    <p>
      {auth.organizationId}: {canCreateBid ? "may create a bid" : "may not create a bid"}
    </p>
  );
}

async function openSignedInTab(answer: MeResponse = MAY_NOT) {
  answerMe = () => json(200, answer);
  render(
    <AuthProvider>
      <Screen />
    </AuthProvider>,
  );
  await screen.findByText(/org-/);
  calls = [];
}

// Comes back to the window `seconds` after the tab last read /auth/me.
async function focusAfter(seconds: number) {
  now += seconds * 1000;
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
}

// A screen's request, refused.
async function refusedRequest() {
  await act(async () => {
    await getTender("t9").catch(() => {});
  });
}

// Gives an answer that should change nothing every chance to.
const settled = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

beforeEach(() => {
  now = START;
  calls = [];
  answerLogout = () => new Response(null, { status: 204 });
  answerOthers = () => json(403, { detail: "Not allowed" });
  vi.spyOn(Date, "now").mockImplementation(() => now);
  startSession("access-1");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const { pathname } = new URL(input);
      calls.push(pathname);
      if (pathname === ME) return answerMe();
      if (pathname === "/auth/refresh") return json(401, { detail: "Expired" });
      if (pathname === "/auth/logout") return answerLogout();
      return answerOthers();
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("when /auth/me is read again", () => {
  it("is on focus, once the last read is over 60 seconds old", async () => {
    await openSignedInTab();

    await focusAfter(60);
    expect(reads()).toBe(0);
    await focusAfter(1);
    expect(reads()).toBe(1);
    // Counted from that read, not from the first.
    await focusAfter(60);
    expect(reads()).toBe(1);
    await focusAfter(1);
    expect(reads()).toBe(2);
  });

  it("is at once after a 403, then at most every 30 seconds", async () => {
    await openSignedInTab();

    await refusedRequest();
    expect(reads()).toBe(1);
    now += 29_000;
    await refusedRequest();
    expect(reads()).toBe(1);
    now += 1_000;
    await refusedRequest();
    expect(reads()).toBe(2);
  });

  it("is not after any other refusal", async () => {
    await openSignedInTab();
    for (const status of [400, 404, 409, 500]) {
      answerOthers = () => json(status, { detail: "No" });
      await refusedRequest();
    }
    await settled();

    expect(reads()).toBe(0);
  });

  it("is at once after the next person's first 403, however recent the last one's", async () => {
    await openSignedInTab();
    await refusedRequest();
    expect(reads()).toBe(1);

    startSession("access-2");
    await act(() => auth.refresh());
    calls = [];
    await refusedRequest();

    expect(reads()).toBe(1);
  });

  it("is once, not again, when /auth/me itself answers 403", async () => {
    await openSignedInTab();
    answerMe = () => json(403, { detail: "Not allowed" });

    await focusAfter(61);
    await settled();

    expect(reads()).toBe(1);
    expect(screen.getByText("org-1: may not create a bid")).toBeInTheDocument();
  });

  it("is not while the first read is out, while one is running, or signed out", async () => {
    let answer: (response: Response) => void = () => {};
    answerMe = () => new Promise((resolve) => (answer = resolve));
    render(
      <AuthProvider>
        <Screen />
      </AuthProvider>,
    );
    await focusAfter(61);
    expect(reads()).toBe(1);
    await act(async () => answer(json(200, MAY_NOT)));
    await screen.findByText("org-1: may not create a bid");

    await focusAfter(61);
    await focusAfter(61);
    expect(reads()).toBe(2);
    await act(async () => answer(json(200, MAY_NOT)));

    await act(() => auth.logout());
    await screen.findByText("signed out");
    await focusAfter(61);
    expect(reads()).toBe(2);
  });

  it("is not while signing out is still under way", async () => {
    await openSignedInTab();
    let answer: (response: Response) => void = () => {};
    answerLogout = () => new Promise((resolve) => (answer = resolve));
    let signedOut: Promise<void> = Promise.resolve();
    act(() => {
      signedOut = auth.logout();
    });

    await focusAfter(61);

    expect(reads()).toBe(0);
    expect(screen.getByText("org-1: may not create a bid")).toBeInTheDocument();
    await act(async () => {
      answer(new Response(null, { status: 204 }));
      await signedOut;
    });
  });
});

describe("what the answer does", () => {
  it("changes what the person may do", async () => {
    await openSignedInTab(MAY_NOT);
    answerMe = () => json(200, MAY);

    await focusAfter(61);

    expect(await screen.findByText("org-1: may create a bid")).toBeInTheDocument();
  });

  it("changes nothing when it is the same, so no screen reloads", async () => {
    await openSignedInTab();
    const before = auth;

    await focusAfter(61);
    await settled();

    expect(reads()).toBe(1);
    expect(auth.meResponse).toBe(before.meResponse);
    expect(auth.selectOrganization).toBe(before.selectOrganization);
  });

  it.each<[string, () => Response]>([
    ["an error", () => json(500, {})],
    ["a refusal", () => json(403, {})],
    ["too many requests", () => json(429, {})],
    [
      "no answer",
      () => {
        throw new TypeError("Failed to fetch");
      },
    ],
  ])("leaves the person signed in with the list they had on %s", async (_what, answer) => {
    await openSignedInTab(MAY);
    answerMe = answer;

    await focusAfter(61);
    await settled();

    expect(reads()).toBe(1);
    expect(screen.getByText("org-1: may create a bid")).toBeInTheDocument();
    expect(getAccessToken()).toBe("access-1");
  });

  it("ends the session on a 401 that cannot be refreshed, as any request does", async () => {
    await openSignedInTab();
    answerMe = () => json(401, { detail: "Expired" });

    await focusAfter(61);

    expect(await screen.findByText("signed out")).toBeInTheDocument();
    expect(getAccessToken()).toBeNull();
  });
});

describe("an answer that comes late", () => {
  async function focusAndHoldTheAnswer() {
    let answer: (response: Response) => void = () => {};
    answerMe = () => new Promise((resolve) => (answer = resolve));
    await focusAfter(61);
    expect(reads()).toBe(1);
    return (body: MeResponse) => act(async () => answer(json(200, body)));
  }

  it("is dropped after signing out: the person stays signed out", async () => {
    await openSignedInTab();
    const answer = await focusAndHoldTheAnswer();
    await act(() => auth.logout());

    await answer(MAY);
    await settled();

    expect(screen.getByText("signed out")).toBeInTheDocument();
  });

  it("is dropped after the session has expired, which another request found first", async () => {
    await openSignedInTab();
    const answer = await focusAndHoldTheAnswer();
    answerOthers = () => json(401, { detail: "Expired" });
    await refusedRequest();
    expect(await screen.findByText("signed out")).toBeInTheDocument();

    await answer(MAY);
    await settled();

    expect(screen.getByText("signed out")).toBeInTheDocument();
  });

  it("is dropped after someone signs in again: it is the last session's", async () => {
    await openSignedInTab();
    const answerOld = await focusAndHoldTheAnswer();
    startSession("access-2");
    answerMe = () => json(200, inOrganizations(["org-3"]));
    await act(() => auth.refresh());
    expect(screen.getByText("org-3: may not create a bid")).toBeInTheDocument();

    await answerOld(MAY);
    await settled();

    expect(screen.getByText("org-3: may not create a bid")).toBeInTheDocument();
  });
});

describe("the organisation shown, when the answer changes", () => {
  // Another tab of this browser picks an organisation.
  const anotherTabPicks = (id: string) => localStorage.setItem(organizationKey("u1"), id);

  it("stays, although another tab has picked a different one since", async () => {
    await openSignedInTab(MAY_NOT);
    anotherTabPicks("org-2");
    answerMe = () => json(200, MAY);

    await focusAfter(61);

    expect(await screen.findByText("org-1: may create a bid")).toBeInTheDocument();
    expect(localStorage.getItem(organizationKey("u1"))).toBe("org-2");
  });

  it("stays, although the person who used this tab before picked a different one", async () => {
    await openSignedInTab(MAY_NOT);
    act(() => auth.selectOrganization("org-2"));

    const next = { ...MAY_NOT, user: { ...MAY_NOT.user, id: "u2" } };
    startSession("access-2");
    answerMe = () => json(200, next);
    await act(() => auth.refresh());
    expect(screen.getByText("org-1: may not create a bid")).toBeInTheDocument();

    answerMe = () => json(200, { ...MAY, user: next.user });
    await focusAfter(61);
    expect(await screen.findByText("org-1: may create a bid")).toBeInTheDocument();
  });

  it("becomes the first one when the person was taken out of it, and stays that", async () => {
    await openSignedInTab(MAY_NOT);
    act(() => auth.selectOrganization("org-2"));
    expect(screen.getByText("org-2: may not create a bid")).toBeInTheDocument();

    answerMe = () => json(200, inOrganizations(["org-1"]));
    await focusAfter(61);
    expect(await screen.findByText("org-1: may not create a bid")).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem(organizationKey("u1"))).toBe("org-1"));

    // Added back: the tab does not jump to it by itself.
    answerMe = () => json(200, MAY);
    await focusAfter(61);
    expect(await screen.findByText("org-1: may create a bid")).toBeInTheDocument();
  });
});
