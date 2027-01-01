import { describe, expect, it } from "vitest";

import type { Rich } from "../bid/wordParts";
import { barSays, finishConsequence, sendBackWords } from "./barWords";
import {
  answered,
  closed,
  confirmed,
  met,
  openCompliance,
  rowsFrom,
  signOffBackToCompliance,
  unchecked,
  withoutProof,
} from "./testCompliance";
import type { Pair } from "./testCompliance";
import { countsOf } from "./titleWords";

// What the bar says is left, from the same numbers as the title, and what each of its
// questions leads to.

const notMet = (code: string) => answered(code, "non_compliant");

it.each<[string, Pair[], string, string]>([
  [
    "several",
    [...met(3), notMet("A-1"), notMet("A-2"), notMet("A-3"), notMet("A-4")],
    "Four still need you.",
    "Four still need a person.",
  ],
  ["one", [...met(3), notMet("A-1")], "One still needs you.", "One still needs a person."],
  [
    "none",
    [...met(3), confirmed(notMet("A-1"))],
    "Nothing is left to look at.",
    "Nothing is left to look at.",
  ],
  // Those that are closed to somebody who answers stand beside their own.
  [
    "some of theirs, and some that wait for somebody else",
    [...met(1), notMet("A-1"), notMet("A-2"), closed(notMet("A-3")), closed(notMet("A-4"))],
    "Two still need you, and two wait for somebody else.",
    "Four still need a person.",
  ],
  [
    "one of each",
    [notMet("A-1"), closed(notMet("A-2"))],
    "One still needs you, and one waits for somebody else.",
    "Two still need a person.",
  ],
  [
    "none of theirs, and two that wait",
    [...met(1), closed(notMet("A-1")), closed(notMet("A-2"))],
    "Nothing else needs you. Two wait for somebody else.",
    "Two still need a person.",
  ],
  [
    "none of theirs, and one that waits",
    [closed(notMet("A-1"))],
    "Nothing else needs you. One waits for somebody else.",
    "One still needs a person.",
  ],
  [
    "a closed one that needs nobody",
    [...met(1), closed(answered("A-1"))],
    "Nothing is left to look at.",
    "Nothing is left to look at.",
  ],
  // It blocks the sign-off, and nobody has to look at it: the title says that.
  [
    "a met one whose proof ran out",
    [withoutProof(answered("A-1"))],
    "Nothing is left to look at.",
    "Nothing is left to look at.",
  ],
  ["no requirement at all", [], "There is nothing to check.", "There is nothing to check."],
])("%s", (_name, pairs, yours, theirs) => {
  const counts = countsOf(rowsFrom(pairs));
  expect(barSays(counts, true)).toBe(yours);
  expect(barSays(counts, false)).toBe(theirs);
});

const plain = (words: Rich) =>
  words.map((part) => (typeof part === "string" ? part : part.b)).join("");
const bold = (words: Rich) => words.flatMap((part) => (typeof part === "string" ? [] : [part.b]));

describe("what finishing leads to", () => {
  const FIRST = openCompliance();
  const finish = (
    pairs: Pair[],
    { gate = FIRST, gates = [FIRST] as Parameters<typeof finishConsequence>[1]["gates"] } = {},
    unsaved: string[] = [],
  ) => finishConsequence(rowsFrom(pairs), { gate, gates, unsaved });

  it("says how many still block, that they can be changed later, and what is next", () => {
    const said = finish([
      ...met(3),
      ...["A-1", "A-2", "A-3"].map((code) => confirmed(notMet(code))),
    ]);
    expect(plain(said)).toBe(
      "Three answers still block the sign-off. You can change an answer later. The team is next.",
    );
    expect(bold(said)).toEqual(["Three answers still block the sign-off."]);
  });

  it("puts first, in bold, what nobody has looked at", () => {
    const said = finish([...met(3), notMet("A-1"), notMet("A-2")]);
    expect(plain(said)).toBe(
      "Two still need you. They stay as they are. Two answers still block the sign-off. You can change an answer later. The team is next.",
    );
    expect(bold(said)).toEqual(["Two still need you."]);
    expect(plain(finish([notMet("A-1")]))).toMatch(
      /^One still needs you\. It stays as it is\. One/,
    );
  });

  it("says beside them how many wait for somebody else", () => {
    const shut = [closed(notMet("B-1")), closed(notMet("B-2"))];
    const both = finish([...met(3), notMet("A-1"), notMet("A-2"), ...shut]);
    expect(plain(both)).toBe(
      "Two still need you, and two wait for somebody else. They stay as they are. Four answers still block the sign-off. You can change an answer later. The team is next.",
    );
    expect(bold(both)).toEqual(["Two still need you, and two wait for somebody else."]);
    const none = finish([...met(3), ...shut]);
    expect(plain(none)).toBe(
      "Two wait for somebody else. They stay as they are. Two answers still block the sign-off. You can change an answer later. The team is next.",
    );
    expect(bold(none)).toEqual(["Two wait for somebody else."]);
    // One of one, and there is none that they could change.
    expect(plain(finish([closed(notMet("B-1"))]))).toBe(
      "One waits for somebody else. It stays as it is. One answer still blocks the sign-off. An answer can still be changed later. The team is next.",
    );
  });

  it("one that was never checked has no answer to count", () => {
    expect(plain(finish([unchecked("A-1")]))).toContain(
      "One requirement still blocks the sign-off.",
    );
    expect(plain(finish([unchecked("A-1"), notMet("A-2")]))).toContain(
      "Two requirements still block the sign-off.",
    );
  });

  it("says nothing of blocks where there are none", () => {
    expect(plain(finish(met(2)))).toBe("You can change an answer later. The team is next.");
    expect(bold(finish(met(2)))).toEqual([]);
    expect(plain(finish([]))).toBe("The team is next.");
  });

  it("does not promise the team when the sign-off asked for compliance alone", () => {
    const back = signOffBackToCompliance();
    const gate = openCompliance({ reopened_from_gate_id: back.gate_id });
    expect(plain(finish(met(2), { gate, gates: [back, gate] }))).toBe(
      "You can change an answer later. TenderOS carries on with the bid.",
    );
  });

  it("names what was written and is not saved", () => {
    expect(bold(finish(met(2), undefined, ["A-1"]))).toEqual([
      "What you wrote for A-1 is not saved.",
    ]);
    expect(plain(finish(met(2), undefined, ["A-1", "A-2"]))).toMatch(
      /What you wrote for two requirements is not saved\.$/,
    );
  });
});

it("sending it back says what stays and what can be opened again", () => {
  expect(sendBackWords(38)).toEqual({
    question: "Send it back for another check?",
    consequence:
      "TenderOS checks all 38 again with your note. An answer somebody changed stays. One somebody changed or confirmed needs a look again only if TenderOS's own answer is another one now.",
  });
  expect(sendBackWords(1).consequence).toMatch(/^TenderOS checks the one requirement again/);
  expect(sendBackWords(2).consequence).toMatch(/^TenderOS checks both again/);
  expect(sendBackWords(0).consequence).toMatch(/^TenderOS checks the requirements again/);
});
