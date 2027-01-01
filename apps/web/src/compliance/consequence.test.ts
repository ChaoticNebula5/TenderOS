import { describe, expect, it } from "vitest";

import type { ComplianceBlock, ComplianceTraceResponse } from "../api/client";
import type { Rich } from "../bid/wordParts";
import type { AnswerMode } from "./answers";
import cases from "./consequenceCases.json";
import {
  answerNow,
  blocksAfter,
  consequenceWords,
  isTakingFreer,
  pickedWords,
  proofCounts,
} from "./consequence";
import type { AnswerAct, AnswerNow } from "./consequence";
import {
  ACCOUNTS,
  IN_EFFECT_ONLY,
  LATEST_ONLY,
  READER,
  VIKRAM,
  answered,
  changed,
  closed,
  confirmed,
  openedAgain,
  paper,
  proof,
  reworded,
  rowOf,
  traceFor,
  unchecked,
  withoutProof,
  wroteAfter,
} from "./testCompliance";
import type { Pair, Status } from "./testCompliance";

// The one rule that the page holds itself: what an answer would block, before
// it is given. The cases are in consequenceCases.json, and a test of the api does
// the same acts and compares what comes back.

const PROOF = {
  counts: [{ verified: true, validity_status: "valid" }],
  fails: [{ verified: true, validity_status: "expired" }],
  none: [],
} as const;
type Kind = keyof typeof PROOF;

const act = (one: { act: string; status?: string }) => one as AnswerAct;

describe("what an act leaves blocking", () => {
  it.each(cases.after_a_change)(
    "$to, mandatory $mandatory, on proof that is '$proof'",
    ({ to, mandatory, proof: kind, blocks }) => {
      const now: AnswerNow = {
        mandatory,
        status: "clarification_required",
        evidence: [],
        automatedStatus: "clarification_required",
        automatedEvidence: PROOF[kind as Kind],
        openedAgain: false,
      };
      expect(blocksAfter(now, { act: "change", status: to })).toEqual(blocks);
    },
  );

  it.each(cases.which_proof)("$name", ({ now, act: asked, blocks }) => {
    const facts = now as typeof now & { opened_again?: boolean; answered?: boolean };
    const is: AnswerNow = {
      mandatory: true,
      status: now.status,
      evidence: PROOF[now.own as Kind],
      automatedStatus: now.automated,
      automatedEvidence: PROOF[now.latest as Kind],
      openedAgain: facts.opened_again === true || facts.answered === true,
    };
    expect(blocksAfter(is, act(asked))).toEqual(blocks);
  });

  // TenderOS finds no proof, a person says met, the proof comes in and TenderOS
  // says met too.
  it("only taking TenderOS's answer clears the last block of one answered met without proof", () => {
    const { mandatory, steps } = cases.from_no_proof_to_nothing_blocking;
    let now = null as AnswerNow | null;
    const seen: string[][] = [];
    for (const step of steps) {
      if ("says" in step) {
        const latest = PROOF[step.proof as Kind];
        // Their answer stays, with the proof it had.
        now =
          now === null
            ? {
                mandatory,
                status: step.says!,
                evidence: latest,
                automatedStatus: step.says!,
                automatedEvidence: latest,
                openedAgain: false,
              }
            : {
                ...now,
                automatedStatus: step.says!,
                automatedEvidence: latest,
                openedAgain: true,
              };
        // That it was opened again is the api's own word, and stands beside it.
        const left = step.blocks.filter((block) => block !== "reopened_compliance_decision");
        expect(blocksAfter(now, { act: "keep" })).toEqual(left);
        expect(now.openedAgain).toBe(left.length !== step.blocks.length);
      } else {
        const does = act(step.act!);
        expect(blocksAfter(now!, does)).toEqual(step.blocks);
        seen.push([does.act, ...step.blocks]);
        if (does.act === "change") now = { ...now!, status: does.status };
      }
    }
    expect(seen).toEqual([
      ["change", "compliant_decision_without_valid_evidence"],
      ["keep", "compliant_decision_without_valid_evidence"],
      ["take"],
    ]);
  });

  it("counts a proof only when it is verified and valid", () => {
    expect(proofCounts({ verified: true, validity_status: "valid" })).toBe(true);
    expect(proofCounts({ verified: false, validity_status: "valid" })).toBe(false);
    for (const validity_status of ["expired", "invalid", "unknown", "anything_else"]) {
      expect(proofCounts({ verified: true, validity_status })).toBe(false);
    }
  });

  it("reads the answer on the page as the rule needs it", () => {
    const row = rowOf(openedAgain("A-1", "fully_compliant", { tenderos: "non_compliant" }));
    const mine = [proof({ evidence_link_id: "mine" })];
    const now = answerNow(row, traceFor(row, mine, []));
    expect(now).toEqual({
      mandatory: true,
      status: "fully_compliant",
      evidence: mine,
      automatedStatus: "non_compliant",
      automatedEvidence: [],
      openedAgain: true,
    });
    const isOpened = (pair: Pair) => answerNow(rowOf(pair), traceFor(rowOf(pair))).openedAgain;
    expect(isOpened(changed("A-1", "fully_compliant"))).toBe(false);
    expect(isOpened(reworded(changed("A-1", "fully_compliant"), { answers: true }))).toBe(true);
    expect(isOpened(reworded(changed("A-1", "fully_compliant")))).toBe(false);
    expect(isOpened(reworded(answered("A-1"), { answers: true }))).toBe(false);
  });
});

