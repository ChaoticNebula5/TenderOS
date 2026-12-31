import { describe, expect, it } from "vitest";
import { formatDate } from "../format/date";
import { closedWhileWriting, endWords, lineWords } from "./decisionWords";
import { nameDeciders, whoConfirms } from "./people";
import type { DecisionEnd } from "./settleDecision";
import { DECIDED_AT, ME, closedGate, decidedGate, decider } from "./testGates";

const AT = formatDate(DECIDED_AT);
const [ASHA, VIKRAM, MEERA, PAT] = [
  decider("u-asha", "Asha Rao"),
  decider("u-vikram", "Vikram Menon"),
  decider("u-meera", "Meera Iyer"),
  decider(ME, "Pat Person"),
];
const many = (count: number) =>
  Array.from({ length: count }, (_, i) => decider(`u-${i}`, `Person ${i + 1}`));

describe("the people who may decide", () => {
  it.each([
    ["nobody", [], ""],
    ["one", [ASHA], "Asha Rao"],
    ["two", [ASHA, VIKRAM], "Asha Rao or Vikram Menon"],
    ["three", [ASHA, VIKRAM, MEERA], "Asha Rao, Vikram Menon or Meera Iyer"],
    ["the reader, first", [ASHA, PAT, MEERA], "You, Asha Rao or Meera Iyer"],
    ["the reader alone", [PAT], "You"],
    ["four", many(4), "Person 1, Person 2, Person 3 and 1 other"],
    ["seven", many(7), "Person 1, Person 2, Person 3 and 4 others"],
    ["sixty", many(60), "Person 1, Person 2, Person 3 and 57 others"],
    ["many, with the reader last", [...many(6), PAT], "You, Person 1, Person 2 and 4 others"],
  ])("are named: %s", (_case, deciders, words) => {
    expect(nameDeciders(deciders, ME)).toBe(words);
  });

  it("has no You where nobody is known to be reading", () => {
    expect(nameDeciders([PAT], null)).toBe("Pat Person");
  });

  const ROLES = "A bid manager or an admin";
  it.each([
    ["two of them", [ASHA, VIKRAM], ROLES, 4, "Asha Rao or Vikram Menon confirms them."],
    ["one, for one answer", [ASHA], ROLES, 1, "Asha Rao confirms it."],
    ["many", many(4), ROLES, 2, "Person 1, Person 2, Person 3 and 1 other confirm them."],
    ["by their role, where the review names nobody", [], ROLES, 2, `${ROLES} confirms them.`],
    ["nobody at all", [], null, 2, null],
  ])("confirm the answers, said to somebody who may not: %s", (_case, who, may, count, words) => {
    expect(whoConfirms(who, "u-somebody", may, count)).toBe(words);
  });
});

const decided = null;
const ENDS: [string, DecisionEnd, string | null][] = [
  ["saved", { kind: "saved", decided, noteLeftOut: false }, null],
  [
    "saved before, with another note",
    { kind: "saved", decided, noteLeftOut: true },
    "Your decision was already saved, with its first note.",
  ],
  [
    "decided by the same person",
    { kind: "mine", decided, decision: "request_changes", at: DECIDED_AT },
    `You had already sent this review back, ${AT}. This decision was not saved.`,
  ],
  [
    "approved by somebody else",
    { kind: "theirs", decided, name: "Asha Rao", decision: "approve", at: DECIDED_AT },
    `Asha Rao had already approved this review, ${AT}. Your decision was not saved.`,
  ],
  [
    "rejected by somebody else",
    { kind: "theirs", decided, name: "Asha Rao", decision: "reject", at: null },
    "Asha Rao had already rejected this review. Your decision was not saved.",
  ],
  [
    "decided by somebody with no name, in a way this app does not know",
    { kind: "theirs", decided, name: null, decision: null, at: null },
    "Somebody else had already decided this review. Your decision was not saved.",
  ],
  [
    "closed by a cancel",
    { kind: "closed", decided, at: DECIDED_AT },
    `This review was already closed, ${AT}. Your decision was not saved.`,
  ],
  [
    "the role may not",
    { kind: "not-allowed", decided, deciders: [ASHA, MEERA] },
    "Your role cannot decide this review. Asha Rao or Meera Iyer can.",
  ],
  [
    "the role may not, and nobody is known who may",
    { kind: "not-allowed", decided, deciders: [] },
    "Your role cannot decide this review.",
  ],
  [
    "refused by a rule",
    { kind: "refused", decided, message: "Three is the most." },
    "Three is the most.",
  ],
  ["not saved", { kind: "not-saved", decided }, "Your decision has not been saved. Try again."],
  [
    "not known, with no server",
    { kind: "unknown", decided, reached: false },
    "Could not reach the server, so it is not known whether your decision was saved.",
  ],
  [
    "not known, with a server",
    { kind: "unknown", decided, reached: true },
    "It is not known yet whether your decision was saved.",
  ],
];

describe("how a decision ended, in words", () => {
  it.each(ENDS)("%s", (_case, end, words) => {
    expect(endWords(end)).toBe(words);
  });

  it.each([
    ["approve", "Compliance review approved on Kaveri Metro."],
    ["reject", "Compliance review rejected on Kaveri Metro."],
    ["request_changes", "Compliance review sent back on Kaveri Metro."],
  ] as const)("names the review and the bid to a person who has left: %s", (decision, text) => {
    const end: DecisionEnd = { kind: "saved", decided, noteLeftOut: false };
    expect(lineWords("compliance_review", decision, end, "Kaveri Metro")).toEqual({
      tone: "done",
      text,
    });
  });

  it("says the same about a note that was left out", () => {
    const end: DecisionEnd = { kind: "saved", decided, noteLeftOut: true };
    expect(lineWords("cost_budget", "approve", end, null)).toEqual({
      tone: "done",
      text: "Cost budget approved. Your decision was already saved, with its first note.",
    });
  });

  it.each(ENDS.filter(([, end]) => end.kind !== "saved"))(
    "gives the panel's own sentence after the review's name: %s",
    (_case, end, words) => {
      expect(lineWords("compliance_review", "approve", end, "Kaveri Metro")).toEqual({
        tone: "failed",
        text: `Compliance review on Kaveri Metro: ${words}`,
      });
    },
  );
});

describe("a review that closed while somebody was writing", () => {
  it.each([
    [
      "somebody else",
      decidedGate(ASHA),
      `Asha Rao approved this review while you were writing, ${AT}.`,
    ],
    [
      "the same person",
      decidedGate(PAT, "reject"),
      `You rejected this review in another tab while you were writing, ${AT}.`,
    ],
    ["a cancel", closedGate(), `This review was closed while you were writing, ${AT}.`],
  ])("says who: %s", (_case, gate, words) => {
    expect(closedWhileWriting(gate, ME)).toBe(words);
  });

  it("never says You where nobody is known to be reading", () => {
    expect(closedWhileWriting({ ...decidedGate(PAT), decided_by: null }, null)).toContain(
      "Pat Person approved",
    );
  });
});
