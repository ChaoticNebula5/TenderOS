import type { ComplianceResponse } from "../api/client";
import type { Rich } from "../bid/wordParts";
import type { PillTone } from "../components/ui/Pill";
import { formatWhen } from "../format/date";
import { whereWords } from "../requirementList/places";
import { reasonShown, standingOf } from "./answers";
import type { AnswerMode, AnswerRow, Standing } from "./answers";
import {
  answerReason,
  decidedBy,
  isForNowWords,
  saidWords,
  tenderosReason,
  theySaid,
  whoOf,
} from "./answerWords";
import type { Reader } from "./answerWords";

// One row of the Compliance page in words: how it stands, the sentence that is
// its news, where it is from, and what the open row adds. AnswerRow.tsx and
// AnswerOpen.tsx draw what is said here and work nothing out.

// ------------------------------------------------------------ how it stands

export interface AnswerState {
  words: string;
  // Null: said in plain words, with no pill.
  tone: PillTone | null;
}

const PARTLY: AnswerState = { words: "Partly met", tone: "slate" };
const MET: AnswerState = { words: "Met", tone: null };
const LOOK_AGAIN: AnswerState = { words: "Look again", tone: "slate" };

const STATES: Readonly<Record<Standing, AnswerState>> = {
  unchecked: { words: "Not checked", tone: "slate" },
  words_unanswered: LOOK_AGAIN,
  words_answered: LOOK_AGAIN,
  words_against_theirs: LOOK_AGAIN,
  opened_again: LOOK_AGAIN,
  no_valid_proof: { words: "No valid proof", tone: "alarm" },
  met: MET,
  partly: PARTLY,
  not_met: { words: "Not met", tone: "alarm" },
  no_proof: { words: "No proof", tone: "alarm" },
  ask: { words: "Ask the client", tone: "slate" },
};

const BY_STATUS: Readonly<Record<string, AnswerState>> = {
  fully_compliant: MET,
  partially_compliant: PARTLY,
  non_compliant: STATES.not_met,
  evidence_unavailable: STATES.no_proof,
  clarification_required: STATES.ask,
};

// On a list that is kept nobody can look any more, so the answer itself is said.
export function answerState(row: AnswerRow, mode: AnswerMode): AnswerState {
  const standing = standingOf(row);
  if (mode === "kept" && STATES[standing] === LOOK_AGAIN) {
    return BY_STATUS[row.entry!.status] ?? STATES.not_met;
  }
  return STATES[standing];
}

// ------------------------------------------------------------ its sentence

export interface RowSentence {
  // The page's own words, before the reason: "You said met on 19 Dec."
  before: string;
  // TenderOS's sentence, or the person's own. Null when there is none.
  reason: string | null;
}

const NOT_YET = "TenderOS has not checked it yet.";
const NO_PROOF_COUNTS = (status: string) =>
  `This is answered ${saidWords(status)}, but no proof that counts stands behind it.`;

export function rowSentence(row: AnswerRow, mode: AnswerMode, reader: Reader): RowSentence {
  const { entry } = row;
  if (entry === null) return { before: NOT_YET, reason: null };
  const standing = standingOf(row);
  if (standing === "no_valid_proof") {
    return { before: NO_PROOF_COUNTS(entry.status), reason: null };
  }
  const reason = reasonShown(row, mode);
  // What a person would have to look at is not said where nobody can.
  if (mode === "kept") return { before: "", reason };
  // With no reason after them the words end where they are.
  const says = (words: string): RowSentence => ({
    before: `${words}${reason === null ? "." : ":"}`,
    reason,
  });
  switch (standing) {
    case "words_unanswered":
      return { before: "Its words changed after it was answered.", reason };
    case "words_answered":
      return says("TenderOS has answered the new words");
    case "words_against_theirs":
    case "opened_again": {
      const now = saidWords(entry.automated_status);
      const theirs = theySaid(entry, reader);
      if (entry.automated_status === entry.status) {
        return says(`${theirs}. TenderOS says ${now} now too`);
      }
      return standing === "opened_again"
        ? says(`${theirs}. TenderOS now says ${now}`)
        : says(`${theirs}, before its words changed. TenderOS says ${now} for the new words`);
    }
    default:
      return { before: "", reason };
  }
}

// ------------------------------------------------------------ the line under it

export const kindWord = (mandatory: boolean) => (mandatory ? "Mandatory" : "Optional");

