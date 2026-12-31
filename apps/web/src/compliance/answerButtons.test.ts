import { describe, expect, it } from "vitest";

import type { ComplianceTraceResponse } from "../api/client";
import { answerButtons, checksOnSheet } from "./answerButtons";
import type { ButtonFacts } from "./answerButtons";
import {
  READER,
  VIKRAM,
  answered,
  changed,
  confirmed,
  openedAgain,
  proof,
  reworded,
  rowOf,
  traceFor,
  unchecked,
  withoutProof,
} from "./testCompliance";
import type { Pair, Status } from "./testCompliance";

// Which buttons an open row has, what each is called, and which one is the bold one:
// the one that clears the way to the sign-off, or the yes to what TenderOS says.
// Written here as "**words**" for the bold one, and in the row's order.

const COUNTS = [proof()];
const RAN_OUT = [proof({ validity_status: "expired" })];

type Traced = ((row: ReturnType<typeof rowOf>) => ComplianceTraceResponse) | null;
const WITH_PROOF: Traced = (row) => traceFor(row, COUNTS);
const NONE: Traced = (row) => traceFor(row, []);

const factsOf = (
  row: ReturnType<typeof rowOf>,
  trace: Traced,
  more: Partial<ButtonFacts> = {},
) => ({
  mayAdd: true,
  trace: trace?.(row) ?? null,
  failed: false,
  reader: READER,
  ...more,
});

function buttons(pair: Pair, trace: Traced = null, more: Partial<ButtonFacts> = {}): string[] {
  const row = rowOf(pair);
  return answerButtons(row, factsOf(row, trace, more)).map(({ words, look }) =>
    look === "primary" ? `**${words}**` : words,
  );
}

describe("TenderOS's answer, which nobody has confirmed", () => {
  it.each<[string, Pair, Traced, string[]]>([
    ["not checked", unchecked("A-1"), null, ["**Check it**"]],
    [
      "not met",
      answered("A-1", "non_compliant"),
      NONE,
      ["**Confirm it is not met**", "Change the answer", "Check it again"],
    ],
    [
      "partly met",
      answered("A-1", "partially_compliant"),
      WITH_PROOF,
      ["**Confirm it is partly met**", "Change the answer", "Check it again"],
    ],
    // Confirming it would leave the block standing.
    [
      "partly met, and no proof counts",
      withoutProof(answered("A-1", "partially_compliant")),
      (row) => traceFor(row, RAN_OUT),
      ["Confirm it is partly met", "Change the answer", "**Check it again**"],
    ],
    // "Check it again" is on the empty sheet.
    [
      "no proof",
      answered("A-1", "evidence_unavailable"),
      NONE,
      ["**Add the proof**", "Confirm there is no proof", "Change the answer"],
    ],
    [
      "no proof, and the sheet has some that does not count",
      answered("A-1", "evidence_unavailable"),
      (row) => traceFor(row, RAN_OUT),
      ["**Add the proof**", "Confirm there is no proof", "Change the answer", "Check it again"],
    ],
    [
      "ask the client",
      answered("A-1", "clarification_required", { question: "Which one?" }),
      NONE,
      ["**Confirm we have to ask**", "Change the answer"],
    ],
    ["met", answered("A-1"), WITH_PROOF, ["Confirm it is met", "Change the answer"]],
  ])("%s", (_name, pair, trace, words) => {
    expect(buttons(pair, trace)).toEqual(words);
  });
});

describe("one that somebody has answered or confirmed", () => {
  it.each<[string, Pair, Traced, string[]]>([
    ["met", confirmed(answered("A-1")), WITH_PROOF, ["Change the answer"]],
    [
      "not met",
      confirmed(answered("A-1", "non_compliant")),
      NONE,
      ["Change the answer", "Check it again"],
    ],
    [
      "partly met",
      confirmed(answered("A-1", "partially_compliant")),
      WITH_PROOF,
      ["Change the answer", "Check it again"],
    ],
    [
      "ask the client",
      confirmed(answered("A-1", "clarification_required")),
      NONE,
      ["Change the answer", "Check it again"],
    ],
    [
      "no proof",
      confirmed(answered("A-1", "evidence_unavailable")),
      NONE,
      ["Change the answer", "Add the proof"],
    ],
  ])("%s has none in bold: nothing is asked", (_name, pair, trace, words) => {
    expect(buttons(pair, trace)).toEqual(words);
  });
});

describe("no proof that counts", () => {
  it("TenderOS's own answer: a check clears it or lowers it", () => {
    expect(buttons(withoutProof(answered("A-1", "fully_compliant")), NONE)).toEqual([
      "**Check it again**",
      "Add the proof",
      "Change the answer",
    ]);
  });

  it("a person's stays as it is until there is proof", () => {
    const theirs = changed("A-1", "fully_compliant", { noProof: true });
    expect(buttons(theirs, NONE)).toEqual([
      "**Add the proof**",
      "Check it again",
      "Change the answer",
    ]);
    // An approver cannot add any.
    expect(buttons(theirs, NONE, { mayAdd: false })).toEqual([
      "**Check it again**",
      "Change the answer",
    ]);
  });
});

it("a person who may not add to the library is not sent there", () => {
  const none = answered("A-1", "evidence_unavailable");
  expect(buttons(none, NONE, { mayAdd: false })).toEqual([
    "**Confirm there is no proof**",
    "Change the answer",
  ]);
  expect(buttons(confirmed(none), NONE, { mayAdd: false })).toEqual(["Change the answer"]);
});

