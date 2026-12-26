import type { BidHistoryEntry, HistoryActionKey, TenderStatus } from "../api/client";
import { daysLeft, formatClock, formatDayOf, formatWhen } from "../format/date";
import type { DateView } from "../format/date";
import { countWord } from "../home/homeWords";

// Who marked a bid submitted, won, lost or withdrawn, and when, from the bid's
// history. The bid's own read has the status and not who set it.
//
// An entry of the history is several rows of one person's, up to ten minutes
// apart, and it has the first row's time and the last one's. So the time of a
// marking is known only when its entry holds that one row; with several, only
// the day, and with several across midnight in India, not even that. What is
// not known is left out, never guessed.

export type ClosedStatus = Exclude<TenderStatus, "created">;

const MARKED: Readonly<Record<ClosedStatus, HistoryActionKey>> = {
  submitted: "bid_marked_submitted",
  won: "bid_marked_won",
  lost: "bid_marked_lost",
  withdrawn: "bid_marked_withdrawn",
};

export interface Marking {
  // This person, somebody with a name, or somebody whose name is gone.
  by: "you" | { name: string } | null;
  // An instant on the India day it was done; null when the day is not known.
  day: string | null;
  // The instant itself; null when only the day is known.
  at: string | null;
}

// The newest marking of this status. Null when it is not among these entries.
// Two entries that hold it and overlap in time do not say which of their rows
// is the later one, so then it is not known either.
export function markingOf(
  entries: readonly BidHistoryEntry[],
  status: ClosedStatus,
  myId: string | null,
): Marking | null {
  const key = MARKED[status];
  const [newest, before] = entries.filter((entry) => (entry.counts[key] ?? 0) > 0);
  if (newest === undefined) return null;
  if (before !== undefined && Date.parse(before.at) >= Date.parse(newest.first_at)) return null;

  const { user_id, display_name } = newest.actor;
  const by =
    user_id !== null && user_id === myId
      ? "you"
      : display_name === null
        ? null
        : { name: display_name };
  if (newest.count === 1) return { by, day: newest.at, at: newest.at };
  const oneDay = formatDayOf(newest.at) === formatDayOf(newest.first_at);
  return { by, day: oneDay ? newest.at : null, at: null };
}

// Whether the bid was opened again after its newest marking of this status, or
// may have been: an entry that holds both does not say which came first.
export function reopenedSince(entries: readonly BidHistoryEntry[], status: ClosedStatus): boolean {
  const marked = entries.findIndex((entry) => (entry.counts[MARKED[status]] ?? 0) > 0);
  return entries.slice(0, marked + 1).some((entry) => (entry.counts.bid_reopened ?? 0) > 0);
}

// " on 6 Jan at 11:05", " at 11:05 today", " on 6 Jan", " today", or nothing.
export function markedWhen({ day, at }: Marking, view: DateView = {}): string {
  if (day === null) return "";
  const date = formatWhen(day, "at", view);
  const today = date.endsWith(" today");
  if (at === null) return today ? " today" : ` ${date}`;
  return today ? ` ${date}` : ` ${date} at ${formatClock(at, view)}`;
}

// ", two days before the deadline", in India's days. Nothing with no deadline
// or no day. On the day itself it is after the deadline only when both times
// are known.
export function beforeDeadline(
  { day, at }: Marking,
  due: string | null | undefined,
  timeSet: boolean | undefined,
  whose: "the" | "its" = "the",
): string {
  if (day === null) return "";
  const days = daysLeft(due, new Date(day));
  if (days === null) return "";
  const late =
    days < 0 ||
    (days === 0 && at !== null && timeSet === true && Date.parse(at) >= Date.parse(due!));
  if (late) return `, after ${whose} deadline`;
  if (days === 0) return ", on the day it was due";
  return `, ${countWord(days)} ${days === 1 ? "day" : "days"} before ${whose} deadline`;
}
