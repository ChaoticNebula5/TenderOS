import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { BidListItemResponse, RunStep } from "../api/client";
import { readForm } from "../bidform/bidForm";
import { DECIDER, bid, outcome, run } from "../home/testBids";
import { formOf } from "./bidChanges";
import type { Warning } from "./bidChanges";
import { saveDetails } from "./saveDetails";
import type { SaveParts, Shown } from "./saveDetails";

// The order of a save, what stops it, and what each failure leaves behind.

const OPENED = bid({ id: "b1", name: "Phase 1", client_name: "Kaveri" });
const FORM = { ...formOf(OPENED), name: "Phase 2" };
const as = (over: Partial<BidListItemResponse>) => ({ ...OPENED, ...over });

function saving(
  reads: (BidListItemResponse | Error)[],
  write: "ok" | Error = "ok",
  shown: Partial<Shown> = {},
) {
  const parts = {
    getTender: vi.fn<SaveParts["getTender"]>(async () => {
      const next = reads.shift();
      if (next === undefined) throw new Error("one read too many");
      if (next instanceof Error) throw next;
      return next;
    }),
    updateTender: vi.fn<SaveParts["updateTender"]>(async () => {
      if (write !== "ok") throw write;
      return OPENED;
    }),
  };
  const typed = { read: readForm(FORM), halfTyped: false };
  const seen = { warning: null, myId: null, unanswered: null, ...shown };
  return { end: saveDetails(OPENED, FORM, typed, seen, parts), ...parts };
}

const NO_ANSWER = new TypeError("Failed to fetch");

describe("saving a bid's details", () => {
  it("reads the bid first, then sends only what changed", async () => {
    const { end, getTender, updateTender } = saving([OPENED]);
    expect(await end).toEqual({ kind: "saved", warning: null });
    expect(updateTender).toHaveBeenCalledExactlyOnceWith("b1", { name: "Phase 2" });
    expect(getTender.mock.invocationCallOrder[0]).toBeLessThan(
      updateTender.mock.invocationCallOrder[0],
    );
  });

  it("sends nothing when somebody else changed the same detail", async () => {
    const { end, updateTender } = saving([as({ name: "Phase 3" })]);
    expect(await end).toMatchObject({
      kind: "moved",
      settled: { conflicts: [{ key: "name", theirs: "Phase 3", mine: "Phase 2" }] },
      warns: false,
    });
    expect(updateTender).not.toHaveBeenCalled();
  });

  it("has nothing to send when they made the same change", async () => {
    const { end, updateTender } = saving([as({ name: "Phase 2" })]);
    expect(await end).toEqual({ kind: "saved", warning: null });
    expect(updateTender).not.toHaveBeenCalled();
  });

  it.each([
    [NO_ANSWER, { at: "read", status: null, retryAfter: null }],
    [new ApiError(500, null), { at: "read", status: 500, retryAfter: null }],
    [new ApiError(429, null, 40), { at: "read", status: 429, retryAfter: 40 }],
    [new ApiError(404, null), { at: "gone" }],
  ])("sends nothing when the first read fails: %s", async (failure, trouble) => {
    const { end, updateTender } = saving([failure]);
    expect(await end).toEqual({ kind: "failed", trouble, latest: null, settled: null });
    expect(updateTender).not.toHaveBeenCalled();
  });

  it.each([403, 422, 429, 500, 503])("says what the api answered: %i", async (status) => {
    const { end, getTender } = saving([as({ client_name: "Rail" })], new ApiError(status, null));
    const result = await end;
    expect(result).toMatchObject({ kind: "failed", trouble: { at: "save", status } });
    // What was typed stays, on the bid as it is now.
    expect(result).toMatchObject({ settled: { form: { name: "Phase 2", client: "Rail" } } });
    // The api answered: there is nothing to ask the bid.
    expect(getTender).toHaveBeenCalledTimes(1);
  });

  it("says the bid is gone when the save finds no bid", async () => {
    const { end } = saving([OPENED], new ApiError(404, null));
    expect(await end).toMatchObject({ trouble: { at: "gone" } });
  });

  it("asks the bid when the save had no answer", async () => {
    const saved = saving([OPENED, as({ name: "Phase 2" })], NO_ANSWER);
    expect(await saved.end).toEqual({ kind: "saved", warning: null });

    const not = saving([OPENED, OPENED], NO_ANSWER);
    expect(await not.end).toMatchObject({ kind: "failed", trouble: { at: "unknown" } });

    const neither = saving([OPENED, NO_ANSWER], NO_ANSWER);
    expect(await neither.end).toMatchObject({ kind: "failed", trouble: { at: "unknown" } });
  });
});