describe("its words changed", () => {
  it("TenderOS has not checked the new ones: a check first, or a yes without it", () => {
    const says = (status: Status) => buttons(reworded(answered("A-1", status)));
    expect(says("fully_compliant")).toEqual([
      "**Check it again**",
      "It is still met",
      "Change the answer",
    ]);
    expect(says("partially_compliant")[1]).toBe("It is still partly met");
    expect(says("non_compliant")[1]).toBe("It is still not met");
    expect(says("evidence_unavailable")[1]).toBe("There is still no proof");
    expect(says("clarification_required")[1]).toBe("We still have to ask");
  });

  it("TenderOS has: a yes to its answer", () => {
    const now = reworded(answered("A-1"), { answers: true });
    expect(buttons(now, WITH_PROOF)).toEqual(["**Confirm it is met**", "Change the answer"]);
    expect(buttons(withoutProof(now), NONE)).toEqual([
      "Confirm it is met",
      "Change the answer",
      "**Check it again**",
    ]);
  });
});

// Opened again, or its words changed and TenderOS has checked them: the same rule.
describe.each<[string, (status: Status, facts: Parameters<typeof openedAgain>[2]) => Pair]>([
  ["opened again", (status, facts) => openedAgain("A-1", status, facts)],
  [
    "new words, checked, against a person's answer",
    (status, facts) => reworded(changed("A-1", status, facts), { answers: true }),
  ],
])("%s: both answers are offered", (_name, make) => {
  const says = (
    status: Status,
    tenderos: Status,
    [own, latest]: [typeof COUNTS, typeof COUNTS],
    more: Partial<Parameters<typeof openedAgain>[2]> = {},
  ) => {
    const isMet = status === "fully_compliant" || status === "partially_compliant";
    const noProof = isMet && own !== COUNTS;
    return buttons(make(status, { tenderos, noProof, ...more }), (row) =>
      traceFor(row, own, latest),
    );
  };

  it("theirs is the bold one while either would leave nothing blocking", () => {
    expect(says("fully_compliant", "partially_compliant", [COUNTS, COUNTS])).toEqual([
      "**Keep my answer, met**",
      "Take partly met",
      "Change the answer",
    ]);
  });

  it("TenderOS's is, when only that leaves nothing blocking", () => {
    expect(says("non_compliant", "fully_compliant", [[], COUNTS])).toEqual([
      "Keep my answer, not met",
      "**Take met**",
      "Change the answer",
    ]);
    expect(says("fully_compliant", "partially_compliant", [RAN_OUT, COUNTS])[1]).toBe(
      "**Take partly met**",
    );
  });

  it("theirs is, when neither does", () => {
    expect(says("non_compliant", "evidence_unavailable", [[], []])).toEqual([
      "**Keep my answer, not met**",
      "Take “no proof”",
      "Change the answer",
    ]);
  });

  it("both say the same: TenderOS's brings its proof, and is bold where theirs has none", () => {
    expect(says("fully_compliant", "fully_compliant", [[], COUNTS])).toEqual([
      "Keep my answer, met",
      "**Use TenderOS's answer and its proof**",
      "Change the answer",
    ]);
    expect(says("fully_compliant", "fully_compliant", [COUNTS, COUNTS])).toEqual([
      "**Keep my answer, met**",
      "Use TenderOS's answer and its proof",
      "Change the answer",
    ]);
  });

  it("keeps the order while the proof is read, and theirs is bold", () => {
    const pair = make("non_compliant", { tenderos: "fully_compliant" });
    expect(buttons(pair)).toEqual(["**Keep my answer, not met**", "Take met", "Change the answer"]);
  });

  it("is not 'my answer' when a colleague gave it", () => {
    const pair = make("clarification_required", { tenderos: "fully_compliant", by: VIKRAM });
    expect(buttons(pair)[0]).toBe("**Keep “ask the client”**");
  });
});

it("opened again, and TenderOS's answer is for older words: it is not offered", () => {
  const pair = openedAgain("A-1", "fully_compliant");
  const old = { one: pair.one, entry: { ...pair.entry!, analysis_for_current_wording: false } };
  expect(buttons(old, WITH_PROOF)).toEqual([
    "**Keep my answer, met**",
    "Check it again",
    "Change the answer",
  ]);
});

describe("Check it again on the empty sheet", () => {
  const onSheet = (pair: Pair, trace: Traced) => {
    const row = rowOf(pair);
    return checksOnSheet(row, factsOf(row, trace));
  };

  it("is there where the row has none, and never beside the row's own", () => {
    expect(onSheet(answered("A-1", "evidence_unavailable"), NONE)).toBe(true);
    expect(onSheet(answered("A-1", "clarification_required"), NONE)).toBe(true);
    expect(onSheet(answered("A-1", "non_compliant"), NONE)).toBe(false);
    expect(onSheet(answered("A-1", "evidence_unavailable"), WITH_PROOF)).toBe(false);
    // Nobody knows yet whether it is empty.
    expect(onSheet(answered("A-1", "evidence_unavailable"), null)).toBe(false);
    expect(onSheet(unchecked("A-1"), null)).toBe(false);
  });

  it("stands in the row when the proof could not be read", () => {
    const none = answered("A-1", "evidence_unavailable");
    expect(buttons(none, null)).not.toContain("Check it again");
    expect(buttons(none, null, { failed: true })).toContain("Check it again");
  });
});

it("the first that is not the bold one has a border, and the rest are words", () => {
  const looks = (pair: Pair) => {
    const row = rowOf(pair);
    return answerButtons(row, factsOf(row, NONE)).map(({ look }) => look);
  };
  expect(looks(answered("A-1", "non_compliant"))).toEqual(["primary", "secondary", "text"]);
  expect(looks(withoutProof(answered("A-1", "partially_compliant")))).toEqual([
    "secondary",
    "text",
    "primary",
  ]);
  expect(looks(answered("A-1"))).toEqual(["secondary", "text"]);
});
