import { beforeEach, describe, expect, it, vi } from "vitest";

import * as apiClient from "../api/client";
import type { ComplianceResponse } from "../api/client";
import { changeAnswer, isWhatWasSent, whatCameOf } from "./changeAnswer";
import type { AnswerChange } from "./changeAnswer";
import {
  ASHA,
  VIKRAM,
  answered,
  changed,
  confirmed,
  decision,
  openedAgain,
} from "./testCompliance";

vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  approveCompliance: vi.fn(),
  patchCompliance: vi.fn(),
  takeTenderosAnswer: vi.fn(),
  getCompliance: vi.fn(),
}));

// One change to one answer: what is sent, and what each answer of the api, or none,
// comes to. Nothing is ever sent twice.

const { ApiError } = apiClient;
const api = vi.mocked(apiClient);

const SHOWN = answered("A-1", "non_compliant").entry!;
const KEEP: AnswerChange = { act: "keep" };
const YES = confirmed(answered("A-1", "non_compliant")).entry!;
const refusal = (status: number, code?: string, details: object = {}) =>
  new ApiError(status, { error: { code, message: "no", details } });
const CHANGED = refusal(409, "COMPLIANCE_ENTRY_CHANGED");

beforeEach(() => {
  vi.resetAllMocks();
});

const sent = () =>
  [api.approveCompliance, api.patchCompliance, api.takeTenderosAnswer].reduce(
    (count, call) => count + call.mock.calls.length,
    0,
  );

describe("what is sent", () => {
  it("each act to its own place, with the time exactly as it came", async () => {
    // Six decimals: a Date would keep three, and the api would refuse it.
    expect(SHOWN.updated_at).toBe("2026-12-19T05:10:00.123456Z");
    api.approveCompliance.mockResolvedValue(YES);
    api.takeTenderosAnswer.mockResolvedValue(YES);
    api.patchCompliance.mockResolvedValue(YES);

    await changeAnswer(SHOWN, KEEP, ASHA.id);
    expect(api.approveCompliance.mock.calls).toEqual([[SHOWN.id, SHOWN.updated_at]]);
    await changeAnswer(SHOWN, { act: "take" }, ASHA.id);
    expect(api.takeTenderosAnswer.mock.calls).toEqual([[SHOWN.id, SHOWN.updated_at]]);
    await changeAnswer(SHOWN, { act: "change", status: "fully_compliant", reason: "Why." }, null);
    await changeAnswer(SHOWN, { act: "change", reason: "Why." }, null);
    expect(api.patchCompliance.mock.calls).toEqual([
      [
        SHOWN.id,
        { updated_at: SHOWN.updated_at, status: "fully_compliant", reasoning_summary: "Why." },
      ],
      [SHOWN.id, { updated_at: SHOWN.updated_at, reasoning_summary: "Why." }],
    ]);
    // Nothing is read when it goes through.
    expect(api.getCompliance).not.toHaveBeenCalled();
  });

  it("gives back the answer that is there now", async () => {
    api.approveCompliance.mockResolvedValue(YES);
    expect(await changeAnswer(SHOWN, KEEP, ASHA.id)).toEqual({ kind: "saved", entry: YES });
  });
});

describe("another answer is there", () => {
  it("is read once and shown, and nothing is sent again", async () => {
    const theirs = changed("A-1", "fully_compliant", { by: VIKRAM }).entry!;
    api.approveCompliance.mockRejectedValue(CHANGED);
    api.getCompliance.mockResolvedValue(theirs);
    expect(await changeAnswer(SHOWN, KEEP, ASHA.id)).toEqual({ kind: "moved", entry: theirs });
    expect(sent()).toBe(1);
    expect(api.getCompliance).toHaveBeenCalledOnce();
  });

  it("is no failure when it is this person's own press, from a moment before", async () => {
    api.approveCompliance.mockRejectedValue(CHANGED);
    api.getCompliance.mockResolvedValue(YES);
    expect(await changeAnswer(SHOWN, KEEP, ASHA.id)).toEqual({ kind: "saved", entry: YES });
  });
});

