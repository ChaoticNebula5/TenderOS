// The one set of date formatters (DESIGN.md Copy rules, "Dates"). Never a raw
// ISO string on screen.
//
// Every time is shown in IST, whoever is looking, because a bid's deadline is
// an IST time and two people reading one screen must read the same hour:
// "18 Dec, 15:00", with the year when it is not the current year in IST. A
// viewer whose browser is in another zone also sees " IST" after the time.
//
// null, undefined, and anything that does not parse to a real date return
// "-", the screens' placeholder for a missing value.
//
// `now` and `viewerZone` default to the clock and the browser. They are
// parameters so a test does not depend on the day or the machine it runs on.

const PLACEHOLDER = "-";

// The server's own list (readiness sentences, the submission pack). Not Intl's
// names: en-IN gives "Sept" in Chromium, and another browser's locale data can
// differ again.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// Both IANA names for India. Browsers still report the older one.
const IST_NAMES = new Set(["Asia/Kolkata", "Asia/Calcutta"]);

// India has kept no daylight saving since 1945, so IST is always +05:30.
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface DateView {
  now?: Date;
  viewerZone?: string;
}

function parsed(value: string | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function browserZone(): string {
  return new Intl.DateTimeFormat().resolvedOptions().timeZone;
}

// The same moment moved by India's offset, so that its UTC fields (getUTCDate,
// getUTCHours and so on) read as the calendar and the clock in India. Only for
// reading those fields; it is not the instant any more.
function inIst(date: Date): Date {
  return new Date(date.getTime() + IST_OFFSET_MS);
}

// "18 Dec", or "18 Dec 2027" when that is not this year in IST.
function istDayText(date: Date, now: Date): string {
  const ist = inIst(date);
  const day = `${ist.getUTCDate()} ${MONTHS[ist.getUTCMonth()]}`;
  const year = ist.getUTCFullYear();
  return year === inIst(now).getUTCFullYear() ? day : `${day} ${year}`;
}

// "15:00", on a 24-hour clock with midnight as "00:00".
function istTimeText(date: Date): string {
  const ist = inIst(date);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${two(ist.getUTCHours())}:${two(ist.getUTCMinutes())}`;
}

/** An instant: "18 Dec, 15:00", or "18 Dec, 15:00 IST" for a viewer elsewhere. */
export function formatDate(
  value: string | Date | null | undefined,
  { now = new Date(), viewerZone = browserZone() }: DateView = {},
): string {
  const date = parsed(value);
  if (date === null) return PLACEHOLDER;
  const zone = IST_NAMES.has(viewerZone) ? "" : " IST";
  return `${istDayText(date, now)}, ${istTimeText(date)}${zone}`;
}

/** The IST day of an instant, with no time: "30 Nov", "9 Dec 2025". */
export function formatDayOf(
  value: string | Date | null | undefined,
  { now = new Date() }: DateView = {},
): string {
  const date = parsed(value);
  return date === null ? PLACEHOLDER : istDayText(date, now);
}

/** An instant's IST time alone: "14:33", or "14:33 IST" for a viewer elsewhere. */
export function formatClock(
  value: string | Date | null | undefined,
  { viewerZone = browserZone() }: DateView = {},
): string {
  const date = parsed(value);
  if (date === null) return PLACEHOLDER;
  return `${istTimeText(date)}${IST_NAMES.has(viewerZone) ? "" : " IST"}`;
}

/**
 * An instant as a sentence says it: the time when it is today in IST, the day
 * when it is not. After "since": "10:12 today", "19 Dec". As "at": "at 10:12
 * today", "on 19 Dec". The day has its year when that is not this year.
 *
 * Two more for the Documents page. "row", after a person's name in a file's
 * row: "today at 10:40", "19 Dec". "day", the day alone: "today", "on 19 Dec".
 */
export function formatWhen(
  value: string | Date | null | undefined,
  as: "since" | "at" | "row" | "day",
  view: DateView = {},
): string {
  const date = parsed(value);
  if (date === null) return PLACEHOLDER;
  const now = view.now ?? new Date();
  if (istDayNumber(date) === istDayNumber(now)) {
    if (as === "day") return "today";
    if (as === "row") return `today at ${formatClock(date, view)}`;
    const time = `${formatClock(date, view)} today`;
    return as === "at" ? `at ${time}` : time;
  }
  const day = istDayText(date, now);
  return as === "at" || as === "day" ? `on ${day}` : day;
}

/** Today's date in IST as a letter carries it, always with its year: "22 Dec 2026". */
export function formatLetterDate(now: Date = new Date()): string {
  const ist = inIst(now);
  return `${ist.getUTCDate()} ${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}`;
}

/**
 * A bid's due date, from submission_due_at and due_time_set. A due date given
 * without a time is stored as the last second of its IST day, an hour nobody
 * chose, so it reads "18 Dec, time not set" and never "23:59".
 */
export function formatDue(
  dueAt: string | null | undefined,
  timeSet: boolean | undefined,
  view: DateView = {},
): string {
  if (timeSet === true) return formatDate(dueAt, view);
  const date = parsed(dueAt);
  if (date === null) return PLACEHOLDER;
  return `${istDayText(date, view.now ?? new Date())}, time not set`;
}

// Fixed, like MONTHS, and for the same reason: not Intl's names.
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * A due date in full, as New bid reads it back under the date typed:
 * "Thursday, 31 Dec 2026, 15:00 IST", or "Thursday, 31 Dec 2026, time not
 * set". The weekday is there because a date typed a day out is caught by its
 * weekday sooner than by its number. Always the year and always "IST",
 * whoever is looking: this line is checked against the tender notice, not
 * read down a list.
 */
export function formatDueInFull(
  dueAt: string | null | undefined,
  timeSet: boolean | undefined,
): string {
  const date = parsed(dueAt);
  if (date === null) return PLACEHOLDER;
  const ist = inIst(date);
  const day = `${WEEKDAYS[ist.getUTCDay()]}, ${ist.getUTCDate()} ${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}`;
  return timeSet === true ? `${day}, ${istTimeText(date)} IST` : `${day}, time not set`;
}

/** The IST weekday of an instant: "Thursday". Beside a day in a history. */
export function formatWeekday(value: string | Date | null | undefined): string {
  const date = parsed(value);
  return date === null ? PLACEHOLDER : WEEKDAYS[inIst(date).getUTCDay()];
}

function istDayNumber(date: Date): number {
  return Math.floor(inIst(date).getTime() / DAY_MS);
}

/**
 * How many IST calendar days from today to the due date: 0 on the day itself,
 * negative after it, null when there is no due date. Midnight in India is what
 * changes the number, not 24 hours.
 */
export function daysLeft(dueAt: string | null | undefined, now: Date = new Date()): number | null {
  const date = parsed(dueAt);
  return date === null ? null : istDayNumber(date) - istDayNumber(now);
}

/**
 * The words beside a due date: "18 days", "1 day", "due today", "deadline
 * passed". On the day itself a bid with a time has passed its deadline once
 * that time has come; one without a time is due until the day ends. null when
 * there is no due date, so the caller shows nothing.
 *
 * Never "overdue": TenderOS cannot know whether the bid was submitted outside
 * it, so the words say only what the clock says. A screen that shows closed
 * bids decides whether to show them at all.
 */
export function formatDaysLeft(
  dueAt: string | null | undefined,
  timeSet: boolean | undefined,
  now: Date = new Date(),
): string | null {
  const due = parsed(dueAt);
  const days = daysLeft(dueAt, now);
  if (due === null || days === null) return null;
  const timeHasCome = timeSet === true && now.getTime() >= due.getTime();
  if (days < 0 || (days === 0 && timeHasCome)) return "deadline passed";
  if (days === 0) return "due today";
  return days === 1 ? "1 day" : `${days} days`;
}

// A calendar date with no time ("2025-03-31" -> "31 Mar 2025"): the
// backend's `date` columns (e.g. knowledge_items.valid_until,
// employees.availability_as_of, a certification row's expiry date).
//
// Not formatDate: that reads "2025-03-31" as midnight UTC and would print a
// clock time, 05:30, that the value never had. This one prints the three
// numbers it was given, so the day shown is the day stored, in every zone, and
// it always shows the year.
//
// Only a strict YYYY-MM-DD that names a real day is accepted ("2025-02-30"
// is rejected, where `new Date` would roll it to 2 March); anything else -
// including a full timestamp - returns "-", like formatDate.
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function calendarDay(value: string | null | undefined) {
  const match = DATE_ONLY.exec(value ?? "");
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  const isReal =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return isReal ? { year, month, day } : null;
}

export function formatDay(value: string | null | undefined): string {
  const date = calendarDay(value);
  return date === null ? PLACEHOLDER : `${date.day} ${MONTHS[date.month - 1]} ${date.year}`;
}

const MONTHS_IN_FULL = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * The same day with its month in full, where a sentence of its own stands on it:
 * "This ran out on 30 September 2026." Null for what is no such day, so that no
 * sentence ends in a "-".
 */
export function formatDayInFull(value: string | null | undefined): string | null {
  const date = calendarDay(value);
  return date === null ? null : `${date.day} ${MONTHS_IN_FULL[date.month - 1]} ${date.year}`;
}
