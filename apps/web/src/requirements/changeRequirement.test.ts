import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { RequirementDetailResponse } from "../api/client";
import { changeRequirement, hasMoved, whatCameOf } from "./changeRequirement";
import type { Change, ChangeParts } from "./changeRequirement";
import {
  ASHA,
  VIKRAM,
  looked,
  marked,
  needing,
  requirement,
  review,
  setAside,
} from "./testRequirements";

// One change: read again, compare, send, and find out what a lost answer did.

const SHOWN = requirement("A-1");
const noAnswer = () => new TypeError("Failed to fetch");

// `reads`: what each read answers, in turn. An Error is thrown.
function api(
  reads: (RequirementDetailResponse | Error)[],
  sent: RequirementDetailResponse | Error,
) {
  const answer = (value: RequirementDetailResponse | Error) =>
    value instanceof Error ? Promise.reject(value) : Promise.resolve(value);
  return {
    getRequirement: vi.fn(() => answer(reads.shift() ?? new Error("read too often"))),
    patchRequirement: vi.fn(() => answer(sent)),
  } satisfies Record<keyof ChangeParts, unknown>;
}
const CONFIRMED = looked("A-1");
const confirm: Change = { act: "confirm" };

describe("before it is sent", () => {
  it("is read again and compared, unless it was read a moment ago", async () => {
    const parts = api([SHOWN], CONFIRMED);
    expect(await changeRequirement(SHOWN, confirm, false, parts)).toEqual({
      kind: "saved",
      one: CONFIRMED,
    });
    expect(parts.getRequirement).toHaveBeenCalledOnce();

    const fresh = api([], CONFIRMED);
    await changeRequirement(SHOWN, confirm, true, fresh);
    expect(fresh.getRequirement).not.toHaveBeenCalled();
    expect(fresh.patchRequirement).toHaveBeenCalledExactlyOnceWith("r-A-1", { action: "confirm" });
  });

  it.each([
    ["the words", { requirement_text: "Other words." }],
    ["mandatory", { mandatory: false }],
    ["the group", { category: "legal" }],
    ["set aside", { rejected_at: "2026-12-21T06:00:00Z" }],
    ["why its source is marked", { source_mark_reason: "replaced" as const }],
    ["when its source was marked", { source_marked_at: "2026-12-21T06:00:00Z" }],
    ["what TenderOS found on its page", { needs_look: "not_on_page" as const }],
  ])("nothing is sent when a colleague or a run changed %s", async (_what, more) => {
    const now = { ...SHOWN, ...more };
    expect(hasMoved(SHOWN, now)).toBe(true);
    const parts = api([now], CONFIRMED);
    expect(await changeRequirement(SHOWN, confirm, false, parts)).toEqual({
      kind: "moved",
      one: now,
    });
    expect(parts.patchRequirement).not.toHaveBeenCalled();
  });

  it("another mark on a file that was marked already stops a confirm too", async () => {
    const now = marked("A-1", { source_marked_at: "2026-12-21T06:20:00Z" });
    expect(hasMoved(marked("A-1"), now)).toBe(true);
  });

  it("another answer from TenderOS's own check stops it, and one that asks for nothing does not", () => {
    const shown = needing("A-1", "not_checked");
    expect(hasMoved(shown, needing("A-1", "not_on_page"))).toBe(true);
    expect(hasMoved(shown, needing("A-1", "not_checked"))).toBe(false);
    expect(hasMoved(shown, requirement("A-1"))).toBe(false);
  });

  it("a colleague's bare yes, or a check, changes nothing that is decided by", () => {
    expect(hasMoved(SHOWN, looked("A-1", "confirmed", VIKRAM))).toBe(false);
    expect(hasMoved(SHOWN, { ...SHOWN, updated_at: "2026-12-21T06:00:00Z" })).toBe(false);
    // It clears the mark on a file that was replaced, and with it the look.
    const same = { citations: marked("A-1").citations };
    expect(hasMoved(marked("A-1"), looked("A-1", "confirmed", VIKRAM, same))).toBe(false);
  });

  it("nothing is sent when it could not be read", async () => {
    const lost = api([noAnswer()], CONFIRMED);
    expect(await changeRequirement(SHOWN, confirm, false, lost)).toEqual({
      kind: "refused",
      refusal: {
        words: "TenderOS could not be reached. Nothing was saved. Try again.",
        behind: null,
      },
    });
    expect(lost.patchRequirement).not.toHaveBeenCalled();
    const gone = api([new ApiError(404, {})], CONFIRMED);
    expect(await changeRequirement(SHOWN, confirm, false, gone)).toMatchObject({
      refusal: { behind: "list" },
    });
  });
});

