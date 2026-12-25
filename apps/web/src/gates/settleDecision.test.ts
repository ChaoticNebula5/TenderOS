import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as apiClient from "../api/client";
import { accessTokenOf } from "../auth/testPeople";
import { checkDecision, settleDecision } from "./settleDecision";
import type { DecisionBody, Sender } from "./settleDecision";
import {
  DECIDED_AT,
  GATE_ID,
  ME,
  closedGate,
  decidedGate,
  decider,
  noConnection,
  openGate,
  refusal,
} from "./testGates";

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof apiClient>();
  return { ...actual, decideGate: vi.fn(), getGate: vi.fn() };
});

const decideGate = vi.mocked(apiClient.decideGate);
const getGate = vi.mocked(apiClient.getGate);

const PAT = decider(ME, "Pat Person");
const ASHA = decider("u-asha", "Asha Rao");
const APPROVE: DecisionBody = { decision: "approve", notes: null, waive: false };
const WITH_NOTE: DecisionBody = { ...APPROVE, notes: "Second note" };
// Signed in throughout. anotherPerson.test.ts is about one who is not.
const SENDER: Sender = { userId: ME, stop: new AbortController().signal };

let waits: number[];

beforeEach(() => {
  apiClient.startSession(accessTokenOf(ME));
  vi.useFakeTimers();
  waits = [];
  const real = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
    waits.push(ms ?? 0);
    return real(run, ms);
  }) as typeof setTimeout);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.useRealTimers();
});

async function settled(body = APPROVE) {
  const end = settleDecision(GATE_ID, body, "key-1", SENDER);
  await vi.runAllTimersAsync();
  return end;
}

describe("an answer that says it is recorded", () => {
  it("is the end of it, and the review is not read again", async () => {
    const decided = decidedGate(PAT);
    decideGate.mockResolvedValue(decided);

    expect(await settled()).toEqual({ kind: "saved", decided, noteLeftOut: false });
    expect(decideGate).toHaveBeenCalledExactlyOnceWith(GATE_ID, APPROVE, "key-1");
    expect(getGate).not.toHaveBeenCalled();
  });

  it.each([
    ["another note is there", "First note", true],
    ["no note is there", null, true],
    ["it is this one", " Second note ", false],
  ])("says whether this note was left out: %s", async (_case, recorded, noteLeftOut) => {
    decideGate.mockResolvedValue(decidedGate(PAT, "approve", recorded));
    expect(await settled(WITH_NOTE)).toMatchObject({ kind: "saved", noteLeftOut });
  });

  // Everybody who decides a pricing review may read its note, so theirs comes
  // back and is compared, above. This is a person whose role changed meanwhile.
  it("does not call a note it may not read another note", async () => {
    const decided = { ...decidedGate(PAT), note_restricted_to: "pricing" as const };
    decideGate.mockResolvedValue(decided);
    expect(await settled(WITH_NOTE)).toEqual({ kind: "saved", decided, noteLeftOut: false });
  });

  it("does not call a decision without a note a lost note", async () => {
    decideGate.mockResolvedValue(decidedGate(PAT, "approve", "First note"));
    expect(await settled()).toMatchObject({ kind: "saved", noteLeftOut: false });
  });
});

describe("no answer", () => {
  it.each([
    ["the connection", noConnection()],
    ["a server error", new apiClient.ApiError(503, {})],
  ])("reads the review: recorded after all, though %s was lost", async (_case, error) => {
    decideGate.mockRejectedValue(error);
    const decided = decidedGate(PAT);
    getGate.mockResolvedValue(decided);

    expect(await settled()).toEqual({ kind: "saved", decided, noteLeftOut: false });
    expect(decideGate).toHaveBeenCalledTimes(3);
    expect(new Set(decideGate.mock.calls.map((call) => call[2]))).toEqual(new Set(["key-1"]));
  });

  it("says it is not saved only when the review says it is open", async () => {
    decideGate.mockRejectedValue(noConnection());
    getGate.mockResolvedValue(openGate());
    expect(await settled()).toEqual({ kind: "not-saved", decided: null });
  });

  it.each([
    ["nothing answers at all", noConnection(), false],
    ["the server answers with an error", new apiClient.ApiError(500, {}), true],
  ])("does not know when the review cannot be read either: %s", async (_case, error, reached) => {
    decideGate.mockRejectedValue(error);
    getGate.mockRejectedValue(error);
    expect(await settled()).toEqual({ kind: "unknown", decided: null, reached });
  });
});

