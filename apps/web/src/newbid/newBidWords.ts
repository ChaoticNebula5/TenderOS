import { ApiError } from "../api/client";
import { formatErrorDetail, readEnvelopeCode } from "../api/formatErrorDetail";
import { formatDaysLeft, formatDueInFull } from "../format/date";
import { formatInr } from "../format/inr";
import { rupeesInWords } from "../format/inrWords";
import { MAX_BID_NAME_LENGTH } from "./bidName";
import type { NameProblem } from "./bidName";
import type { BidValue } from "./bidValue";
import type { Due } from "./draftBid";
import type { HeldFile } from "./heldFiles";

// Every sentence New bid shows or says (DESIGN.md, Words), apart from the
// reasons a value is refused (bidValue.ts) and a file is (uploadWords.ts).
// newBidWords.test.ts holds each one.

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

// ------------------------------------------------------------ what stops the form

const TAB_OR_BREAK = "Take out the tab or line break.";
export const NAME_REFUSED: Readonly<Record<NameProblem, string>> = {
  missing: "Give the bid a name.",
  "too-long": `A bid's name can be up to ${MAX_BID_NAME_LENGTH} characters.`,
  control: TAB_OR_BREAK,
};
// The client may be left out, so it is never missing.
export const CLIENT_REFUSED: Readonly<Record<NameProblem, string | null>> = {
  missing: null,
  "too-long": `A client's name can be up to ${MAX_BID_NAME_LENGTH} characters.`,
  control: TAB_OR_BREAK,
};
export const TIME_NEEDS_A_DATE = "Add the date for this time.";
export const TIME_NEEDS_A_DATE_OR_NONE = "Add the date for this time, or clear the time.";
export const DATE_UNFINISHED =
  "This date is not complete. Give the day, the month and all four digits of the year, or clear it.";
export const TIME_UNFINISHED =
  "This time is not complete. Give the hour and the minutes, or clear it.";

// ------------------------------------------------------------ the read-backs

// What was understood, under the field: a figure to catch a slip by, and the
// same thing said in full beside it.
export interface ReadBack {
  figure: string;
  full: string;
  // Only on a date already passed: its figure is the one drawn in alarm.
  passed?: true;
}

// The days left and the date in full. Null with no date, and while a date is
// still being typed. A date already passed is marked, so the page can draw
// it in alarm: it is the likeliest slip in a date (last year's, or the wrong
// month). It still does not stop the form, because a bid can be recorded
// after its deadline, and the words say so.
export function dueReadBack(due: Due, now: Date = new Date()): ReadBack | null {
  if (due.kind !== "read") return null;
  const left = formatDaysLeft(due.at, due.timeSet, now);
  const full = formatDueInFull(due.at, due.timeSet);
  if (left === null) return null;
  if (left === "deadline passed") {
    return {
      figure: "Already passed",
      full: `${full}. The bid can still be created.`,
      passed: true,
    };
  }
  if (left === "due today") return { figure: "Due today", full };
  return { figure: `${left} from now`, full };
}

// The amount in figures and in words. Null with no value, and for one that is
// refused: its reason is the field's own message.
export function valueReadBack(value: BidValue): ReadBack | null {
  if (value.kind !== "read") return null;
  const words = rupeesInWords(value.sent);
  return words === null ? null : { figure: formatInr(value.sent, "figures"), full: words };
}

// What a screen reader is told once the field is left.
export const readBackSaid = (field: string, read: ReadBack) =>
  `${field} read as ${read.figure}, ${read.full}${read.full.endsWith(".") ? "" : "."}`;

// ------------------------------------------------------------ the documents

export const HELD_TITLE = "Tender documents";
export const SENT_ONCE_CREATED = "They are sent once the bid is created.";
export const WILL_NOT_BE_SENT = "Will not be sent";
export const REMOVE = "Remove";

// Said as files are added: each refused file with its reason, then how many
// will go.
export function heldSaid(added: readonly HeldFile[]): string {
  const refused = added.filter((one) => one.refused !== null);
  const going = added.length - refused.length;
  const said = refused.map((one) => `${one.file.name}: ${one.refused}`);
  if (going === 1) {
    const name = added.find((one) => one.refused === null)!.file.name;
    said.push(`${name} will be sent once the bid is created.`);
  } else if (going > 1) {
    said.push(`${going} files will be sent once the bid is created.`);
  }
  return said.join(" ");
}

export const ALREADY_HELD = "Those files are already here.";
export const removedSaid = (name: string) => `${name} removed.`;

// ------------------------------------------------------------ the preview

export const PREVIEW_LABEL = "How it will look on Home";
// Where the name goes in the row, until one is typed.
export const NO_NAME_YET = "Bid name";

// ------------------------------------------------------------ the button

// Counts only the files that will go (heldFiles.ts, filesToSend).
export function createButton(files: number): string {
  return files === 0
    ? "Create bid"
    : `Create bid and send ${plural(files, "document", "documents")}`;
}

export const CREATING = "Creating...";

// ------------------------------------------------------------ creating failed

// What happened, what became of the person's work, and what to do next. Every
// try carries a key (attemptKeys.ts), so trying the same details again is
// safe in every case here: it is answered with the first bid if there is one.
export function createFailed(error: unknown, files: number): string {
  const kept =
    files === 0
      ? "What you typed is still here."
      : "What you typed and the files you added are still here.";
  const again = "Try again: the same details will not make a second bid.";

  if (!(error instanceof ApiError)) {
    return `TenderOS did not answer, so it is not known whether the bid was created. ${kept} ${again}`;
  }
  const code = readEnvelopeCode(error.body);
  if (error.status === 409 && code === "IDEMPOTENCY_IN_PROGRESS") {
    const wait =
      error.retryAfterSeconds === null
        ? "a few seconds"
        : plural(error.retryAfterSeconds, "second", "seconds");
    return `TenderOS is still working on your first try. ${kept} Wait ${wait}, then try again: it will not make a second bid.`;
  }
  if (error.status === 403) {
    return `TenderOS refused this: your role here can no longer create a bid, so none was created. ${kept} Ask an admin of your organisation.`;
  }
  if (error.status === 429) {
    const wait =
      error.retryAfterSeconds === null
        ? "a minute"
        : plural(error.retryAfterSeconds, "second", "seconds");
    return `TenderOS is busy, so the bid was not created. ${kept} Try again in ${wait}.`;
  }
  if (error.status === 422) {
    const said = formatErrorDetail(error).replace(/\.$/, "");
    return `TenderOS did not take these details, so the bid was not created. It said: ${said}. ${kept}`;
  }
  if (error.status >= 500) {
    return `TenderOS had a problem creating the bid (${error.status}). ${kept} ${again}`;
  }
  return `TenderOS could not create the bid (${error.status}). ${kept} ${again}`;
}

// ------------------------------------------------------------ a role that cannot

// For a person whose role may not create a bid: who can, in place of a form
// that would fail. `who` is roleFacts' sentence, "Only a bid manager or an
// admin can start a bid.", or null while the role table is not to hand.
export function cannotCreate(organisation: string | null, who: string | null): string {
  const where = organisation === null ? "this organisation" : organisation;
  const ask =
    who === null
      ? "Ask an admin of the organisation to start it."
      : `${who} Ask one of them to start it.`;
  return `Your role in ${where} cannot start a bid. ${ask} Once it is created, it is on Home for you too.`;
}

// As Home says it to a person in no organisation.
export const NO_ORGANISATION =
  "You are not in an organisation, so there is nowhere to start a bid. Ask an admin of one to add you, with the email you signed up with.";
