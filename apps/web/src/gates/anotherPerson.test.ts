import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearTokens,
  currentUserId,
  getAccessToken,
  logout,
  me,
  startSession,
} from "../api/client";
import { accessTokenOf } from "../auth/testPeople";
import { checkDecision, settleDecision } from "./settleDecision";
import type { DecisionBody, DecisionEnd, Sender } from "./settleDecision";
import { GATE_ID, ME, decidedGate, decider, openGate } from "./testGates";

// A decision still being sent when its sender signs out and somebody else signs
// in on the same tab. The client is the real one, and only the network is made
// up, so what is checked is the token each request carries.

const OTHER = "u-other";
const BODY: DecisionBody = { decision: "approve", notes: null, waive: false };

type Answer = () => Response | Promise<Response>;
const json = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status });
const lost: Answer = () => Promise.reject(new TypeError("Failed to fetch"));
const running = json(409, { error: { code: "IDEMPOTENCY_IN_PROGRESS", message: "Wait." } });
const refused = json(409, { error: { code: "SEND_BACK_LIMIT_REACHED", message: "No." } });
const expired = json(401, { detail: "Invalid or expired token" });
const saved = json(200, decidedGate(decider(ME, "Pat Person")));

const A = accessTokenOf(ME);
const A_AGAIN = accessTokenOf(ME, 1);
const B = accessTokenOf(OTHER);
const NAMES: Record<string, string> = { [A]: "A", [A_AGAIN]: "A, again", [B]: "B" };

// What was sent or read about the review, and as whom.
let requests: string[];
// The decision's answers, in order. After the last, the connection is lost.
let answers: Answer[];
let stop: AbortController;
let sender: Sender;
// The token a refresh brings.
let renewed: string;

beforeEach(() => {
  vi.useFakeTimers();
  requests = [];
  answers = [];
  renewed = A_AGAIN;
  stop = new AbortController();
  sender = { userId: ME, stop: stop.signal };
  startSession(A);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    if (url.endsWith("/auth/logout")) return new Response(null, { status: 204 });
    if (url.endsWith("/auth/refresh")) return json(200, { access_token: renewed })();
    const { Authorization } = init.headers as Record<string, string | undefined>;
    const who = NAMES[Authorization?.replace("Bearer ", "") ?? ""] ?? "nobody";
    if (url.endsWith("/auth/me")) {
      return who === "A" ? expired() : json(200, {})();
    }
    requests.push(`${init.method === "POST" ? "decide" : "read"} as ${who}`);
    return init.method === "POST" ? (answers.shift() ?? lost)() : json(200, openGate())();
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  clearTokens();
  localStorage.clear();
  sessionStorage.clear();
});

function send() {
  const result: { end?: DecisionEnd | null } = {};
  void settleDecision(GATE_ID, BODY, "key-1", sender).then((end) => (result.end = end));
  return result;
}
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

async function switchPeople() {
  await logout();
  startSession(B);
}

describe("somebody else signs in on the tab", () => {
  it.each([
    ["after the first", 500, 1],
    ["after the second", 1_500, 2],
  ])("while a lost decision waits to be tried again: %s", async (_case, at, sent) => {
    const result = send();
    await after(at);
    expect(requests).toEqual(Array(sent).fill("decide as A"));
    await switchPeople();
    await after(60_000);
    expect(requests).toEqual(Array(sent).fill("decide as A"));
    expect(result.end).toBeNull();
  });

  it.each([
    ["the first wait", 500, 1],
    ["a later wait", 4_000, 3],
  ])("while an earlier attempt is still running: %s", async (_case, at, sent) => {
    answers = Array(6).fill(running);
    const result = send();
    await after(at);
    expect(requests).toEqual(Array(sent).fill("decide as A"));
    await switchPeople();
    await after(60_000);
    expect(requests).toEqual(Array(sent).fill("decide as A"));
    expect(result.end).toBeNull();
  });

  it("before the review is read again", async () => {
    let answer: (response: Response) => void = () => {};
    answers = [() => new Promise((resolve) => (answer = resolve))];
    const result = send();
    await after(0);
    await switchPeople();
    answer(await refused());
    await after(60_000);
    expect(requests).toEqual(["decide as A"]);
    expect(result.end).toBeNull();
  });

  it("while the decision is out, which is then answered that its token expired", async () => {
    let answer: (response: Response) => void = () => {};
    answers = [() => new Promise((resolve) => (answer = resolve)), saved];
    const result = send();
    await after(0);
    await switchPeople();
    answer(await expired());
    await after(60_000);
    expect(requests).toEqual(["decide as A"]);
    expect(result.end).toBeNull();
    expect(getAccessToken()).toBe(B);
  });

  it("in another tab, whose token the decision's own refresh then brings", async () => {
    answers = [expired, saved];
    renewed = B;
    const result = send();
    await after(60_000);
    expect(requests).toEqual(["decide as A"]);
    expect(result.end).toBeNull();
    expect(getAccessToken()).toBeNull();
  });

  it("before Check again", async () => {
    await switchPeople();
    expect(await checkDecision(GATE_ID, BODY, sender)).toBeNull();
    expect(requests).toEqual([]);
  });
});

it("sends and reads nothing when nobody is signed in any more", async () => {
  const result = send();
  await after(500);
  await logout();
  await after(60_000);
  expect(await checkDecision(GATE_ID, BODY, sender)).toBeNull();
  expect(requests).toEqual(["decide as A"]);
  expect(result.end).toBeNull();
});

describe("the same person goes on", () => {
  it("when the resend itself gets them a new token", async () => {
    answers = [lost, expired, saved];
    const result = send();
    await after(60_000);
    expect(requests).toEqual(["decide as A", "decide as A", "decide as A, again"]);
    expect(result.end).toMatchObject({ kind: "saved" });
  });

  it("when another request gets one while the decision waits", async () => {
    answers = [running, refused];
    const result = send();
    await after(500);
    await me();
    expect(getAccessToken()).toBe(A_AGAIN);
    await after(60_000);
    expect(requests).toEqual(["decide as A", "decide as A, again", "read as A, again"]);
    expect(result.end).toMatchObject({ kind: "refused" });
    expect(await checkDecision(GATE_ID, BODY, sender)).toMatchObject({ kind: "not-saved" });
  });
});

it("stops at once when it is told to, whoever is signed in", async () => {
  answers = Array(6).fill(running);
  const result = send();
  await after(500);
  stop.abort();
  await after(0);
  expect(result.end).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  expect(await checkDecision(GATE_ID, BODY, sender)).toBeNull();
  expect(requests).toEqual(["decide as A"]);
});

describe("whose token it is", () => {
  it("is read from the token, whatever its letters", () => {
    // These come out of base64 with both letters that base64url replaces, twice.
    const odd = "???~~~???~~~";
    expect(accessTokenOf(odd).split(".")[1]).toContain("Pz8_fn5-Pz8_fn5-");
    startSession(accessTokenOf(odd));
    expect(currentUserId()).toBe(odd);
  });

  it.each([
    ["not a token", "fake-access-token"],
    ["not readable", "a.%%%.c"],
    ["without a person", `a.${btoa("{}")}.c`],
  ])("is nobody's when it is %s", (_case, token) => {
    startSession(token);
    expect(currentUserId()).toBeNull();
  });

  it("is nobody's with no token", () => {
    clearTokens();
    expect(currentUserId()).toBeNull();
  });
});
