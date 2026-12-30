import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { RequirementResponse } from "../api/client";
import { splitRequirement, whatCameOfSplit } from "./splitRequirement";
import type { Split, SplitParts } from "./splitRequirement";
import { VIKRAM, looked, marked, requirement, setAside } from "./testRequirements";

// One split: read again, compare, send, and find out what a lost answer did.
// Every request is counted: none is ever sent twice without a press.

// Its words end with a space, as an old file's can.
const SHOWN = requirement("EXP-002", { requirement_text: "Give security as a guarantee. " });
const SECURITY = "Give security.";
const GUARANTEE = "The security is a guarantee.";
const FIRST = looked("EXP-002", "split", undefined, { requirement_text: SECURITY });
const SECOND = requirement("EXP-009", { requirement_text: GUARANTEE });
const OTHER = requirement("EXP-003");

const split = (overrides: Partial<Split> = {}): Split => ({
  shown: SHOWN,
  parts: [` ${SECURITY}`, `${GUARANTEE} `],
  fresh: true,
  known: new Set([SHOWN.id, OTHER.id]),
  ...overrides,
});

const noAnswer = () => new TypeError("Failed to fetch");
const refusal = (status: number, code: string) => new ApiError(status, { error: { code } });

// What each call answers, in turn. An Error is thrown.
function api({
  reads = [],
  lists = [],
  sent = [FIRST, SECOND],
}: {
  reads?: (RequirementResponse | Error)[];
  lists?: (RequirementResponse[] | Error)[];
  sent?: RequirementResponse[] | Error;
}) {
  const answer = async <T>(value: T | Error | undefined): Promise<T> => {
    if (value === undefined) throw new Error("asked too often");
    if (value instanceof Error) throw value;
    return value;
  };
  return {
    getRequirement: vi.fn(() => answer(reads.shift())),
    listRequirements: vi.fn(() => answer(lists.shift())),
    splitRequirement: vi.fn(() => answer(sent)),
  };
}
type Api = ReturnType<typeof api>;
const go = (parts: Api, of = split()) => splitRequirement(of, parts as unknown as SplitParts);
const timesAsked = (parts: Api) => [
  parts.getRequirement.mock.calls.length,
  parts.splitRequirement.mock.calls.length,
  parts.listRequirements.mock.calls.length,
];

describe("what is sent", () => {
  it("is each part trimmed, with the stored words to the last space", async () => {
    const parts = api({});
    expect(await go(parts)).toEqual({ kind: "saved", all: [FIRST, SECOND] });
    expect(parts.splitRequirement).toHaveBeenCalledExactlyOnceWith("r-EXP-002", {
      expected_text: "Give security as a guarantee. ",
      new_items: [{ requirement_text: SECURITY }, { requirement_text: GUARANTEE }],
    });
    expect(timesAsked(parts)).toEqual([0, 1, 0]);
  });

  it("is read again first, unless it was read a moment ago", async () => {
    const parts = api({ reads: [SHOWN] });
    expect(await go(parts, split({ fresh: false }))).toMatchObject({ kind: "saved" });
    expect(timesAsked(parts)).toEqual([1, 1, 0]);
  });
});

describe("a colleague was here first", () => {
  const theirs = looked("EXP-002", "changed", VIKRAM, { requirement_text: "Other words." });

  it("nothing is sent when the read says so", async () => {
    const parts = api({ reads: [theirs] });
    expect(await go(parts, split({ fresh: false }))).toEqual({ kind: "moved", one: theirs });
    expect(timesAsked(parts)).toEqual([1, 0, 0]);
  });

  it("nor when what it came from was marked meanwhile", async () => {
    const now = marked("EXP-002", { requirement_text: SHOWN.requirement_text });
    const parts = api({ reads: [now] });
    expect(await go(parts, split({ fresh: false }))).toEqual({ kind: "moved", one: now });
  });

  it("theirs is read when the api refuses the old words, or a requirement set aside", async () => {
    const changed = api({ reads: [theirs], sent: refusal(409, "REQUIREMENT_TEXT_CHANGED") });
    expect(await go(changed)).toEqual({ kind: "moved", one: theirs });
    expect(timesAsked(changed)).toEqual([1, 1, 0]);

    const aside = setAside("EXP-002", { requirement_text: SHOWN.requirement_text });
    const refused = api({ reads: [aside], sent: refusal(409, "REQUIREMENT_REJECTED") });
    expect(await go(refused)).toEqual({ kind: "moved", one: aside });
  });
});

