import type { BidListItemResponse } from "../api/client";
import { formatDaysLeft, formatDueInFull } from "../format/date";
import { capital, countWord, waitOnOthers } from "../home/homeWords";

// What the Bid page's words are made of, whichever file says them: the large
// line with its band, a sentence with bold runs, a button. bidWords.ts says
// the open bid, packWords.ts the signed-off one and closedWords.ts the closed
// one; these are the pieces all three use, so they are written the same way.

// A sentence with bold runs in it.
export type Rich = readonly (string | { b: string })[];

export const plain = (rich: Rich): string =>
  rich.map((part) => (typeof part === "string" ? part : part.b)).join("");

// The large line. `marked` is the run in the band; null when the move is not
// this person's.
export interface LargeLine {
  before: string;
  marked: string | null;
  after: string;
}

export const said = (line: LargeLine): string => `${line.before}${line.marked ?? ""}${line.after}`;

// How a bid ends, and the way back. Each is one press, because each can be
// undone from the same place.
export type EndAct = "mark_submitted" | "mark_won" | "mark_lost" | "reopen";

export type Act =
  | "choose"
  | "add"
  | "start"
  | "replace"
  | "remove"
  | "approve_spend"
  | "stop_bid"
  // The pack, on a signed-off bid.
  | "make_pack"
  | "download_pack"
  | EndAct
  // "Marked by mistake? Change it": opens the choices.
  | "change_status";

export type BidButton =
  | { kind: "link"; words: string; primary: boolean; to: string }
  // `text`: set as words alone, for what is rarely wanted ("Marked by
  // mistake? Reopen it").
  | { kind: "act"; words: string; primary: boolean; text?: true; act: Act };

export const link = (words: string, to: string, primary = false): BidButton => ({
  kind: "link",
  words,
  primary,
  to,
});

export const act = (words: string, what: Act, primary = false): BidButton => ({
  kind: "act",
  words,
  primary,
  act: what,
});

export const textAct = (words: string, what: Act): BidButton => ({
  kind: "act",
  words,
  primary: false,
  text: true,
  act: what,
});

// "Asha, four answers need you." With no name the line starts with a capital.
export function mine(name: string | null, before: string, marked: string, after = "."): LargeLine {
  if (name !== null) return { before: `${name}, ${before}`, marked, after };
  return before === ""
    ? { before: "", marked: capital(marked), after }
    : { before: capital(before), marked, after };
}

export const theirs = (words: string): LargeLine => ({ before: words, marked: null, after: "" });

// "Priya, two answers wait for somebody else." Of a compliance review that is theirs
// with no answer left that they can give: nothing is in the band.
export function waitLine(name: string | null, count: number): LargeLine {
  const words = `${countWord(count)} ${count === 1 ? "answer" : "answers"} ${waitOnOthers(count)}.`;
  return theirs(name === null ? capital(words) : `${name}, ${words}`);
}

// "Nothing for you to do now, Asha."
export const nothing = (name: string | null) =>
  name === null ? "Nothing for you to do now." : `Nothing for you to do now, ${name}.`;

// "Meera Iyer, Dev Kapoor and Asha Rao"
export const listed = (words: readonly string[]): string =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)!}`;

// "5 Jan 2027, 16:20 IST": a record's own time, with its year whoever looks.
export function recordTime(value: string | null | undefined): string | null {
  if (value == null) return null;
  const full = formatDueInFull(value, true);
  return full === "-" ? null : full.slice(full.indexOf(", ") + 2);
}

// "8 Jan 2027, 15:00 IST": the deadline a signed-off bid is sent in before.
// Always the year and always "IST". Null with no deadline, and once it has
// passed: a sentence then leaves it out.
export function dueBefore(bid: BidListItemResponse, now: Date): string | null {
  const due = bid.submission_due_at ?? null;
  const left = formatDaysLeft(due, bid.due_time_set, now);
  if (due === null || left === null || left === "deadline passed") return null;
  // formatDueInFull starts with the weekday: "Friday, 8 Jan 2027, 15:00 IST".
  const full = formatDueInFull(due, bid.due_time_set);
  const day = full.slice(full.indexOf(", ") + 2);
  return bid.due_time_set === true ? day : `the end of ${day.replace(", time not set", "")}`;
}
