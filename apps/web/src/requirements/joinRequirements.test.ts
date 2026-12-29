import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { RequirementDetailResponse } from "../api/client";
import { joinRequirements, whatCameOfJoin } from "./joinRequirements";
import type { Join, JoinParts } from "./joinRequirements";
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

// One join: both read again, compared, sent once, and a lost answer found out.
// It deletes a requirement, so what stops it matters as much as what sends it.

const ONE = requirement("ELIG-002", { mandatory: false });
const OTHER = requirement("LEGAL-008", { mandatory: true });
const WORDS = "Both in one.";
const JOINED = looked("ELIG-002", "joined", undefined, { requirement_text: WORDS });
const JOIN: Join = { shown: ONE, other: OTHER, words: ` ${WORDS} `, myId: ASHA.id };

const noAnswer = () => new TypeError("Failed to fetch");
const GONE = new ApiError(404, {});
type Answer = RequirementDetailResponse | Error;

// `reads`: the open one and the other, for each time both are read.
function api(reads: [Answer, Answer][], sent: Answer = JOINED) {
  const answer = async (value: Answer | undefined) => {
    if (value === undefined) throw new Error("asked too often");
    if (value instanceof Error) throw value;
    return value;
  };
  const round = { [ONE.id]: 0, [OTHER.id]: 0 };
  return {
    getRequirement: vi.fn((id: string) => answer(reads[round[id]++]?.[id === ONE.id ? 0 : 1])),
    mergeRequirements: vi.fn(() => answer(sent)),
  } satisfies Record<keyof JoinParts, unknown>;
}
const timesAsked = (parts: ReturnType<typeof api>) => [
  parts.getRequirement.mock.calls.length,
  parts.mergeRequirements.mock.calls.length,
];

describe("what is sent", () => {
  it("is the open one first, its group, and mandatory when either is", async () => {
    const parts = api([[ONE, OTHER]]);
    expect(await joinRequirements(JOIN, parts)).toEqual({ kind: "saved", one: JOINED });
    expect(parts.mergeRequirements).toHaveBeenCalledExactlyOnceWith({
      requirement_ids: ["r-ELIG-002", "r-LEGAL-008"],
      merged_text: WORDS,
      category: "eligibility",
      mandatory: true,
    });
    expect(timesAsked(parts)).toEqual([2, 1]);
  });

  it("is optional when both are", async () => {
    const optional = { ...OTHER, mandatory: false };
    const parts = api([[ONE, optional]]);
    await joinRequirements({ ...JOIN, other: optional }, parts);
    expect(parts.mergeRequirements).toHaveBeenCalledWith(
      expect.objectContaining({ mandatory: false }),
    );
  });
});

describe("nothing is sent", () => {
  const stops = async (now: [Answer, Answer]) => {
    const parts = api([now]);
    const end = await joinRequirements(JOIN, parts);
    expect(timesAsked(parts)).toEqual([2, 0]);
    return end;
  };

  it("when a colleague changed the open one, or set it aside", async () => {
    const theirs = { ...ONE, requirement_text: "Other words." };
    expect(await stops([theirs, OTHER])).toEqual({ kind: "moved", one: theirs });
    const aside = setAside("ELIG-002", { mandatory: false });
    expect(await stops([aside, OTHER])).toEqual({ kind: "moved", one: aside });
  });

  it("when a colleague changed the other", async () => {
    const theirs = looked("LEGAL-008", "changed", VIKRAM, { requirement_text: "Other words." });
    expect(await stops([ONE, theirs])).toEqual({ kind: "other", other: theirs, why: "changed" });
  });

  it("when the other was set aside, needs a look or has gone", async () => {
    const aside = setAside("LEGAL-008");
    expect(await stops([ONE, aside])).toEqual({ kind: "other", other: aside, why: "aside" });
    const look = needing("LEGAL-008");
    expect(await stops([ONE, look])).toEqual({ kind: "other", other: look, why: "look" });
    const file = marked("LEGAL-008");
    expect(await stops([ONE, file])).toEqual({ kind: "other", other: file, why: "look" });
    expect(await stops([ONE, GONE])).toEqual({ kind: "other", other: null, why: "gone" });
  });

  it("when the open one needs a look, though that is known", async () => {
    const parts = api([[marked("ELIG-002"), OTHER]]);
    const shown = marked("ELIG-002");
    expect(await joinRequirements({ ...JOIN, shown }, parts)).toMatchObject({
      kind: "look_first",
    });
    expect(timesAsked(parts)).toEqual([2, 0]);
  });

  it("when either could not be read", async () => {
    const words = "TenderOS could not be reached. Nothing was saved. Try again.";
    expect(await stops([noAnswer(), OTHER])).toMatchObject({ refusal: { words } });
    expect(await stops([ONE, noAnswer()])).toMatchObject({ refusal: { words } });
    expect(await stops([GONE, OTHER])).toMatchObject({ refusal: { behind: "list" } });
  });

  it("when they are joined already: an earlier one arrived late", async () => {
    expect(await stops([JOINED, GONE])).toEqual({ kind: "saved", one: JOINED });
  });
});

