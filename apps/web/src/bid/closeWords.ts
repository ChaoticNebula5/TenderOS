import type { TenderStatus } from "../api/client";
import { REVIEW_PLACE } from "../home/homeWords";
import type { CloseTrouble, RunNow } from "./closeBid";
import { OPEN_AGAIN } from "./closedWords";
import { tryAgainIn } from "./editWords";
import type { Act, EndAct } from "./wordParts";

// What is said about ending a bid: the part of Edit details that does it, the
// question before a run is cancelled, and why it did not work. closeBid.ts
// does the ending; closedWords.ts says the closed bid afterwards.

export const FINISHED_TITLE = "Finished with this bid?";
export const FINISHED_WORDS =
  "Either way it leaves your open bids. Everything on it stays, and you can open it again.";
export const SENT_IT_IN = "We already sent it in";
export const WITHDRAW = "Withdraw the bid";
export const NOT_SAVED = "What you changed above is not saved.";

// Somebody else marked the bid between the page's read and the press.
export const CHANGED_MEANWHILE = "This bid was changed while you were here.";

// What each of the Bid page's own buttons sets, and what the button says while
// it does.
export const END_ACT: Readonly<Record<EndAct, { to: TenderStatus; busy: string }>> = {
  mark_submitted: { to: "submitted", busy: "Marking it submitted" },
  mark_won: { to: "won", busy: "Marking it won" },
  mark_lost: { to: "lost", busy: "Marking it lost" },
  reopen: { to: "created", busy: "Opening it again" },
};

export const isEndAct = (what: Act): what is EndAct => what in END_ACT;

export const INSTEAD_TITLE = "What should it say instead?";
export const LEAVE_AS_IS = "Leave it";

export interface Instead {
  words: string;
  act: EndAct;
}

// "Marked by mistake? Change it": what a won or a lost bid can say instead.
export const insteadOf = (status: "won" | "lost"): readonly Instead[] => [
  { words: "Submitted, no answer yet", act: "mark_submitted" },
  status === "won" ? { words: "Lost", act: "mark_lost" } : { words: "Won", act: "mark_won" },
  { words: OPEN_AGAIN, act: "reopen" },
];

export type Ending = "submitted" | "withdrawn";

export interface EndQuestion {
  question: string;
  consequence: string;
  confirm: string;
  busy: string;
  keep: string;
}

// Over the question when it is asked again: what it said before is not so any
// more.
export const ASKED_AGAIN = "Its run moved on while this was open, so this is a new question.";

// The question, in the words for what the run is doing. `unsaved`: the form
// above has changes that this would lose.
export function endQuestion(to: Ending, run: RunNow, unsaved: boolean): EndQuestion {
  const withdraw = to === "withdrawn";
  const going = run.kind !== "none";
  const kept = "Everything done so far stays on the bid.";
  const consequence =
    run.kind === "working"
      ? `TenderOS is still working on it, so this cancels the run too. ${kept}`
      : run.kind === "waiting"
        ? `Its run is waiting at ${REVIEW_PLACE[run.gateType]}, so this cancels the run and closes that review. ${kept}`
        : "Everything on it stays, and you can open it again.";
  const yes = withdraw ? "Withdraw it" : "Mark it submitted";
  return {
    question: withdraw ? "Withdraw this bid?" : "Mark this bid submitted?",
    consequence: unsaved ? `${consequence} ${NOT_SAVED}` : consequence,
    confirm: going ? `${yes} and cancel the run` : yes,
    busy: withdraw ? "Withdrawing it" : "Marking it submitted",
    keep: going ? "Keep going" : "Keep it open",
  };
}

// "so the bid is not withdrawn"
const NOT_DONE: Readonly<Record<TenderStatus, string>> = {
  submitted: "is not marked submitted",
  won: "is not marked won",
  lost: "is not marked lost",
  withdrawn: "is not withdrawn",
  created: "is not open again",
};

export function closeFailed(trouble: CloseTrouble, cancelled: boolean, to: TenderStatus): string {
  const not = NOT_DONE[to];
  const half = `The run is cancelled, but the bid ${not} yet.`;
  switch (trouble.at) {
    case "gone":
      return "This bid is not here any more.";
    case "read":
      return trouble.status === 429
        ? `TenderOS is busy, so nothing is changed. ${tryAgainIn(trouble.retryAfter)}`
        : "TenderOS could not check the bid first. Nothing is changed. Try again.";
    case "cancel":
      if (trouble.status === 403) {
        return "Your role here can no longer cancel a run, so nothing is changed.";
      }
      if (trouble.status === 429) {
        return `TenderOS is busy, so nothing is changed. ${tryAgainIn(trouble.retryAfter)}`;
      }
      return `TenderOS could not cancel the run just now, so the bid ${not}. Try again.`;
    case "cancel_unknown":
      return `It is not known whether the run was cancelled. The bid ${not} yet. Trying again is safe.`;
    case "status_unknown":
      return `${cancelled ? "The run is cancelled. " : ""}TenderOS did not answer, so it is not known whether the bid was changed. Trying again is safe.`;
    case "status":
      if (trouble.status === 403) {
        return cancelled
          ? `${half} Your role here can no longer change it.`
          : "Your role here can no longer change a bid, so nothing is changed.";
      }
      if (trouble.status === 429) {
        return cancelled
          ? `${half} TenderOS is busy. ${tryAgainIn(trouble.retryAfter)}`
          : `TenderOS is busy, so nothing is changed. ${tryAgainIn(trouble.retryAfter)}`;
      }
      return cancelled
        ? `${half} Try again.`
        : `TenderOS could not do this just now, so the bid ${not}. Try again.`;
  }
}
