import type { ComplianceBlock, ComplianceResponse, ComplianceTraceResponse } from "../api/client";
import type { Rich } from "../bid/wordParts";
import { standingOf } from "./answers";
import type { AnswerMode, AnswerRow } from "./answers";
import { isCompliant, isForNowWords, isMine, saidWords, whoOf } from "./answerWords";
import type { Reader } from "./answerWords";
import { isClosed } from "./closedAnswers";

// What an answer means for the sign-off: the sentence over a row's buttons.
//
// Of an answer as it stands the api says it (`blocks`). What it cannot say is
// what an answer that nobody has given yet would block, and that is the one rule
// this page holds itself: `blocksAfter`. consequenceCases.json has its cases.
// The unit test reads them here, and a test of the api does each act and
// compares what comes back, so the two sides cannot drift.

// ------------------------------------------------------------ the rule

interface Proof {
  verified: boolean;
  validity_status: string;
}

export const proofCounts = (proof: Proof) => proof.verified && proof.validity_status === "valid";

// What the rule needs to know of the answer before the act.
export interface AnswerNow {
  mandatory: boolean;
  // The answer in effect, and what it rests on.
  status: string;
  evidence: readonly Proof[];
  // TenderOS's latest answer, and what that cites.
  automatedStatus: string;
  automatedEvidence: readonly Proof[];
  // A person's, not confirmed any more, and TenderOS has answered the words
  // there are now.
  openedAgain: boolean;
}

export type AnswerAct =
  // Confirmed as it is.
  | { act: "keep" }
  // TenderOS's in place of a person's.
  | { act: "take" }
  // Another answer, or the same one with another reason.
  | { act: "change"; status: string };

function restsOn(now: AnswerNow, act: AnswerAct): readonly Proof[] {
  if (act.act === "take") return now.automatedEvidence;
  const isNew = act.act === "change" && (act.status !== now.status || now.openedAgain);
  return isNew && now.automatedEvidence.length > 0 ? now.automatedEvidence : now.evidence;
}

const statusAfter = (now: Pick<AnswerNow, "status" | "automatedStatus">, act: AnswerAct) =>
  act.act === "keep" ? now.status : act.act === "take" ? now.automatedStatus : act.status;

// One that is not met in any way blocks whatever proof is behind it.
function blocksNotMet(status: string, mandatory: boolean): ComplianceBlock[] {
  if (!mandatory) return [];
  return [
    status === "non_compliant"
      ? "mandatory_requirement_not_met"
      : "unresolved_mandatory_requirement",
  ];
}

export function blocksAfter(now: AnswerNow, act: AnswerAct): ComplianceBlock[] {
  const status = statusAfter(now, act);
  if (!isCompliant(status)) return blocksNotMet(status, now.mandatory);
  return restsOn(now, act).some(proofCounts) ? [] : ["compliant_decision_without_valid_evidence"];
}

// The answer of this row, once its proof is read.
export const answerNow = (
  { one, entry }: Pick<AnswerRow, "one" | "entry">,
  trace: ComplianceTraceResponse,
): AnswerNow => ({
  mandatory: one.mandatory,
  status: entry!.status,
  evidence: trace.evidence,
  automatedStatus: entry!.automated_status,
  automatedEvidence: trace.automated_evidence,
  openedAgain: entry!.decided_by === "reviewer" && !entry!.human_approved && isForNowWords(entry!),
});

// A person's answer with TenderOS's beside it: what blocks once theirs is kept,
// by the api's own word, and once TenderOS's is taken.
function afterEither({ blocks }: { blocks: readonly ComplianceBlock[] }, now: AnswerNow) {
  return {
    keeping: blocks.filter((block) => !isOnlyALook(block)),
    taking: blocksAfter(now, { act: "take" }),
  };
}

// Only TenderOS's answer would leave nothing blocking. The bold button goes by
// this, and what the form sends when both say the same. `trace` is null until the
// proof is read: then nobody knows, and theirs comes first.
export function isTakingFreer(
  row: Pick<AnswerRow, "one" | "entry">,
  trace: ComplianceTraceResponse | null,
): boolean {
  if (row.entry === null || trace === null) return false;
  const { keeping, taking } = afterEither(row.entry, answerNow(row, trace));
  return keeping.length > 0 && taking.length === 0;
}

// ------------------------------------------------------------ in words

const BLOCKS = "It blocks the sign-off";
const until = (words: string): Rich => [{ b: BLOCKS }, ` until ${words}`];

const OPTIONAL: Rich = ["It is optional, so ", { b: "it does not block the sign-off." }];
const PARTLY: Rich = [
  { b: "It does not block the sign-off." },
  " It is mandatory, so the approver decides whether partly is enough.",
];
const LOOKED = until("somebody has looked.");
const NO_PROOF_COUNTS = until("there is proof that counts, or an approver waives it.");