describe("the api refuses", () => {
  const refused = (code: string, details?: object, status = 409) =>
    new ApiError(status, { error: { code, details } });

  it("two answers that differ, in the words of the Compliance page", async () => {
    const parts = api(
      [[ONE, OTHER]],
      refused("MERGE_COMPLIANCE_CONFLICT", {
        "ELIG-002": "fully_compliant, decided by reviewer, approved",
        "LEGAL-008": "non_compliant, decided by analysis, not approved",
      }),
    );
    expect(await joinRequirements(JOIN, parts)).toEqual({
      kind: "conflict",
      words: "Their compliance answers differ, so they cannot be joined yet.",
      more:
        "ELIG-002: Met, confirmed. LEGAL-008: Not met, not confirmed yet. " +
        "Make them the same on the Compliance page first.",
    });
    expect(timesAsked(parts)).toEqual([2, 1]);
  });

  it("one that was set aside or has gone since: both are read, and say which", async () => {
    const aside = setAside("LEGAL-008");
    const rejected = api(
      [
        [ONE, OTHER],
        [ONE, aside],
      ],
      refused("REQUIREMENT_REJECTED"),
    );
    expect(await joinRequirements(JOIN, rejected)).toMatchObject({ kind: "other", why: "aside" });
    expect(timesAsked(rejected)).toEqual([4, 1]);

    const gone = api(
      [
        [ONE, OTHER],
        [ONE, GONE],
      ],
      GONE,
    );
    expect(await joinRequirements(JOIN, gone)).toMatchObject({ kind: "other", why: "gone" });
  });

  it("an earlier request that arrived between the read and this one was the join", async () => {
    const parts = api(
      [
        [ONE, OTHER],
        [JOINED, GONE],
      ],
      GONE,
    );
    expect(await joinRequirements(JOIN, parts)).toEqual({ kind: "saved", one: JOINED });
  });

  it.each([
    [403, "Your role cannot change requirements any more."],
    [429, "TenderOS is busy. Try again in a minute. Nothing was saved."],
    [500, "TenderOS could not save it. What you wrote is still here. Try again."],
  ])("%i as any change", async (status, words) => {
    const parts = api([[ONE, OTHER]], new ApiError(status, {}));
    expect(await joinRequirements(JOIN, parts)).toMatchObject({ refusal: { words } });
    expect(timesAsked(parts)).toEqual([2, 1]);
  });
});