// ------------------------------------------------------------ in words

const plain = (words: Rich | null) =>
  words === null ? null : words.map((part) => (typeof part === "string" ? part : part.b)).join("");
const bold = (words: Rich | null) =>
  (words ?? []).flatMap((part) => (typeof part === "string" ? [] : [part.b]));

const COUNTS = [proof()];
const RAN_OUT = [proof({ validity_status: "expired" })];

function says(
  pair: Pair,
  mode: AnswerMode = "change",
  trace: ((row: ReturnType<typeof rowOf>) => ComplianceTraceResponse) | null = null,
): Rich | null {
  const row = rowOf(pair, mode);
  return consequenceWords(row, mode, trace?.(row) ?? null, READER);
}

const OPTIONAL = { mandatory: false };

describe("the sentence for an answer as it is", () => {
  it.each<[string, Pair, string | null]>([
    ["met", answered("A-1"), null],
    ["met, optional", answered("A-1", "fully_compliant", {}, OPTIONAL), null],
    [
      "partly met, mandatory",
      answered("A-1", "partially_compliant"),
      "It does not block the sign-off. It is mandatory, so the approver decides whether partly is enough.",
    ],
    [
      "partly met, optional",
      answered("A-1", "partially_compliant", {}, OPTIONAL),
      "It is optional, so it does not block the sign-off.",
    ],
    [
      "not met, optional",
      answered("A-1", "non_compliant", {}, OPTIONAL),
      "It is optional, so it does not block the sign-off.",
    ],
    [
      "not met",
      answered("A-1", "non_compliant"),
      "It blocks the sign-off until you meet it, or an approver waives it.",
    ],
    [
      "not met, confirmed",
      confirmed(answered("A-1", "non_compliant")),
      "It blocks the sign-off until you meet it, or an approver waives it.",
    ],
    [
      "no proof",
      answered("A-1", "evidence_unavailable"),
      "It blocks the sign-off until the proof is in, or an approver waives it.",
    ],
    [
      "ask the client",
      answered("A-1", "clarification_required"),
      "It blocks the sign-off until they reply and the answer is changed, or an approver waives it.",
    ],
    [
      "not checked",
      unchecked("A-1"),
      "It is mandatory, so it blocks the sign-off as long as it has no answer.",
    ],
    [
      "not checked, optional",
      unchecked("A-1", OPTIONAL),
      "It is optional, so it does not block the sign-off.",
    ],
    [
      "met, and no proof counts",
      withoutProof(answered("A-1")),
      "It blocks the sign-off until there is proof that counts, or an approver waives it.",
    ],
    [
      "its words changed",
      reworded(answered("A-1")),
      "It blocks the sign-off until somebody has looked.",
    ],
    // What is left once somebody has looked is said, and not that they have to.
    [
      "its words changed, and it was not met",
      reworded(answered("A-1", "non_compliant")),
      "It blocks the sign-off until you meet it, or an approver waives it.",
    ],
  ])("%s", (_name, pair, words) => {
    expect(plain(says(pair))).toBe(words);
  });

  it("puts whether it blocks in the row's heavier type", () => {
    expect(bold(says(answered("A-1", "non_compliant")))).toEqual(["It blocks the sign-off"]);
    expect(bold(says(unchecked("A-1")))).toEqual(["it blocks the sign-off"]);
    expect(bold(says(answered("A-1", "partially_compliant")))).toEqual([
      "It does not block the sign-off.",
    ]);
    expect(bold(says(unchecked("A-1", OPTIONAL)))).toEqual(["it does not block the sign-off."]);
  });

  it("says nothing where nobody can answer any more", () => {
    expect(says(answered("A-1", "non_compliant"), "kept")).toBeNull();
    expect(says(unchecked("A-1"), "kept")).toBeNull();
  });
});

