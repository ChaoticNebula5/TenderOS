import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { accessTokenOf } from "../auth/testPeople";
import {
  ApiError,
  LOGOUT_MARKER_KEY,
  SIGNED_IN_USER_KEY,
  createWorkflowRun,
  currentUserId,
  endIfSomeoneElseSignedIn,
  fetchDocumentFile,
  getAccessToken,
  getTender,
  logout,
  setSessionExpiredHandler,
  signedOutForSomeoneElse,
  startSession,
  uploadDocumentWithProgress,
} from "./client";
import { installFakeXhr } from "./testXhr";

// A tab acts for one person. Asha is signed in on it, and Meera signs in on the
// same browser, whose refresh cookie every tab shares. The client is the real
// one and only the network is made up, so what is checked is whose token each
// request carries, and what is left in the tab.

const ASHA = "u-asha";
const MEERA = "u-meera";
const A = accessTokenOf(ASHA);
const A_AGAIN = accessTokenOf(ASHA, 1);
const M = accessTokenOf(MEERA);
const NAMES: Record<string, string> = { [A]: "Asha", [A_AGAIN]: "Asha, again", [M]: "Meera" };

type Answer = () => Response | Promise<Response>;
const json = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status });
const refused = json(401, { detail: "Invalid or expired token" });
const renewedAs = (token: string) => json(200, { access_token: token });
const good = json(200, { name: "Kaveri Metro" });