describe("no answer", () => {
  const lost = async (after: [Answer, Answer]) => {
    const parts = api([[ONE, OTHER], after], noAnswer());
    const end = await joinRequirements(JOIN, parts);
    // Never sent again by itself.
    expect(timesAsked(parts)).toEqual([4, 1]);
    return end;
  };

  it("they were joined: the other has gone and the first says the words", async () => {
    expect(await lost([JOINED, GONE])).toEqual({ kind: "saved", one: JOINED });
  });

  it("they are still two", async () => {
    expect(await lost([ONE, OTHER])).toEqual({
      kind: "not_saved",
      one: ONE,
      other: OTHER,
      words: "TenderOS did not answer, and they are still two. Try again.",
    });
    // A colleague wrote the same words, and the other is there.
    expect(await lost([JOINED, OTHER])).toMatchObject({ kind: "not_saved" });
  });

  it("the other has gone and the first says something else", async () => {
    const now = { ...ONE, requirement_text: "Other words." };
    expect(await lost([now, GONE])).toEqual({ kind: "crossed", one: now });
    expect(await lost([ONE, GONE])).toEqual({ kind: "other", other: null, why: "gone" });
  });

  it("nobody can say, and 'Check again' only reads", async () => {
    expect(await lost([noAnswer(), noAnswer()])).toEqual({
      kind: "unknown",
      words: "It is not known whether they were joined.",
    });
    const parts = api([
      [ONE, noAnswer()],
      [JOINED, GONE],
      [GONE, GONE],
    ]);
    expect(await whatCameOfJoin(JOIN, parts)).toMatchObject({ kind: "unknown" });
    expect(await whatCameOfJoin(JOIN, parts)).toMatchObject({ kind: "saved" });
    expect(await whatCameOfJoin(JOIN, parts)).toMatchObject({ refusal: { behind: "list" } });
    expect(parts.mergeRequirements).not.toHaveBeenCalled();
  });
});

// The words of the first can be the joined ones already, so they prove nothing.
// The first has to say that this person joined it, after the page last saw it.
describe("whether it was this join", () => {
  const OWN: Join = { ...JOIN, words: ONE.requirement_text };
  const MINE = looked("ELIG-002", "joined", ASHA, { mandatory: false });
  const FAR = { kind: "other", other: null, why: "gone" };
  // The same is found before it is sent, after a lost answer, and by "Check
  // again".
  const found = async (join: Join, one: RequirementDetailResponse) => {
    const before = api([[one, GONE]]);
    const after = api(
      [
        [join.shown as RequirementDetailResponse, OTHER],
        [one, GONE],
      ],
      noAnswer(),
    );
    const again = api([[one, GONE]]);
    const ends = [
      await joinRequirements(join, before),
      await joinRequirements(join, after),
      await whatCameOfJoin(join, again),
    ];
    expect([before, after, again].map(timesAsked)).toEqual([
      [2, 0],
      [4, 1],
      [2, 0],
    ]);
    return ends;
  };

  it("is known by who joined it and when, though its words are the first one's own", async () => {
    const saved = { kind: "saved", one: MINE };
    expect(await found(OWN, MINE)).toEqual([saved, saved, saved]);
  });

  it("a colleague joined the other one into a third: nothing was joined here", async () => {
    expect(await found(OWN, ONE)).toEqual([FAR, FAR, FAR]);
    const theirs = looked("ELIG-002", "confirmed", VIKRAM, { mandatory: false });
    expect(await found(OWN, theirs)).toEqual([FAR, FAR, FAR]);
  });

  it("nor is it by a join that the page had seen, a colleague's, or another act of mine", async () => {
    expect(await found({ ...OWN, shown: MINE }, MINE)).toEqual([FAR, FAR, FAR]);
    const theirs = looked("ELIG-002", "joined", VIKRAM, { mandatory: false });
    expect(await found(OWN, theirs)).toEqual([FAR, FAR, FAR]);
    const changed = looked("ELIG-002", "changed", ASHA, { mandatory: false });
    expect(await found(OWN, changed)).toEqual([FAR, FAR, FAR]);
  });

  it("a second join of this person's is known by its time", async () => {
    const shown = { ...MINE, last_review: review("joined", ASHA, "2026-12-19T06:00:00Z") };
    const saved = { kind: "saved", one: MINE };
    expect(await found({ ...OWN, shown }, MINE)).toEqual([saved, saved, saved]);
  });

  it("a join of mine with other words, in another window, is not this one", async () => {
    const other = { ...MINE, requirement_text: "Other words." };
    expect(await found(OWN, other)).toEqual([
      { kind: "moved", one: other },
      { kind: "crossed", one: other },
      { kind: "crossed", one: other },
    ]);
  });
});
