import { REQUIREMENT_GONE, REQUIREMENT_TEXT_CHANGED } from "../api/client";
import type { ComplianceResponse, OperationResponse } from "../api/client";
import type { Rich } from "../bid/wordParts";
import type { CheckEnd, CheckNow, Refusal } from "../requirementList/checkWords";
import { saidWords, whoOf } from "./answerWords";
import type { Reader } from "./answerWords";
import { isClosed } from "./closedAnswers";

// A check of one requirement against the library, in words: while it is going,
// and what came of it. Why one was not begun is requirementList/checkWords.ts's,
// but for one that was set aside: it has left this page's list, and only the
// Requirements page can bring it back.

export const SET_ASIDE: Refusal = {
  words: "Somebody set this one aside, so it needs no answer.",
  behind: "list",
};

export function checkingWords(now: CheckNow): Rich {
  return now === "queued"
    ? [{ b: "TenderOS is waiting to check it." }]
    : [{ b: "TenderOS is checking it." }, " What it says shows here when it is done."];
}

// The answer as it was when the check was first heard of, and as it is after
// it. `before` is null for one that had none; `now` when it could not be read.
export interface Checked {
  before: ComplianceResponse | null;
  now: ComplianceResponse | null;
}

const AGAIN = "TenderOS checked it again";

export function checkEnded(
  operation: OperationResponse,
  { before, now }: Checked,
  reader: Reader,
): CheckEnd {
  if (operation.status === "failed") return { words: whyItFailed(operation), failed: true };
  const says = (words: string): CheckEnd => ({ words, failed: false });
  if (now === null) return says("TenderOS checked it. What it says now could not be read.");
  const answer = saidWords(now.automated_status);
  if (before === null) return says(`TenderOS has checked it and says ${answer}.`);
  if (now.needs_look === "opened_again") {
    const who = whoOf(now.last_decision, reader);
    const theirs = who === "You" ? "you" : who === "Somebody" ? "somebody" : who;
    const needs = isClosed(now) ? "It waits for somebody else." : "It needs you.";
    return says(
      now.automated_status === now.status
        ? `${AGAIN} and says ${answer} now too. ${needs}`
        : `${AGAIN} and says something else than ${theirs} did. ${needs}`,
    );
  }
  return says(
    before.automated_status === now.automated_status
      ? `${AGAIN} and says the same: ${answer}.`
      : `${AGAIN} and says ${answer} now.`,
  );
}

function whyItFailed({ error_code: code, error_message: message }: OperationResponse): string {
  if (code === REQUIREMENT_GONE) return "This requirement is not on the bid any more.";
  if (code === REQUIREMENT_TEXT_CHANGED) {
    return "Its words changed while TenderOS checked it. Check it again.";
  }
  // Written to be shown (schemas/operations.py).
  return message ?? "The check did not finish. Try again.";
}