describe("a refusal", () => {
  it.each([
    [403, "Your role cannot change requirements any more.", "roles"],
    [404, "This requirement is not on the bid any more.", "list"],
    [429, "TenderOS is busy. Try again in a minute. Nothing was saved.", null],
    [500, "TenderOS could not save it. What you wrote is still here. Try again.", null],
  ])("%i is told, and nothing more is asked", async (status, words, behind) => {
    const parts = api({ sent: new ApiError(status, {}) });
    expect(await go(parts)).toEqual({ kind: "refused", refusal: { words, behind } });
    expect(timesAsked(parts)).toEqual([0, 1, 0]);
  });

  it("nothing is sent when it could not be read first", async () => {
    const parts = api({ reads: [noAnswer()] });
    expect(await go(parts, split({ fresh: false }))).toMatchObject({
      refusal: { words: "TenderOS could not be reached. Nothing was saved. Try again." },
    });
    expect(timesAsked(parts)).toEqual([1, 0, 0]);
  });
});

describe("no answer", () => {
  const lost = (list: RequirementResponse[] | Error) => api({ sent: noAnswer(), lists: [list] });

  it("it was split: the first part and every new one are on the bid", async () => {
    const parts = lost([FIRST, OTHER, SECOND]);
    expect(await go(parts)).toEqual({ kind: "saved", all: [FIRST, SECOND] });
    expect(timesAsked(parts)).toEqual([0, 1, 1]);
    expect(parts.listRequirements).toHaveBeenCalledWith("b1", { includeSetAside: true });
  });

  it("it was not: the old words are there, and nothing is sent again", async () => {
    const parts = lost([SHOWN, OTHER]);
    expect(await go(parts)).toEqual({
      kind: "not_saved",
      one: SHOWN,
      words: "TenderOS did not answer, and nothing was split. Try again.",
    });
    expect(timesAsked(parts)).toEqual([0, 1, 1]);
  });

  it("something else is there: a colleague was here", async () => {
    // The first part's words, and no new requirement.
    expect(await go(lost([FIRST, OTHER]))).toEqual({ kind: "moved", one: FIRST });
    // One that says the second part's words was there before.
    const before = split({ known: new Set([SHOWN.id, OTHER.id, SECOND.id]) });
    expect(await go(lost([FIRST, SECOND]), before)).toMatchObject({ kind: "moved" });
  });

  it("two new parts that say the same need two on the bid", async () => {
    const three = split({ parts: [SECURITY, GUARANTEE, GUARANTEE] });
    expect(await go(lost([FIRST, SECOND]), three)).toMatchObject({ kind: "moved" });
  });

  it("the requirement has gone", async () => {
    expect(await go(lost([OTHER]))).toMatchObject({ refusal: { behind: "list" } });
  });

  it("nobody can say, and 'Check again' only reads", async () => {
    expect(await go(lost(noAnswer()))).toEqual({
      kind: "unknown",
      words: "It is not known whether it was split.",
    });
    const parts = api({ lists: [noAnswer(), [SHOWN], [FIRST, SECOND]] });
    const ask = () => whatCameOfSplit(split(), parts as unknown as SplitParts);
    expect(await ask()).toMatchObject({ kind: "unknown" });
    expect(await ask()).toMatchObject({ kind: "not_saved" });
    expect(await ask()).toMatchObject({ kind: "saved" });
    expect(timesAsked(parts)).toEqual([0, 0, 3]);
  });

  it("one that arrives after it was looked for is found by the next press", async () => {
    // Refused, because the words no longer fit: they are this split's own.
    const parts = api({
      reads: [FIRST],
      sent: refusal(409, "REQUIREMENT_TEXT_CHANGED"),
      lists: [[FIRST, OTHER, SECOND]],
    });
    expect(await go(parts)).toEqual({ kind: "saved", all: [FIRST, SECOND] });
    const read = api({ reads: [FIRST], lists: [[FIRST, SECOND]] });
    expect(await go(read, split({ fresh: false }))).toMatchObject({ kind: "saved" });
    expect(timesAsked(read)).toEqual([1, 0, 1]);
  });
});
