import { describe, expect, it } from "vitest";

import type { RowAct } from "./answerButtons";
import { howManyPapers, isClosed, mayDo, papersInEffect, papersOfLatest } from "./closedAnswers";
import {
  ACCOUNTS,
  GUARANTEE,
  IN_EFFECT_ONLY,
  LATEST_ONLY,
  answered,
  closed,
  paper,
  wroteAfter,
} from "./testCompliance";
import type { Pair } from "./testCompliance";

// What the api would refuse on an answer that is closed to whoever reads it, for
// each of its two sides. The same table stands on the server's side
// (tests/integration/test_closed_answers.py): a yes is about the answer in effect,
// taking is about TenderOS's latest, and a change is about both.

const entryOf = ({ entry }: Pair) => entry!;
const A = answered("A-1", "non_compliant");

const SIDES = {
  neither: entryOf(wroteAfter(A)),
  "the answer in effect": entryOf(closed(A, paper(ACCOUNTS, IN_EFFECT_ONLY))),
  "TenderOS's latest": entryOf(closed(A, paper(ACCOUNTS, LATEST_ONLY))),
  both: entryOf(closed(A)),
};
type Side = keyof typeof SIDES;

describe("what the api would refuse", () => {
  const ACTS: RowAct[] = ["keep", "take", "change", "check", "proof"];

  it.each<[Side, RowAct[]]>([
    ["neither", ["keep", "take", "change", "check", "proof"]],
    ["the answer in effect", ["take", "check", "proof"]],
    ["TenderOS's latest", ["keep", "check", "proof"]],
    // To check again and to add the proof decide nothing.
    ["both", ["check", "proof"]],
  ])("closed is %s", (side, allowed) => {
    expect(ACTS.filter((act) => mayDo(act, SIDES[side]))).toEqual(allowed);
    expect(isClosed(SIDES[side])).toBe(side !== "neither");
  });

  it("closes nothing where there is no answer", () => {
    expect(isClosed(null)).toBe(false);
  });

  // The papers are named to everybody. Only the api says to whom they are closed.
  it("does not take an answer for closed because papers were read for it", () => {
    expect(SIDES.neither.money_papers).toHaveLength(1);
    expect(isClosed(SIDES.neither)).toBe(false);
  });
});

describe("the papers behind it", () => {
  const entry = entryOf(
    closed(A, paper(ACCOUNTS, LATEST_ONLY), paper(GUARANTEE, IN_EFFECT_ONLY), paper("Tax return")),
  );
  const names = (papers: { name: string }[]) => papers.map(({ name }) => name);

  it("are told apart by the side they were read for", () => {
    expect(names(papersInEffect(entry))).toEqual([GUARANTEE, "Tax return"]);
    expect(names(papersOfLatest(entry))).toEqual([ACCOUNTS, "Tax return"]);
  });

  it("are counted once, however many answers they are behind", () => {
    const [one, two, other] = [
      closed(answered("A-1")),
      closed(answered("A-2")),
      closed(answered("A-3"), paper(GUARANTEE)),
    ].map(entryOf);
    expect(howManyPapers([one, two])).toBe(1);
    expect(howManyPapers([one, two, other])).toBe(2);
    expect(howManyPapers([])).toBe(0);
  });
});
