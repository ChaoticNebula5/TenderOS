import { describe, expect, it } from "vitest";

import type { ComplianceTraceResponse } from "../api/client";
import {
  ANSWERS,
  SAY_WHY,
  SAY_WHY_OR_LEAVE,
  asItIs,
  isTouched,
  savedAs,
  tenderosSays,
  theirChanges,
  typedWords,
} from "./formRules";
import {
  answered,
  changed,
  confirmed,
  openedAgain,
  proof,
  reworded,
  rowOf,
  traceFor,
} from "./testCompliance";
import type { Pair, Status } from "./testCompliance";

// What a save of the form does, for each answer that can be in effect and each that
// can be picked. The words over the button are for the same act (consequence.ts).

const save = (
  pair: Pair,
  status: Status,
  reason = "",
  trace: ((row: ReturnType<typeof rowOf>) => ComplianceTraceResponse) | null = null,
) => {
  const row = rowOf(pair);
  return savedAs({ ...row, entry: row.entry! }, { status, reason }, trace?.(row) ?? null);
};

describe("TenderOS's answer is in effect", () => {
  const its = answered("A-1", "non_compliant");

  it("the same and no reason is a yes to it", () => {
    expect(save(its, "non_compliant")).toEqual({
      act: { act: "keep" },
      change: { act: "keep" },
      missing: null,
      asksWhy: true,
    });
  });

  it("and nothing at all once somebody has said yes: then it wants a reason", () => {
    expect(save(confirmed(its), "non_compliant")).toEqual({
      act: { act: "change", status: "non_compliant" },
      change: null,
      missing: SAY_WHY_OR_LEAVE,
      asksWhy: true,
    });
  });

  it("the same with a reason is a change of the reason alone", () => {
    expect(save(its, "non_compliant", "  The letter is missing. ").change).toEqual({
      act: "change",
      reason: "The letter is missing.",
    });
  });

  it("another one wants a reason, and is sent with it", () => {
    const empty = save(its, "fully_compliant", "   ");
    expect([empty.change, empty.missing, empty.asksWhy]).toEqual([null, SAY_WHY, true]);
    // What it would mean is said before there is a reason.
    expect(empty.act).toEqual({ act: "change", status: "fully_compliant" });
    expect(save(its, "fully_compliant", "We have it.").change).toEqual({
      act: "change",
      status: "fully_compliant",
      reason: "We have it.",
    });
  });
});

describe("a person's answer is in effect", () => {
  const theirs = changed("A-1", "fully_compliant", { tenderos: "partially_compliant" });

  it("TenderOS's is taken, and no reason is asked, whatever was typed", () => {
    for (const reason of ["", "Typed before."]) {
      expect(save(theirs, "partially_compliant", reason)).toEqual({
        act: { act: "take" },
        change: { act: "take" },
        missing: null,
        asksWhy: false,
      });
    }
  });

  it("not while TenderOS has not checked the new words: then it is an answer like the others", () => {
    const old = reworded(theirs);
    expect(tenderosSays(old.entry!, "partially_compliant")).toBe(false);
    expect(save(old, "partially_compliant").missing).toBe(SAY_WHY);
    expect(save(old, "partially_compliant", "It is partly so.").change).toEqual({
      act: "change",
      status: "partially_compliant",
      reason: "It is partly so.",
    });
  });

  it("any other wants a reason", () => {
    expect(save(theirs, "non_compliant").missing).toBe(SAY_WHY);
  });

  it("the same one without a reason is kept where it needs a look, and nothing where it does not", () => {
    expect(save(theirs, "fully_compliant").missing).toBe(SAY_WHY_OR_LEAVE);
    expect(save(openedAgain("A-1", "fully_compliant"), "fully_compliant").change).toEqual({
      act: "keep",
    });
    expect(save(reworded(theirs), "fully_compliant").change).toEqual({ act: "keep" });
  });
});

// TenderOS found no proof, a person said met, the proof came in, and TenderOS says met
// too. Theirs still rests on nothing.
describe("both say the same", () => {
  const both = openedAgain("A-1", "fully_compliant", {
    tenderos: "fully_compliant",
    noProof: true,
  });
  const COUNTS = [proof()];

  it("and only TenderOS's has the proof: it is taken, and a reason can still be given", () => {
    const does = save(both, "fully_compliant", "", (row) => traceFor(row, [], COUNTS));
    expect(does).toEqual({
      act: { act: "take" },
      change: { act: "take" },
      missing: null,
      asksWhy: true,
    });
    const why = save(both, "fully_compliant", "As I said.", (row) => traceFor(row, [], COUNTS));
    expect(why.change).toEqual({ act: "change", reason: "As I said." });
  });

  it("and neither has it, or nobody knows yet: theirs is kept", () => {
    const none = save(both, "fully_compliant", "", (row) => traceFor(row, [], []));
    expect(none.change).toEqual({ act: "keep" });
    expect(save(both, "fully_compliant").change).toEqual({ act: "keep" });
  });

  it("and both have it: theirs is kept", () => {
    const fine = openedAgain("A-1", "fully_compliant", { tenderos: "fully_compliant" });
    const does = save(fine, "fully_compliant", "", (row) => traceFor(row, COUNTS));
    expect(does.change).toEqual({ act: "keep" });
  });
});

describe("what is typed", () => {
  const { entry } = answered("A-1", "non_compliant");

  it("opens on the answer there is, with nothing written", () => {
    expect(asItIs(entry!)).toEqual({ status: "non_compliant", reason: "" });
    expect(isTouched(entry!, asItIs(entry!))).toBe(false);
    expect(isTouched(entry!, { status: "non_compliant", reason: " \n" })).toBe(false);
    expect(isTouched(entry!, { status: "non_compliant", reason: "x" })).toBe(true);
    expect(isTouched(entry!, { status: "fully_compliant", reason: "" })).toBe(true);
  });

  it("is said back to a person who cannot save it any more", () => {
    expect(typedWords(entry!, { status: "partially_compliant", reason: " Half of it. " })).toBe(
      "Partly met: Half of it.",
    );
    expect(typedWords(entry!, { status: "non_compliant", reason: "No letter." })).toBe(
      "No letter.",
    );
    expect(typedWords(entry!, { status: "clarification_required", reason: "" })).toBe(
      "We have to ask the client",
    );
    expect(typedWords(entry!, asItIs(entry!))).toBe("");
  });

  it("has the five answers, each once", () => {
    expect(ANSWERS.map(({ words }) => words)).toEqual([
      "Met",
      "Partly met",
      "Not met",
      "No proof yet",
      "We have to ask the client",
    ]);
  });
});

it("says what a colleague changed under an open form, and nothing that stayed", () => {
  const before = answered("A-1", "non_compliant").entry!;
  const now = changed("A-1", "partially_compliant", { why: "Half of it is there." }).entry!;
  expect(theirChanges(before, now)).toEqual([
    { label: "The answer", words: "Partly met" },
    { label: "Why", words: "Half of it is there." },
  ]);
  // A yes to it changes nothing of what the form shows.
  expect(theirChanges(before, confirmed(answered("A-1", "non_compliant")).entry!)).toEqual([]);
  // An answer the api got since is said as it is.
  expect(theirChanges(before, { ...before, status: "not_needed" })).toEqual([
    { label: "The answer", words: "not needed" },
  ]);
});