describe("the sentence for an answer opened again", () => {
  const again = (
    status: Status,
    tenderos: Status,
    { keeps = COUNTS, takes = COUNTS, by }: { keeps?: Proofs; takes?: Proofs; by?: typeof VIKRAM },
  ) => {
    const met = status === "fully_compliant" || status === "partially_compliant";
    const noProof = met && !keeps.some(proofCounts);
    const pair = openedAgain("A-1", status, { tenderos, noProof, by });
    return plain(says(pair, "change", (row) => traceFor(row, keeps, takes)));
  };
  type Proofs = typeof COUNTS;

  it("names both when either answer leaves nothing blocking", () => {
    expect(again("fully_compliant", "partially_compliant", {})).toBe(
      "It blocks the sign-off until you keep your answer or take the new one.",
    );
    expect(again("fully_compliant", "partially_compliant", { by: VIKRAM })).toBe(
      "It blocks the sign-off until you keep Vikram Menon's answer or take the new one.",
    );
  });

  it("says when TenderOS's would still block", () => {
    expect(again("fully_compliant", "non_compliant", { takes: [] })).toBe(
      "It blocks the sign-off until you keep your answer. TenderOS's answer, not met, would still block it.",
    );
    expect(again("fully_compliant", "partially_compliant", { takes: RAN_OUT })).toBe(
      "It blocks the sign-off until you keep your answer. TenderOS's answer has no proof that counts, so it would still block it.",
    );
  });

  it("says when the person's own would still block, by the real reason", () => {
    expect(again("non_compliant", "fully_compliant", { keeps: [] })).toBe(
      "It blocks the sign-off until you take the new one. Your answer, not met, would still block it.",
    );
    expect(again("non_compliant", "fully_compliant", { keeps: [], by: VIKRAM })).toBe(
      "It blocks the sign-off until you take the new one. Vikram Menon's answer, not met, would still block it.",
    );
    // Both say met, and only one of them has the proof.
    expect(again("fully_compliant", "fully_compliant", { keeps: [] })).toBe(
      "It blocks the sign-off until you take the new one. Your answer has no proof that counts, so it would still block it.",
    );
  });

  it("says when it blocks whichever they choose", () => {
    expect(again("non_compliant", "evidence_unavailable", { keeps: [], takes: [] })).toBe(
      "It blocks the sign-off whichever you choose, until you meet it or an approver waives it.",
    );
    expect(again("fully_compliant", "fully_compliant", { keeps: RAN_OUT, takes: RAN_OUT })).toBe(
      "It blocks the sign-off whichever you choose, until there is proof that counts or an approver waives it.",
    );
  });

  it("says only that somebody has to look until its proof is read, and to one who may not choose", () => {
    const pair = openedAgain("A-1", "fully_compliant");
    const looked = "It blocks the sign-off until somebody has looked.";
    expect(plain(says(pair))).toBe(looked);
    expect(plain(says(pair, "look", (row) => traceFor(row)))).toBe(looked);
  });

  // "Keep your answer or take the new one" is no advice to somebody who may not.
  it("says only that somebody has to look to one to whom either of the two is closed", () => {
    const pair = openedAgain("A-1", "fully_compliant");
    const read = (one: Pair) => plain(says(one, "change", (row) => traceFor(row)));
    for (const side of [{}, LATEST_ONLY, IN_EFFECT_ONLY]) {
      const papers = paper(ACCOUNTS, side);
      expect(read(closed(pair, papers))).toBe("It blocks the sign-off until somebody has looked.");
      expect(read(wroteAfter(pair, papers))).toBe(read(pair));
    }
    // What one answer costs the bid is as true for them as for anybody.
    expect(read(closed(answered("A-1", "non_compliant")))).toBe(
      "It blocks the sign-off until you meet it, or an approver waives it.",
    );
  });

  it("is the same once TenderOS has answered changed words against a person's answer", () => {
    const pair = reworded(changed("A-1", "fully_compliant", { tenderos: "partially_compliant" }), {
      answers: true,
    });
    expect(plain(says(pair, "change", (row) => traceFor(row)))).toBe(
      "It blocks the sign-off until you keep your answer or take the new one.",
    );
  });

  it("does not say 'your answer' of somebody who has no account any more", () => {
    const pair = openedAgain("A-1", "fully_compliant", { by: { id: "u-gone", name: null } });
    expect(plain(says(pair, "change", (row) => traceFor(row)))).toBe(
      "It blocks the sign-off until you keep the answer there is or take the new one.",
    );
  });
});