// An answer that comes when the test says.
function held() {
  let answer: (from: Answer) => void = () => {};
  const promise = new Promise<Response>((resolve) => (answer = (from) => resolve(from())));
  return { promise, answer };
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

let sent: string[];
// What a request and a refresh are answered, in order; the last one stays.
let answers: Answer[];
let refreshes: Answer[];
let logoutAnswer: Answer;
const ended = vi.fn();
const next = (queue: Answer[]) => (queue.length > 1 ? queue.shift()! : queue[0])();
const calls = (path: string) => sent.filter((one) => one.startsWith(path));

beforeEach(() => {
  sent = [];
  answers = [refused, good];
  refreshes = [renewedAs(M)];
  logoutAnswer = () => new Response(null, { status: 204 });
  ended.mockReset();
  startSession(A);
  setSessionExpiredHandler(ended);
  const network = async (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(url);
    const { Authorization } = init.headers as Record<string, string | undefined>;
    const who = NAMES[Authorization?.replace("Bearer ", "") ?? ""] ?? "nobody";
    sent.push(`${pathname} as ${who}`);
    if (pathname === "/auth/refresh") return next(refreshes);
    if (pathname === "/auth/logout") return logoutAnswer();
    return next(answers);
  };
  vi.stubGlobal("fetch", network);
  // A file goes by XMLHttpRequest (client.ts, xhrTransport), answered from the
  // same place.
  installFakeXhr(network);
});

afterEach(() => {
  setSessionExpiredHandler(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
  // Only where a test put one in; jsdom has none.
  delete (navigator as { locks?: unknown }).locks;
  localStorage.clear();
  sessionStorage.clear();
});

// The status a request was answered with, or 200.
const status = (request: Promise<unknown>) =>
  request.then(
    () => 200,
    (err: unknown) => (err instanceof ApiError ? err.status : String(err)),
  );

describe("a refresh that brings another person's token", () => {
  it.each<[string, string, () => Promise<unknown>]>([
    ["a read", "/tenders/t1", () => getTender("t1")],
    ["a write", "/tenders/t1/workflow-runs", () => createWorkflowRun("t1", "key-1")],
    [
      "an upload",
      "/tenders/t1/documents",
      () => uploadDocumentWithProgress("t1", new File(["x"], "rfp.pdf"), {}),
    ],
    ["a file", "/documents/d1/file", () => fetchDocumentFile("d1")],
  ])("is not stored, and %s is not sent again", async (_what, path, request) => {
    expect(await status(request())).toBe(401);

    expect(sent).toEqual([`${path} as Asha`, "/auth/refresh as nobody"]);
    expect(getAccessToken()).toBeNull();
  });

  it("ends the session in this tab only", async () => {
    await status(getTender("t1"));

    expect(ended).toHaveBeenCalledTimes(1);
    expect(signedOutForSomeoneElse()).toBe(true);
    // Either of these would sign Meera out.
    expect(calls("/auth/logout")).toEqual([]);
    expect(localStorage.getItem(LOGOUT_MARKER_KEY)).toBeNull();
  });

  it("ends it once, for every request that was waiting", async () => {
    answers = [refused, refused, good];

    const both = await Promise.all([status(getTender("t1")), status(getTender("t2"))]);

    expect(both).toEqual([401, 401]);
    expect(calls("/tenders")).toEqual(["/tenders/t1 as Asha", "/tenders/t2 as Asha"]);
    expect(calls("/auth/refresh")).toHaveLength(1);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("is refused after a reload as well: the stored token still names its person", async () => {
    // A fresh copy of the client, as a page load gives.
    vi.resetModules();
    const reloaded = await import("./client");
    expect(reloaded.currentUserId()).toBe(ASHA);

    await reloaded.getTender("t1").catch(() => {});

    expect(sent).toEqual(["/tenders/t1 as Asha", "/auth/refresh as nobody"]);
    expect(reloaded.getAccessToken()).toBeNull();
    expect(reloaded.signedOutForSomeoneElse()).toBe(true);
  });
});

describe("a token that does not say whose it is", () => {
  it.each([
    ["brought by a refresh", A, "opaque"],
    ["held by the tab", "opaque", A],
    ["both", "opaque", "opaque-again"],
  ])("ends the session, with no word of anybody else: %s", async (_case, mine, theirs) => {
    startSession(mine);
    refreshes = [renewedAs(theirs)];

    expect(await status(getTender("t1"))).toBe(401);

    expect(calls("/tenders")).toHaveLength(1);
    expect(getAccessToken()).toBeNull();
    expect(ended).toHaveBeenCalledTimes(1);
    expect(signedOutForSomeoneElse()).toBe(false);
  });
});

describe("a request whose session has ended", () => {
  const ENDINGS: [string, () => Promise<void> | void, string | null][] = [
    ["they signed out", () => logout(), null],
    ["they signed out and Meera signed in here", () => logout().then(() => startSession(M)), M],
    ["they signed out and in again", () => logout().then(() => startSession(A_AGAIN)), A_AGAIN],
    [
      "Meera signed in in another tab",
      () => {
        localStorage.setItem(SIGNED_IN_USER_KEY, MEERA);
        endIfSomeoneElseSignedIn();
      },
      null,
    ],
    [
      "another request found the session over",
      async () => {
        const last = answers;
        answers = [refused];
        sessionStorage.removeItem("tenderos_access_token");
        await status(getTender("other"));
        answers = last;
      },
      null,
    ],
  ];

  async function endsDuring(end: () => Promise<void> | void, answer: () => void) {
    await tick();
    await end();
    const timesEnded = ended.mock.calls.length;
    answer();
    return async (request: Promise<unknown>, token: string | null) => {
      expect(await request).toBe(401);
      // Nothing it does touches the session that came after.
      expect(getAccessToken()).toBe(token);
      expect(ended).toHaveBeenCalledTimes(timesEnded);
    };
  }

  it.each(ENDINGS)("is not sent again, nor refreshed for: %s", async (_case, end, token) => {
    const first = held();
    answers = [() => first.promise, good];
    const request = status(getTender("t1"));
    const check = await endsDuring(end, () => first.answer(refused));

    await check(request, token);
    expect(calls("/tenders/t1")).toEqual(["/tenders/t1 as Asha"]);
    expect(calls("/auth/refresh")).toEqual([]);
  });

  it.each(ENDINGS)(
    "is not sent again after the refresh it waits for: %s",
    async (_c, end, token) => {
      const refresh = held();
      refreshes = [() => refresh.promise];
      const request = status(getTender("t1"));
      const check = await endsDuring(end, () => refresh.answer(renewedAs(A_AGAIN)));

      await check(request, token);
      expect(calls("/tenders/t1")).toEqual(["/tenders/t1 as Asha"]);
    },
  );

  it.each(ENDINGS)("ends nothing when that refresh is refused: %s", async (_case, end, token) => {
    const refresh = held();
    refreshes = [() => refresh.promise];
    const request = status(getTender("t1"));
    const check = await endsDuring(end, () => refresh.answer(refused));

    await check(request, token);
  });

  it.each(ENDINGS)("ends nothing when its second 401 comes late: %s", async (_case, end, token) => {
    const second = held();
    refreshes = [renewedAs(A_AGAIN)];
    answers = [refused, () => second.promise];
    const request = status(getTender("t1"));
    const check = await endsDuring(end, () => second.answer(refused));

    await check(request, token);
    expect(calls("/tenders/t1")).toEqual(["/tenders/t1 as Asha", "/tenders/t1 as Asha, again"]);
  });

  it("is not sent again when it ends between the refresh and the second attempt", async () => {
    // The lock hands its result on a moment after the refresh is done.
    const locks = {
      request: async (_name: string, work: () => Promise<unknown>) => {
        const result = await work();
        startSession(M);
        return result;
      },
    };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    refreshes = [renewedAs(A_AGAIN)];

    expect(await status(getTender("t1"))).toBe(401);

    expect(calls("/tenders/t1")).toEqual(["/tenders/t1 as Asha"]);
    expect(getAccessToken()).toBe(M);
  });
});

it("a request with no token starts no refresh, though somebody else has signed in by then", async () => {
  // Asha's sign-out waits for its answer, and their screen still polls.
  const answer = held();
  logoutAnswer = () => answer.promise;
  void logout();
  // Meera signs in in another tab, which takes the log out marker away.
  localStorage.removeItem(LOGOUT_MARKER_KEY);

  expect(await status(getTender("t1"))).toBe(401);

  expect(sent).toEqual(["/auth/logout as nobody", "/tenders/t1 as nobody"]);
  expect(currentUserId()).toBeNull();
  expect(ended).toHaveBeenCalledTimes(1);
  answer.answer(() => new Response(null, { status: 204 }));
});

describe("what a sign-in tells the other tabs", () => {
  const signedInUser = () => localStorage.getItem(SIGNED_IN_USER_KEY);

  it("is who signed in, and never their token", () => {
    expect(signedInUser()).toBe(ASHA);
    startSession(M);
    expect(signedInUser()).toBe(MEERA);
    expect(Object.values({ ...localStorage }).join()).not.toContain(M);
  });

  it("is nothing when the token does not say, and nobody older is left there", () => {
    startSession("opaque");
    expect(signedInUser()).toBeNull();
  });

  it("is nothing when it cannot be written: the sign-in works, and nobody older is left", () => {
    const write = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === SIGNED_IN_USER_KEY) throw new DOMException("full", "QuotaExceededError");
      write.call(this, key, value);
    });

    startSession(M);

    expect(currentUserId()).toBe(MEERA);
    expect(signedInUser()).toBeNull();
    // With Asha's id still there, every page load would sign Meera out.
    expect(endIfSomeoneElseSignedIn()).toBe(false);
    expect(currentUserId()).toBe(MEERA);
  });
});

describe("a tab asking whether somebody else has signed in", () => {
  it("ends its session when they have, and not twice", () => {
    localStorage.setItem(SIGNED_IN_USER_KEY, MEERA);

    expect(endIfSomeoneElseSignedIn()).toBe(true);
    expect(getAccessToken()).toBeNull();
    expect(signedOutForSomeoneElse()).toBe(true);
    expect(ended).toHaveBeenCalledTimes(1);

    expect(endIfSomeoneElseSignedIn()).toBe(false);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });

  it("ends it even when that cannot be noted down", () => {
    localStorage.setItem(SIGNED_IN_USER_KEY, MEERA);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });

    expect(() => endIfSomeoneElseSignedIn()).toThrow();
    expect(getAccessToken()).toBeNull();
  });

  it.each<[string, () => void]>([
    ["the same person signed in again", () => localStorage.setItem(SIGNED_IN_USER_KEY, ASHA)],
    ["nobody is named", () => localStorage.removeItem(SIGNED_IN_USER_KEY)],
  ])("goes on when %s", (_case, change) => {
    change();

    expect(endIfSomeoneElseSignedIn()).toBe(false);
    expect(getAccessToken()).toBe(A);
    expect(signedOutForSomeoneElse()).toBe(false);
    expect(ended).not.toHaveBeenCalled();
  });

  it("forgets that somebody else did once a person signs in on it", () => {
    localStorage.setItem(SIGNED_IN_USER_KEY, MEERA);
    endIfSomeoneElseSignedIn();
    startSession(A_AGAIN);

    expect(signedOutForSomeoneElse()).toBe(false);
    expect(currentUserId()).toBe(ASHA);
  });
});
