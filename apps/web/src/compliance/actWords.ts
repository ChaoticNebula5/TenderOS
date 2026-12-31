import {
  COMPLIANCE_NOTHING_TO_CHANGE,
  COMPLIANCE_REASON_REQUIRED,
  answerNotOffered,
  apiErrorCode,
} from "../api/client";
import type { ApiError, ComplianceResponse } from "../api/client";
import { BUSY } from "../requirementList/checkWords";
import type { Refusal } from "../requirementList/checkWords";
import { hasNoValidProof } from "./answers";
import { isMine, saidWords, whoOf } from "./answerWords";
import type { Reader } from "./answerWords";
import type { AnswerChange } from "./changeAnswer";
import { SAY_WHY, SAY_WHY_OR_LEAVE } from "./formRules";
import { NEW_WORDS_NOT_CHECKED } from "./rowWords";

// What comes of an act on one answer, in words: that it is done, that another
// answer is there now, and why it did not go through. rowWords.ts says how an
// answer stands, this file what happens to it. Why a check was not begun is
// requirementList/checkWords.ts's, and what came of confirming many confirmMany.ts's.

type Act = AnswerChange["act"];

// ------------------------------------------------------------ it did not go through

export const NOT_SAVED = {
  none: "TenderOS did not answer, and the change is not on the bid. Try again.",
  unknown: "It is not known whether it was saved.",
} as const;

export interface AnswerRefusal extends Refusal {
  // It is about the box "Why?", and is said there.
  isAboutWhy?: true;
}

export const NOT_ALLOWED = "Your role cannot answer these any more.";

// Something else is there now than on the screen, and nobody can say what.
export const LOOK_ONCE_MORE =
  "This was checked again or changed while you were looking. Read it again before you decide.";

export function answerRefused(err: ApiError, act: Act): AnswerRefusal {
  switch (answerNotOffered(err)) {
    case "already_tenderos_answer":
      return { words: "This is TenderOS's answer already.", behind: "one" };
    case "for_older_words":
      return { words: `${NEW_WORDS_NOT_CHECKED} Check it again first.`, behind: "one" };
  }
  switch (apiErrorCode(err)) {
    // The form asks before it sends. This is the second wall.
    case COMPLIANCE_REASON_REQUIRED:
      return { words: SAY_WHY, behind: null, isAboutWhy: true };
    case COMPLIANCE_NOTHING_TO_CHANGE:
      return { words: SAY_WHY_OR_LEAVE, behind: null, isAboutWhy: true };
  }
  if (err.status === 403) return { words: NOT_ALLOWED, behind: "roles" };
  // Its row says this until the list is read, and goes with it or has another answer.
  if (err.status === 404) return { words: LOOK_ONCE_MORE, behind: "list" };
  if (err.status === 429) return { words: `${BUSY} Nothing was saved.`, behind: null };
  return {
    words:
      act === "change"
        ? "TenderOS could not save it. What you wrote is still here. Try again."
        : "TenderOS could not save it. Try again.",
    behind: null,
  };
}

// ------------------------------------------------------------ the row is not there any more

// By its code, because its row has gone with the list. True for one that was set
// aside, joined with another or read out of the tender anew.
export const goneWords = (code: string) => `${code} is not on this bid's list any more.`;
export const asideWords = (code: string) => `Somebody set ${code} aside, so it needs no answer.`;

// ------------------------------------------------------------ another answer is there now

// The first of these that is true. `isWriting`: a form of theirs is open over it.
export function movedWords(
  before: ComplianceResponse,
  now: ComplianceResponse,
  reader: Reader,
  isWriting: boolean,
): string {
  const when = isWriting ? "while you were writing." : "just now.";
  const { requirement_changed_at: changedAt, last_decision: last } = now;
  if (changedAt !== null && changedAt !== before.requirement_changed_at) {
    return `The words of this requirement changed ${when}`;
  }
  if (last !== null && last.at !== before.last_decision?.at) {
    const did = didWhat(before, now);
    // Their own hand, a moment ago.
    if (isMine(last, reader)) return `You ${did} in another window.`;
    return `${whoOf(last, reader)} ${did} ${when}`;
  }
  if (now.last_evaluated_at !== before.last_evaluated_at) {
    return now.automated_status === before.automated_status
      ? "TenderOS checked this again and says the same. Read it once more before you decide."
      : "TenderOS checked this again and says something else now.";
  }
  return LOOK_ONCE_MORE;
}

function didWhat(before: ComplianceResponse, now: ComplianceResponse): string {
  switch (now.last_decision!.what) {
    case "confirmed":
    case "confirmed_with_others":
      return "confirmed this";
    case "took_tenderos_answer":
      return `took TenderOS's answer, ${saidWords(now.status)},`;
    case "changed":
      return now.status === before.status
        ? "gave another reason for this"
        : `changed this to ${saidWords(now.status)}`;
  }
}

// ------------------------------------------------------------ it is done

// Said once, as focus goes on to the next. `left`: "Three still need you."
export function didWords(act: Act, entry: ComplianceResponse, left: string): string {
  // What nobody can refuse beforehand: the proof ran out between the look and the
  // press.
  const noProof = hasNoValidProof({ entry }) ? " No proof that counts stands behind it." : "";
  switch (act) {
    case "keep":
      return `Confirmed.${noProof} ${left}`;
    case "take":
      return `TenderOS's answer, ${saidWords(entry.status)}, stands.${noProof} ${left}`;
    case "change":
      return `Saved.${noProof} ${left}`;
  }
}