describe("a first attempt that is still running", () => {
  const RUNNING = refusal(409, "IDEMPOTENCY_IN_PROGRESS", undefined, {}, 1);

  it("is waited for, and asked about again with the same key", async () => {
    decideGate.mockRejectedValueOnce(RUNNING).mockResolvedValue(decidedGate(PAT));
    expect(await settled()).toMatchObject({ kind: "saved" });
    expect(decideGate.mock.calls.map((call) => call[2])).toEqual(["key-1", "key-1"]);
    expect(waits).toEqual([1000]);
  });

  it("is asked about five more times, 15 seconds in all, and then it is not known", async () => {
    decideGate.mockRejectedValue(RUNNING);
    getGate.mockResolvedValue(openGate());

    expect(await settled()).toEqual({ kind: "unknown", decided: null, reached: true });
    expect(decideGate).toHaveBeenCalledTimes(6);
    expect(waits).toEqual([1000, 2000, 3000, 4000, 5000]);
  });

  it("is waited for as long as the server says, but never longer than the last wait", async () => {
    decideGate
      .mockRejectedValueOnce(refusal(409, "IDEMPOTENCY_IN_PROGRESS", undefined, {}, 3))
      .mockRejectedValueOnce(refusal(409, "IDEMPOTENCY_IN_PROGRESS", undefined, {}, 600))
      .mockResolvedValue(decidedGate(PAT));
    await settled();
    expect(waits).toEqual([3000, 5000]);
  });

  it("is known after all when the review shows it", async () => {
    decideGate.mockRejectedValue(RUNNING);
    getGate.mockResolvedValue(decidedGate(PAT));
    expect(await settled()).toMatchObject({ kind: "saved" });
  });
});

