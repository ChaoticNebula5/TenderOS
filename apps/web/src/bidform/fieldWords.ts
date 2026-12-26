import { formatDaysLeft, formatDueInFull } from "../format/date";
import { formatInr } from "../format/inr";
import { rupeesInWords } from "../format/inrWords";
import { MAX_BID_NAME_LENGTH, clientProblem, nameProblem } from "../newbid/bidName";
import type { NameProblem } from "../newbid/bidName";
import type { BidValue } from "../newbid/bidValue";
import type { Due } from "./bidForm";

// What a bid's fields say on New bid and on Edit details: why one is refused,
// and what was understood of it (DESIGN.md, Words). The reasons a value is
// refused are beside its reading (newbid/bidValue.ts). Each page's own
// sentences are its own: newbid/newBidWords.ts and bid/editWords.ts.

// ------------------------------------------------------------ what stops the form

const TAB_OR_BREAK = "Take out the tab or line break.";

// Code points, as the api counts them: an emoji is one.
const tooLong = (whose: string, name: string) =>
  `${whose} name can be up to ${MAX_BID_NAME_LENGTH} characters. This is ${[...name].length}.`;

function refused(problem: NameProblem | null, whose: string, name: string): string | null {
  switch (problem) {
    case null:
      return null;
    case "missing":
      return "Give the bid a name.";
    case "too-long":
      return tooLong(whose, name);
    case "control":
      return TAB_OR_BREAK;
  }
}

// Why a name, given trimmed, would be refused; null when it stands.
export const nameRefused = (name: string) => refused(nameProblem(name), "A bid's", name);
// The client may be left out, so it is never missing.
export const clientRefused = (client: string | null) =>
  client === null ? null : refused(clientProblem(client), "A client's", client);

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

// What a passed date does not stop, on each page.
export const STILL_CREATED = "The bid can still be created.";
export const STILL_SAVED = "It can still be saved.";

// The days left and the date in full. Null with no date, and while a date is
// still being typed. A date already passed is marked, so the page can draw
// it in alarm: it is the likeliest slip in a date (last year's, or the wrong
// month). It still does not stop the form, because a bid can be recorded
// after its deadline, and the words say so (`still`; null says nothing of it).
export function dueReadBack(
  due: Due,
  now: Date = new Date(),
  still: string | null = STILL_CREATED,
): ReadBack | null {
  if (due.kind !== "read") return null;
  const left = formatDaysLeft(due.at, due.timeSet, now);
  const full = formatDueInFull(due.at, due.timeSet);
  if (left === null) return null;
  if (left === "deadline passed") {
    return {
      figure: "Already passed",
      full: still === null ? full : `${full}. ${still}`,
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