describe("the sentence in the form, for the answer that is picked", () => {
  const picked = (
    pair: Pair,
    does: AnswerAct,
    own: ReturnType<typeof proof>[] | null = COUNTS,
    { latest = own ?? [], failed = false } = {},
  ) => {
    const row = rowOf(pair);
    const trace = own === null ? null : traceFor(row, own, latest);
    return pickedWords(row, does, { trace, failed });
  };
  const to = (status: Status): AnswerAct => ({ act: "change", status });
  const NOT_MET = answered("A-1", "non_compliant");
  const NOT_MET_OPTIONAL = answered("A-1", "non_compliant", {}, OPTIONAL);

  it.each<[string, Pair, AnswerAct, ReturnType<typeof proof>[], string]>([
    ["met, on proof", NOT_MET, to("fully_compliant"), COUNTS, "It does not block the sign-off."],
    [
      "met, on none",
      NOT_MET,
      to("fully_compliant"),
      [],
      "Met without proof that counts still blocks the sign-off, until the proof is in or an approver waives it.",
    ],
    [
      "met, on none, optional",
      NOT_MET_OPTIONAL,
      to("fully_compliant"),
      [],
      "Met without proof that counts still blocks the sign-off, until the proof is in or an approver waives it.",
    ],
    [
      "partly met, on proof that ran out",
      NOT_MET,
      to("partially_compliant"),
      RAN_OUT,
      "Partly met without proof that counts still blocks the sign-off, until the proof is in or an approver waives it.",
    ],
    [
      "partly met, mandatory",
      NOT_MET,
      to("partially_compliant"),
      COUNTS,
      "It does not block the sign-off. It is mandatory, so the approver decides whether partly is enough.",
    ],
    [
      "partly met, optional",
      NOT_MET_OPTIONAL,
      to("partially_compliant"),
      COUNTS,
      "It is optional, so it does not block the sign-off.",
    ],
    [
      "not met",
      answered("A-1"),
      to("non_compliant"),
      COUNTS,
      "It blocks the sign-off until you meet it, or an approver waives it.",
    ],
    [
      "no proof",
      NOT_MET,
      to("evidence_unavailable"),
      COUNTS,
      "It blocks the sign-off until the proof is in, or an approver waives it.",
    ],
    [
      "ask the client",
      NOT_MET,
      to("clarification_required"),
      COUNTS,
      "It blocks the sign-off until they reply and the answer is changed, or an approver waives it.",
    ],
    [
      "ask the client, optional",
      NOT_MET_OPTIONAL,
      to("clarification_required"),
      COUNTS,
      "It is optional, so it does not block the sign-off.",
    ],
  ])("%s", (_name, pair, does, own, words) => {
    expect(plain(picked(pair, does, own))).toBe(words);
  });

  it("says that nobody knows until the proof is read, and only where the proof decides", () => {
    expect(plain(picked(NOT_MET, to("fully_compliant"), null))).toBe(
      "TenderOS is still reading its proof.",
    );
    expect(plain(picked(NOT_MET, to("fully_compliant"), null, { failed: true }))).toBe(
      "Its proof could not be read, so it is not known whether it would block the sign-off.",
    );
    expect(plain(picked(NOT_MET, to("evidence_unavailable"), null))).toBe(
      "It blocks the sign-off until the proof is in, or an approver waives it.",
    );
  });

  // No proof, met by a person, and TenderOS says met with proof since.
  it("goes by the proof the answer would rest on, and not by the one on the sheet's top", () => {
    const both = openedAgain("A-1", "fully_compliant", {
      tenderos: "fully_compliant",
      noProof: true,
    });
    const latest = COUNTS;
    expect(plain(picked(both, { act: "keep" }, [], { latest }))).toMatch(/^Met without proof/);
    expect(plain(picked(both, { act: "take" }, [], { latest }))).toBe(
      "It does not block the sign-off.",
    );
    expect(plain(picked(both, to("fully_compliant"), [], { latest }))).toBe(
      "It does not block the sign-off.",
    );
    const row = rowOf(both);
    expect(isTakingFreer(row, traceFor(row, [], latest))).toBe(true);
    expect(isTakingFreer(row, traceFor(row, [], []))).toBe(false);
    expect(isTakingFreer(row, null)).toBe(false);
    const fine = rowOf(openedAgain("A-1", "fully_compliant", { tenderos: "fully_compliant" }));
    expect(isTakingFreer(fine, traceFor(fine))).toBe(false);
  });
});

it("knows every block the api names", () => {
  const all: ComplianceBlock[] = [
    "unresolved_mandatory_requirement",
    "mandatory_requirement_not_met",
    "compliance_decision_predates_edit",
    "reopened_compliance_decision",
    "compliant_decision_without_valid_evidence",
  ];
  for (const block of all) {
    const row = rowOf(answered("A-1", "non_compliant", { blocks: [block] }));
    expect(plain(consequenceWords(row, "change", null, READER))).toMatch(/^It blocks the sign-off/);
  }
});