// "p. 14 · ELIG-005 · Mandatory · confirmed by you". Who decided it is said while
// their yes stands: on an answer that was opened again the sentence says who.
export function rowMeta({ one, entry }: AnswerRow, reader: Reader): string {
  const done =
    entry !== null && entry.human_approved && entry.last_decision !== null
      ? decidedBy(entry.last_decision, reader)
      : null;
  return [whereWords(one), one.display_code, kindWord(one.mandatory), done]
    .filter(Boolean)
    .join(" · ");
}

// ------------------------------------------------------------ what the open row adds

// Who changed the words, when the requirement's last change is that one: the
// answer has the time and the requirement the person, written in one go.
const SAME_CHANGE_MS = 5_000;

export function wordsChangedBy({ one, entry }: AnswerRow, reader: Reader): string | null {
  const at = entry?.requirement_changed_at ?? null;
  const last = one.last_review ?? null;
  if (at === null || last === null) return null;
  if (last.what !== "changed" && last.what !== "joined" && last.what !== "split") return null;
  if (Math.abs(Date.parse(last.at) - Date.parse(at)) > SAME_CHANGE_MS) return null;
  if (reader.myId !== null && last.user_id === reader.myId) return "You";
  return last.display_name;
}

// "Vikram Menon changed its words on 21 Dec."
function whenChanged(row: AnswerRow, reader: Reader): string {
  const when = formatWhen(row.entry!.requirement_changed_at, "day", reader.view);
  const who = wordsChangedBy(row, reader);
  return who === null ? `Its words changed ${when}.` : `${who} changed its words ${when}.`;
}

export const NEW_WORDS_NOT_CHECKED = "TenderOS has not checked the new words yet.";

// What TenderOS says beside a person's own answer.
function tenderosSays(entry: ComplianceResponse): string {
  if (!isForNowWords(entry)) return NEW_WORDS_NOT_CHECKED;
  const reason = tenderosReason(entry);
  const says =
    entry.automated_status === entry.status
      ? "TenderOS says the same"
      : `TenderOS says ${saidWords(entry.automated_status)}`;
  return reason === null ? `${says}.` : `${says}: ${reason}`;
}

// Under the row's own sentence, each a paragraph.
export function openWords(row: AnswerRow, mode: AnswerMode, reader: Reader): Rich[] {
  const { entry } = row;
  if (entry === null) return mode === "kept" ? [] : [["Nobody can answer it until it is checked."]];
  const standing = standingOf(row);
  const isTheirs = entry.decided_by === "reviewer";
  const asksAgain = mode !== "kept" && STATES[standing] === LOOK_AGAIN;
  const says: string[] = [];
  if (asksAgain && standing !== "opened_again") says.push(whenChanged(row, reader));
  if (asksAgain && standing !== "words_unanswered") {
    // The row's own sentence has TenderOS's reason, so theirs is here.
    if (isTheirs) says.push(...theirReason(entry, reader));
  } else if (isTheirs) {
    // Its sentence says that no proof counts, and not whose answer it is or why.
    if (standing === "no_valid_proof") says.push(whatTheySaid(entry, reader));
    says.push(tenderosSays(entry));
  } else if (standing === "words_unanswered") {
    says.push(NEW_WORDS_NOT_CHECKED);
  }
  return says.map((words) => [words]);
}

// "You said met on 19 Dec: The client accepts the old certificate."
function whatTheySaid(entry: ComplianceResponse, reader: Reader): string {
  const reason = answerReason(entry);
  return `${theySaid(entry, reader)}${reason === null ? "." : `: ${reason}`}`;
}

// "Your reason: ...", "Vikram Menon's reason: ...".
function theirReason(entry: ComplianceResponse, reader: Reader): string[] {
  const reason = answerReason(entry);
  if (reason === null) return [];
  const who = whoOf(entry.last_decision, reader);
  const whose = who === "You" ? "Your" : who === "Somebody" ? "Their" : `${who}'s`;
  return [`${whose} reason: ${reason}`];
}

// ------------------------------------------------------------ the question

// What to ask the client, where that is the answer in effect. The api serves
// TenderOS's question also after a person answered otherwise, and then it is
// not something to do.
export const questionOf = ({ entry }: AnswerRow): string | null =>
  entry?.status === "clarification_required" ? entry.question?.trim() || null : null;