describe("what is sent", () => {
  it.each([
    [{ act: "aside" }, { action: "reject" }],
    [{ act: "restore" }, { action: "restore" }],
    [{ act: "edit", fields: { mandatory: false } }, { mandatory: false }],
  ] as [Change, object][])("%o", async (change, body) => {
    const parts = api([], CONFIRMED);
    await changeRequirement(SHOWN, change, true, parts);
    expect(parts.patchRequirement).toHaveBeenCalledExactlyOnceWith("r-A-1", body);
  });

  it("a refusal is told, and nothing is read or sent again", async () => {
    const parts = api([], new ApiError(429, {}));
    expect(await changeRequirement(SHOWN, confirm, true, parts)).toMatchObject({
      kind: "refused",
      refusal: { words: "TenderOS is busy. Try again in a minute. Nothing was saved." },
    });
    expect(parts.getRequirement).not.toHaveBeenCalled();
    expect(parts.patchRequirement).toHaveBeenCalledOnce();
  });
});

describe("no answer", () => {
  const edit: Change = { act: "edit", fields: { requirement_text: "New.", mandatory: false } };
  const lost = (change: Change, after: RequirementDetailResponse | Error, shown = SHOWN) =>
    changeRequirement(shown, change, true, api([after], noAnswer()));

  it("it arrived: the requirement has the change", async () => {
    const edited = { ...SHOWN, requirement_text: "New.", mandatory: false };
    expect(await lost(edit, edited)).toEqual({ kind: "saved", one: edited });
    expect(await lost(confirm, CONFIRMED)).toMatchObject({ kind: "saved" });
    expect(await lost({ act: "aside" }, setAside("A-1"))).toMatchObject({ kind: "saved" });
    expect(await lost({ act: "restore" }, SHOWN, setAside("A-1"))).toMatchObject({ kind: "saved" });
  });

  it("it did not: every part of the change counts", async () => {
    const half = { ...SHOWN, requirement_text: "New." };
    expect(await lost(edit, half)).toEqual({
      kind: "not_saved",
      one: half,
      words: "TenderOS did not answer, and the change is not on the bid. Try again.",
    });
    expect(await lost(confirm, SHOWN)).toMatchObject({ kind: "not_saved" });
    expect(await lost({ act: "aside" }, SHOWN)).toMatchObject({ kind: "not_saved" });
  });

  it("an older yes on it is not this one", async () => {
    const before = looked("A-1", "confirmed", VIKRAM);
    expect(await lost(confirm, before, before)).toMatchObject({ kind: "not_saved" });
    const now = { ...before, last_review: review("confirmed", ASHA, "2026-12-21T06:29:00Z") };
    expect(await lost(confirm, now, before)).toMatchObject({ kind: "saved" });
  });

  it("nobody can say, and 'Check again' finds out without sending", async () => {
    expect(await lost(edit, noAnswer())).toEqual({
      kind: "unknown",
      words: "It is not known whether it was saved.",
    });
    const parts = api([noAnswer(), SHOWN, new ApiError(404, {})], CONFIRMED);
    expect(await whatCameOf(SHOWN, edit, parts)).toMatchObject({ kind: "unknown" });
    expect(await whatCameOf(SHOWN, edit, parts)).toMatchObject({ kind: "not_saved" });
    expect(await whatCameOf(SHOWN, edit, parts)).toMatchObject({
      kind: "refused",
      refusal: { behind: "list" },
    });
    expect(parts.patchRequirement).not.toHaveBeenCalled();
  });
});