// The run may reach the final check, or the sign-off, while the form is open.
describe("a warning the form was not showing", () => {
  const at = (step: RunStep) => ({ run: run({ step }) });
  const AGAIN: Warning = { kind: "check_again", because: "name", signOffWith: null };
  const RUNNING: Warning = { kind: "check_running" };
  const DIFFERS: Warning = { kind: "pack_differs", what: "name" };
  const CHECKED = as(at("awaiting_final_approval"));
  const CHECKING = as(at("red_teaming"));
  const SIGNED = as({ outcome: outcome("signed_off") });

  it.each<[string, BidListItemResponse, Warning | null]>([
    ["the check is done now", CHECKED, null],
    ["the check is running now", CHECKING, null],
    ["the bid is signed off now", SIGNED, null],
    ["the bid is signed off now, and the form spoke of the check", SIGNED, AGAIN],
    ["the check runs again now", CHECKING, AGAIN],
  ])("sends nothing: %s", async (_, latest, warning) => {
    const { end, updateTender } = saving([latest], "ok", { warning });
    expect(await end).toMatchObject({
      kind: "moved",
      latest,
      warns: true,
      settled: { conflicts: [], form: { name: "Phase 2" } },
    });
    expect(updateTender).not.toHaveBeenCalled();
  });

  it.each<[string, BidListItemResponse, Warning, Warning | null]>([
    ["the same one", CHECKED, AGAIN, AGAIN],
    ["the same one, in other words", CHECKED, { ...AGAIN, signOffWith: "you" }, AGAIN],
    ["it may have to, and now it has to", CHECKED, RUNNING, AGAIN],
    ["it may have to, still", CHECKING, RUNNING, RUNNING],
    ["the pack will differ, still", SIGNED, DIFFERS, DIFFERS],
    ["one that is not so any more", OPENED, AGAIN, null],
  ])("saves when the form said it already: %s", async (_, latest, warning, did) => {
    const { end, updateTender } = saving([latest], "ok", { warning });
    // What the save did, for the page that opens next.
    expect(await end).toEqual({ kind: "saved", warning: did });
    expect(updateTender).toHaveBeenCalledTimes(1);
  });

  it("stops once for both, when somebody changed the same detail as well", async () => {
    const { end } = saving([as({ ...at("awaiting_final_approval"), name: "Phase 3" })]);
    expect(await end).toMatchObject({
      kind: "moved",
      warns: true,
      settled: { conflicts: [{ key: "name" }] },
    });
    const covered = as({ ...at("red_teaming"), name: "Phase 3" });
    const said = saving([covered], "ok", { warning: RUNNING });
    expect(await said.end).toMatchObject({ kind: "moved", warns: false });
  });

  it("names the person themselves in the sign-off's warning", async () => {
    const mine = as({
      ...at("awaiting_final_approval"),
      open_gate: {
        gate_id: "g1",
        gate_type: "final_readiness",
        requested_at: "2026-12-18T04:42:00Z",
        deciders: [DECIDER],
        can_decide: true,
        summary: { ready: true, blocker_count: 0, counts: null },
      },
    });
    const { end } = saving([mine], "ok", { warning: AGAIN, myId: DECIDER.user_id });
    expect(await end).toMatchObject({ warning: { signOffWith: "you" } });
  });

  it("keeps what an unanswered save did, once the bid turns out to hold it", async () => {
    const now = as({ ...at("awaiting_final_approval"), name: "Phase 2" });
    const first = saving([CHECKED, now], NO_ANSWER, { warning: AGAIN });
    expect(await first.end).toEqual({ kind: "saved", warning: AGAIN });
    // Known only at the next press, which has nothing left to send.
    const second = saving([now], "ok", { warning: AGAIN, unanswered: AGAIN });
    expect(await second.end).toEqual({ kind: "saved", warning: AGAIN });
    // Somebody else made the same change: this person saved nothing.
    const theirs = saving([now], "ok", { warning: AGAIN });
    expect(await theirs.end).toEqual({ kind: "saved", warning: null });
  });
});