describe("a review that was already decided", () => {
  const ALREADY = refusal(409, "GATE_ALREADY_DECIDED", undefined, {
    decided_by: ASHA.user_id,
    decided_by_name: ASHA.display_name,
    decided_at: DECIDED_AT,
    decision: "reject",
  });

  it("by somebody else says who, what and when, and gives the review back", async () => {
    decideGate.mockRejectedValue(ALREADY);
    const decided = decidedGate(ASHA, "reject");
    getGate.mockResolvedValue(decided);
    expect(await settled()).toEqual({
      kind: "theirs",
      decided,
      name: "Asha Rao",
      decision: "reject",
      at: DECIDED_AT,
    });
    expect(decideGate).toHaveBeenCalledOnce();
  });

  it("takes it from the refusal when the review cannot be read", async () => {
    decideGate.mockRejectedValue(ALREADY);
    getGate.mockRejectedValue(noConnection());
    expect(await settled()).toEqual({
      kind: "theirs",
      decided: null,
      name: "Asha Rao",
      decision: "reject",
      at: DECIDED_AT,
    });
  });

  it("in the same way by somebody else is still not this person's decision", async () => {
    decideGate.mockRejectedValue(noConnection());
    getGate.mockResolvedValue(decidedGate(ASHA));
    expect(await settled()).toMatchObject({ kind: "theirs", name: "Asha Rao" });
  });

  it("by the same person in another way says what they had decided", async () => {
    decideGate.mockRejectedValue(
      refusal(409, "GATE_ALREADY_DECIDED", undefined, { decided_by: ME }),
    );
    getGate.mockResolvedValue(decidedGate(PAT, "request_changes"));
    expect(await settled()).toMatchObject({ kind: "mine", decision: "request_changes" });
  });

  it("by the same person is theirs from the refusal alone, too", async () => {
    decideGate.mockRejectedValue(
      refusal(409, "GATE_ALREADY_DECIDED", undefined, { decided_by: ME, decision: "reject" }),
    );
    getGate.mockRejectedValue(noConnection());
    expect(await settled()).toMatchObject({ kind: "mine", decision: "reject", decided: null });
  });

  it("to another step is another decision", async () => {
    decideGate.mockRejectedValue(noConnection());
    getGate.mockResolvedValue(decidedGate(PAT, "request_changes", "x", { send_back_to: "team" }));
    const body: DecisionBody = { decision: "request_changes", notes: "x", waive: false };
    expect(await settled({ ...body, send_back_to: "pricing" })).toMatchObject({ kind: "mine" });
    expect(await settled({ ...body, send_back_to: "team" })).toMatchObject({ kind: "saved" });
  });

  it.each([
    ["the review", () => getGate.mockResolvedValue(closedGate())],
    ["the refusal", () => getGate.mockRejectedValue(noConnection())],
  ])("by a cancel was decided by nobody, says %s", async (_case, read) => {
    decideGate.mockRejectedValue(
      refusal(409, "GATE_ALREADY_DECIDED", undefined, { decided_by: null, decided_at: DECIDED_AT }),
    );
    read();
    expect(await settled()).toMatchObject({ kind: "closed", at: DECIDED_AT });
  });

  // The sign-off checks readiness before it looks at whether it is approved.
  it("shows a sign-off this person had approved, whatever the refusal was about", async () => {
    decideGate.mockRejectedValue(refusal(409, "CLAIMS_REGROUNDING"));
    getGate.mockResolvedValue(decidedGate(PAT));
    expect(await settled()).toMatchObject({ kind: "saved" });
  });
});

describe("a refusal", () => {
  it("for the role names who may decide, from the review", async () => {
    decideGate.mockRejectedValue(refusal(403, "ROLE_NOT_PERMITTED"));
    getGate.mockResolvedValue(openGate({ deciders: [ASHA] }));
    expect(await settled()).toEqual({ kind: "not-allowed", decided: null, deciders: [ASHA] });
  });

  it("for a person removed names nobody, because the review cannot be read", async () => {
    decideGate.mockRejectedValue(refusal(403, "ORG_ACCESS_DENIED"));
    getGate.mockRejectedValue(refusal(403, "ORG_ACCESS_DENIED"));
    expect(await settled()).toEqual({ kind: "not-allowed", decided: null, deciders: [] });
  });

  it("by a rule says what the server says, once", async () => {
    decideGate.mockRejectedValue(refusal(409, "SEND_BACK_LIMIT_REACHED", "Three is the most."));
    getGate.mockResolvedValue(openGate());
    expect(await settled()).toEqual({
      kind: "refused",
      decided: null,
      message: "Three is the most.",
    });
    expect(decideGate).toHaveBeenCalledOnce();
  });
});

describe("checking again", () => {
  it.each([
    ["recorded", () => getGate.mockResolvedValue(decidedGate(PAT)), { kind: "saved" }],
    ["somebody else's", () => getGate.mockResolvedValue(decidedGate(ASHA)), { kind: "theirs" }],
    ["still open", () => getGate.mockResolvedValue(openGate()), { kind: "not-saved" }],
    ["out of reach", () => getGate.mockRejectedValue(noConnection()), { kind: "unknown" }],
  ])("reads the review and sends nothing: %s", async (_case, read, end) => {
    read();
    expect(await checkDecision(GATE_ID, APPROVE, SENDER)).toMatchObject(end);
    expect(decideGate).not.toHaveBeenCalled();
  });
});