// What is left once somebody has looked, whose own block this is not.
const isOnlyALook = (block: ComplianceBlock) =>
  block === "compliance_decision_predates_edit" || block === "reopened_compliance_decision";

function wordsFor(block: ComplianceBlock, status: string): Rich {
  switch (block) {
    case "mandatory_requirement_not_met":
      return until("you meet it, or an approver waives it.");
    case "unresolved_mandatory_requirement":
      return status === "clarification_required"
        ? until("they reply and the answer is changed, or an approver waives it.")
        : until("the proof is in, or an approver waives it.");
    case "compliant_decision_without_valid_evidence":
      return NO_PROOF_COUNTS;
    case "compliance_decision_predates_edit":
    case "reopened_compliance_decision":
      return LOOKED;
  }
}

// The sentence for the answer as it is, or null when there is nothing to say of
// it. `trace`: null until its proof is read.
export function consequenceWords(
  row: AnswerRow,
  mode: AnswerMode,
  trace: ComplianceTraceResponse | null,
  reader: Reader,
): Rich | null {
  const { one, entry } = row;
  if (mode === "kept") return null;
  if (entry === null) {
    return one.mandatory
      ? ["It is mandatory, so ", { b: "it blocks the sign-off" }, " as long as it has no answer."]
      : OPTIONAL;
  }
  const standing = standingOf(row);
  if (standing === "opened_again" || standing === "words_against_theirs") {
    // What each of the two would leave is for somebody who can choose between them.
    return mode === "look" || trace === null || isClosed(entry)
      ? LOOKED
      : whicheverWords(entry, answerNow(row, trace), whoseAnswer(row, reader));
  }
  const left = entry.blocks.filter((block) => !isOnlyALook(block));
  const [block] = left.length > 0 ? left : entry.blocks;
  if (block !== undefined) return wordsFor(block, entry.status);
  if (entry.status === "fully_compliant") return null;
  if (!one.mandatory) return OPTIONAL;
  return entry.status === "partially_compliant" ? PARTLY : null;
}

// The sentence for an answer that nobody has given yet: what a save in the form
// would mean, said before it. `trace` is null until its proof is read, and when it
// could not be (`failed`).
export function pickedWords(
  { one, entry }: Pick<AnswerRow, "one" | "entry">,
  act: AnswerAct,
  { trace, failed }: { trace: ComplianceTraceResponse | null; failed: boolean },
): Rich {
  const status = statusAfter(
    { status: entry!.status, automatedStatus: entry!.automated_status },
    act,
  );
  if (!isCompliant(status)) {
    const [block] = blocksNotMet(status, one.mandatory);
    return block === undefined ? OPTIONAL : wordsFor(block, status);
  }
  if (trace === null) {
    return [
      failed
        ? "Its proof could not be read, so it is not known whether it would block the sign-off."
        : "TenderOS is still reading its proof.",
    ];
  }
  if (blocksAfter(answerNow({ one, entry }, trace), act).length > 0) {
    return [
      { b: `${capital(saidWords(status))} without proof that counts still blocks the sign-off,` },
      " until the proof is in or an approver waives it.",
    ];
  }
  if (status === "fully_compliant") return [{ b: "It does not block the sign-off." }];
  return one.mandatory ? PARTLY : OPTIONAL;
}

// "your answer", "Vikram Menon's answer".
function whoseAnswer({ entry }: AnswerRow, reader: Reader): string {
  const { last_decision: last } = entry!;
  if (isMine(last, reader)) return "your answer";
  const who = whoOf(last, reader);
  return who === "Somebody" ? "the answer there is" : `${who}'s answer`;
}

const capital = (words: string) => `${words[0].toUpperCase()}${words.slice(1)}`;

// A person's answer, and TenderOS's beside it: what each would leave.
function whicheverWords(entry: ComplianceResponse, now: AnswerNow, whose: string): Rich {
  const { keeping, taking } = afterEither(entry, now);
  const isProof = (blocks: readonly ComplianceBlock[]) =>
    blocks.includes("compliant_decision_without_valid_evidence");
  const still = (answer: string, status: string, blocks: readonly ComplianceBlock[]) =>
    isProof(blocks)
      ? ` ${answer} has no proof that counts, so it would still block it.`
      : ` ${answer}, ${saidWords(status)}, would still block it.`;

  if (keeping.length === 0 && taking.length === 0) {
    return until(`you keep ${whose} or take the new one.`);
  }
  if (keeping.length === 0) {
    return [
      ...until(`you keep ${whose}.`),
      still("TenderOS's answer", now.automatedStatus, taking),
    ];
  }
  if (taking.length === 0) {
    return [...until("you take the new one."), still(capital(whose), now.status, keeping)];
  }
  const then = isProof(keeping) && isProof(taking) ? "there is proof that counts" : "you meet it";
  return [{ b: BLOCKS }, ` whichever you choose, until ${then} or an approver waives it.`];
}
