import type { ComplianceResponse, ComplianceTraceResponse } from "../api/client";
import type { AnswerRow } from "./answers";
import { answerReason, isForNowWords } from "./answerWords";
import type { AnswerChange } from "./changeAnswer";
import { isTakingFreer } from "./consequence";
import type { AnswerAct } from "./consequence";

// The form "What is the answer?" as rules: what can be picked, what has been
// typed, and what a save of it does. AnswerForm.tsx draws it, and useAnswerWork.ts
// keeps what was typed and sends it.
//
// One function says what a save does (`savedAs`). The sentence over the buttons is
// for that same act (consequence.ts), so the form cannot say one thing and do
// another.

export const ANSWERS: readonly { status: string; words: string }[] = [
  { status: "fully_compliant", words: "Met" },
  { status: "partially_compliant", words: "Partly met" },
  { status: "non_compliant", words: "Not met" },
  { status: "evidence_unavailable", words: "No proof yet" },
  { status: "clarification_required", words: "We have to ask the client" },
];

export interface Typed {
  status: string;
  reason: string;
}

// As the form opens: the answer in effect is picked, and nothing is written.
export const asItIs = ({ status }: ComplianceResponse): Typed => ({ status, reason: "" });

export const isTouched = (base: ComplianceResponse, { status, reason }: Typed) =>
  status !== base.status || reason.trim() !== "";

// "Not met, as TenderOS says". Not while its answer is for the words the
// requirement had before.
export const tenderosSays = (entry: ComplianceResponse, status: string) =>
  isForNowWords(entry) && entry.automated_status === status;

// ------------------------------------------------------------ what a save does

export interface SavedAs {
  act: AnswerAct;
  // Null while something is missing, and `missing` says what.
  change: AnswerChange | null;
  missing: string | null;
  // TenderOS's answer comes with its own reason, so none is asked.
  asksWhy: boolean;
}

export const SAY_WHY = "Say why.";
export const SAY_WHY_OR_LEAVE = "Say why, or leave it as it was.";

// `trace`: null until the proof is read.
export function savedAs(
  row: Pick<AnswerRow, "one"> & { entry: ComplianceResponse },
  { status, reason }: Typed,
  trace: ComplianceTraceResponse | null,
): SavedAs {
  const { entry } = row;
  const isTheirs = entry.decided_by === "reviewer";
  const why = reason.trim();
  const isNew = status !== entry.status;
  const take: SavedAs = {
    act: { act: "take" },
    change: { act: "take" },
    missing: null,
    asksWhy: !isNew,
  };
  const change = (missing: string): SavedAs => ({
    act: { act: "change", status },
    change: why === "" ? null : { act: "change", reason: why, ...(isNew && { status }) },
    missing: why === "" ? missing : null,
    asksWhy: true,
  });

  if (isNew) return isTheirs && tenderosSays(entry, status) ? take : change(SAY_WHY);
  if (why !== "") return change(SAY_WHY);
  // Both say the same. Theirs is kept, unless only TenderOS's has the proof.
  if (isTheirs && tenderosSays(entry, status) && isTakingFreer(row, trace)) return take;
  if (!entry.human_approved) {
    return { act: { act: "keep" }, change: { act: "keep" }, missing: null, asksWhy: true };
  }
  return change(SAY_WHY_OR_LEAVE);
}

// ------------------------------------------------------------ a colleague's change

const wordsOf = (status: string) =>
  ANSWERS.find((one) => one.status === status)?.words ?? status.replaceAll("_", " ");

// What was typed, for a person who cannot save it any more: "Partly met: The new
// policy keeps logs for 13 months."
export const typedWords = (base: ComplianceResponse, { status, reason }: Typed): string =>
  [status === base.status ? "" : wordsOf(status), reason.trim()].filter(Boolean).join(": ");

// What stands there now that did not when the form was opened, in the form's own
// words.
export function theirChanges(
  before: ComplianceResponse,
  now: ComplianceResponse,
): { label: string; words: string }[] {
  const reason = answerReason(now);
  return [
    ...(before.status === now.status ? [] : [{ label: "The answer", words: wordsOf(now.status) }]),
    ...(reason === null || reason === answerReason(before)
      ? []
      : [{ label: "Why", words: reason }]),
  ];
}