describe("no answer came", () => {
  beforeEach(() => void api.approveCompliance.mockRejectedValue(new TypeError("lost")));

  it("and it had arrived", async () => {
    api.getCompliance.mockResolvedValue(YES);
    expect((await changeAnswer(SHOWN, KEEP, ASHA.id)).kind).toBe("saved");
  });

  it("and the answer is as it was: nothing was saved, and nothing is sent by itself", async () => {
    api.getCompliance.mockResolvedValue(SHOWN);
    expect(await changeAnswer(SHOWN, KEEP, ASHA.id)).toEqual({
      kind: "not_saved",
      words: "TenderOS did not answer, and the change is not on the bid. Try again.",
    });
    expect(sent()).toBe(1);
  });

  it("and it cannot be read either: nobody knows, and a look only reads", async () => {
    api.getCompliance.mockRejectedValue(new TypeError("lost"));
    const end = await changeAnswer(SHOWN, KEEP, ASHA.id);
    expect(end).toEqual({ kind: "unknown", words: "It is not known whether it was saved." });
    api.getCompliance.mockResolvedValue(YES);
    expect((await whatCameOf(SHOWN, KEEP, ASHA.id)).kind).toBe("saved");
    expect(sent()).toBe(1);
  });

  it("and the requirement has gone", async () => {
    api.getCompliance.mockRejectedValue(refusal(404));
    const end = await changeAnswer(SHOWN, KEEP, ASHA.id);
    expect(end).toMatchObject({ kind: "refused", refusal: { behind: "list" } });
  });
});

it("a refusal for another reason is said, and nothing is read", async () => {
  api.takeTenderosAnswer.mockRejectedValue(refusal(403));
  const end = await changeAnswer(SHOWN, { act: "take" }, ASHA.id);
  expect(end).toMatchObject({ kind: "refused", refusal: { behind: "roles" } });
  expect(api.getCompliance).not.toHaveBeenCalled();
});

describe("whether it is what this person sent", () => {
  const by = (now: Partial<ComplianceResponse>) => ({ ...YES, ...now });

  it("only when it is their own yes, and a newer one than on the screen", () => {
    expect(isWhatWasSent(SHOWN, YES, KEEP, ASHA.id)).toBe(true);
    const theirs = by({ last_decision: decision("confirmed", VIKRAM) });
    expect(isWhatWasSent(SHOWN, theirs, KEEP, ASHA.id)).toBe(false);
    expect(isWhatWasSent(SHOWN, YES, KEEP, null)).toBe(false);
    expect(isWhatWasSent(SHOWN, by({ last_decision: null }), KEEP, ASHA.id)).toBe(false);
  });

  // On an answer opened again the last decision was theirs already.
  it("not when that decision was there before", () => {
    const again = openedAgain("A-1", "fully_compliant").entry!;
    const checked = { ...again, updated_at: "2026-12-22T04:00:00.000001Z" };
    expect(isWhatWasSent(again, checked, KEEP, ASHA.id)).toBe(false);
    // Nor when it stands confirmed by it, which a colleague's click cannot tell.
    const stands = { ...checked, human_approved: true };
    expect(isWhatWasSent(again, stands, KEEP, ASHA.id)).toBe(false);
    // Their yes from before the words changed: the same act, and an older one.
    const words = by({ human_approved: false, needs_look: "wording_changed" });
    expect(isWhatWasSent(words, by({ updated_at: "2026-12-22T04:00:00Z" }), KEEP, ASHA.id)).toBe(
      false,
    );
  });

  it("for a change, with the same answer and the same reason", () => {
    const now = changed("A-1", "fully_compliant", { why: "We have it." }).entry!;
    const change: AnswerChange = {
      act: "change",
      status: "fully_compliant",
      reason: "We have it. ",
    };
    expect(isWhatWasSent(SHOWN, now, change, ASHA.id)).toBe(true);
    expect(isWhatWasSent(SHOWN, now, { ...change, reason: "Another." }, ASHA.id)).toBe(false);
    const other: AnswerChange = { ...change, status: "partially_compliant" };
    expect(isWhatWasSent(SHOWN, now, other, ASHA.id)).toBe(false);
    // A yes in another window is not this change.
    expect(isWhatWasSent(SHOWN, by({ status: "fully_compliant" }), change, ASHA.id)).toBe(false);
  });

  it("for TenderOS's answer taken, with TenderOS's answer in effect", () => {
    const shown = openedAgain("A-1", "fully_compliant").entry!;
    const now: ComplianceResponse = {
      ...shown,
      status: "partially_compliant",
      decided_by: "analysis",
      human_approved: true,
      last_decision: decision("took_tenderos_answer", ASHA, "2026-12-22T04:00:00.000001Z"),
    };
    expect(isWhatWasSent(shown, now, { act: "take" }, ASHA.id)).toBe(true);
    expect(
      isWhatWasSent(shown, { ...now, status: "non_compliant" }, { act: "take" }, ASHA.id),
    ).toBe(false);
  });
});
