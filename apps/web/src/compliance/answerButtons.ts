import type { ComplianceTraceResponse } from "../api/client";
import { hasNoValidProof, standingOf } from "./answers";
import type { AnswerRow } from "./answers";
import { isForNowWords, isMine, saidWords } from "./answerWords";
import type { Reader } from "./answerWords";
import { mayDo } from "./closedAnswers";
import { isTakingFreer } from "./consequence";

// What can be done with an open row, for somebody who may answer: which buttons,
// in what order, what each is called and which one is the bold one. AnswerOpen.tsx
// draws them, and useAnswerWork.ts does what they say.
//
// Their order never changes while a row is open, only which is bold: its proof can
// arrive under the hand. The bold one is what clears the way to the sign-off, or
// the yes to what TenderOS says.

export type RowAct =
  // Yes to the answer as it is, whoever gave it.
  | "keep"
  // TenderOS's in place of a person's.
  | "take"
  // Opens the form.
  | "change"
  // TenderOS checks it, or checks it again.
  | "check"
  // To the library.
  | "proof";

export interface AnswerButton {
  act: RowAct;
  words: string;
  look: "primary" | "secondary" | "text";
}

export interface ButtonFacts {
  // They may add to the library.
  mayAdd: boolean;
  trace: ComplianceTraceResponse | null;
  // The proof could not be read.
  failed: boolean;
  reader: Reader;
}

// ------------------------------------------------------------ their words

const CONFIRM: Readonly<Record<string, string>> = {
  fully_compliant: "Confirm it is met",
  partially_compliant: "Confirm it is partly met",
  non_compliant: "Confirm it is not met",
  evidence_unavailable: "Confirm there is no proof",
  clarification_required: "Confirm we have to ask",
};

const STILL: Readonly<Record<string, string>> = {
  fully_compliant: "It is still met",
  partially_compliant: "It is still partly met",
  non_compliant: "It is still not met",
  evidence_unavailable: "There is still no proof",
  clarification_required: "We still have to ask",
};

// Of the five, these two do not read as an answer after a verb.
const QUOTED: Readonly<Record<string, string>> = {
  evidence_unavailable: "“no proof”",
  clarification_required: "“ask the client”",
};
const named = (status: string) => QUOTED[status] ?? saidWords(status);

export const CHANGE = "Change the answer";
export const CHECK_AGAIN = "Check it again";
const ADD = "Add the proof";

// ------------------------------------------------------------ which there are

type Plain = Omit<AnswerButton, "look">;

const CHANGE_IT: Plain = { act: "change", words: CHANGE };
const CHECK_IT_AGAIN: Plain = { act: "check", words: CHECK_AGAIN };
const ADD_IT: Plain = { act: "proof", words: ADD };

// The sheet says that there is no proof, and has "Check it again" itself.
const isSheetEmpty = ({ trace }: ButtonFacts) =>
  trace !== null && trace.evidence.length === 0 && trace.automated_evidence.length === 0;

function buttonsAndBold(row: AnswerRow, facts: ButtonFacts): [Plain[], RowAct | null] {
  const { mayAdd, trace, failed, reader } = facts;
  const { entry } = row;
  const standing = standingOf(row);
  if (entry === null || standing === "unchecked") {
    return [[{ act: "check", words: "Check it" }], "check"];
  }
  const { status } = entry;
  const confirm: Plain = { act: "keep", words: CONFIRM[status] ?? "Confirm this answer" };
  const add = mayAdd ? [ADD_IT] : [];

  switch (standing) {
    case "words_unanswered":
      return [
        [CHECK_IT_AGAIN, { act: "keep", words: STILL[status] ?? "It is still so" }, CHANGE_IT],
        "check",
      ];
    case "words_answered":
      return hasNoValidProof(row)
        ? [[confirm, CHANGE_IT, CHECK_IT_AGAIN], "check"]
        : [[confirm, CHANGE_IT], "keep"];
    case "opened_again":
    case "words_against_theirs": {
      const isSame = entry.automated_status === status;
      const keep: Plain = {
        act: "keep",
        words: isMine(entry.last_decision, reader)
          ? `Keep my answer, ${saidWords(status)}`
          : `Keep ${named(status)}`,
      };
      // An edit of capitals alone leaves TenderOS's answer behind the words there
      // are now, and nobody can take it then.
      if (!isForNowWords(entry)) return [[keep, CHECK_IT_AGAIN, CHANGE_IT], "keep"];
      const take: Plain = {
        act: "take",
        words: isSame
          ? "Use TenderOS's answer and its proof"
          : `Take ${named(entry.automated_status)}`,
      };
      return [[keep, take, CHANGE_IT], isTakingFreer(row, trace) ? "take" : "keep"];
    }
    case "no_valid_proof":
      // A check clears TenderOS's own answer, or lowers it. A person's stays as it
      // is until there is proof.
      return entry.decided_by === "reviewer" && mayAdd
        ? [[ADD_IT, CHECK_IT_AGAIN, CHANGE_IT], "proof"]
        : [[CHECK_IT_AGAIN, ...add, CHANGE_IT], "check"];
    case "met":
      return [entry.human_approved ? [CHANGE_IT] : [confirm, CHANGE_IT], null];
    case "no_proof": {
      // While its proof is read nobody knows whether the sheet will have it.
      const check = failed || (trace !== null && !isSheetEmpty(facts)) ? [CHECK_IT_AGAIN] : [];
      if (entry.human_approved) return [[CHANGE_IT, ...add, ...check], null];
      return [[...add, confirm, CHANGE_IT, ...check], mayAdd ? "proof" : "keep"];
    }
    case "partly":
      if (entry.human_approved) return [[CHANGE_IT, CHECK_IT_AGAIN], null];
      return [[confirm, CHANGE_IT, CHECK_IT_AGAIN], hasNoValidProof(row) ? "check" : "keep"];
    case "not_met":
      if (entry.human_approved) return [[CHANGE_IT, CHECK_IT_AGAIN], null];
      return [[confirm, CHANGE_IT, CHECK_IT_AGAIN], "keep"];
    case "ask":
      if (entry.human_approved) return [[CHANGE_IT, CHECK_IT_AGAIN], null];
      return [[confirm, CHANGE_IT], "keep"];
  }
}

// The first that is not the bold one has a border, and the rest are words. What the
// api would refuse, because the answer is closed to this person, is not offered: the
// row says who can do it (closedAnswerWords.ts), and no other button turns bold for it.
export function answerButtons(row: AnswerRow, facts: ButtonFacts): AnswerButton[] {
  const [all, bold] = buttonsAndBold(row, facts);
  const { entry } = row;
  const buttons = entry === null ? all : all.filter(({ act }) => mayDo(act, entry));
  const second = buttons.find(({ act }) => act !== bold)?.act;
  return buttons.map((one) => ({
    ...one,
    look: one.act === bold ? "primary" : one.act === second ? "secondary" : "text",
  }));
}

// "Check it again" on the empty sheet, where the row under it has none.
export const checksOnSheet = (row: AnswerRow, facts: ButtonFacts): boolean =>
  row.entry !== null &&
  isSheetEmpty(facts) &&
  !answerButtons(row, facts).some(({ act }) => act === "check");
