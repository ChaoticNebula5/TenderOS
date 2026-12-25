import type { BidListItemResponse, TenderCreateRequest } from "../api/client";
import { clientProblem, nameProblem } from "./bidName";
import type { NameProblem } from "./bidName";
import { readBidValue } from "./bidValue";
import type { BidValue } from "./bidValue";

// What New bid's fields hold, read once into everything made from them: the
// body sent to the api, and the bid as Home's list would serve it, which the
// preview draws with Home's own row. Both come from one reading, so the
// preview cannot show a date or a value the body does not carry.

// The fields as typed. The date and the time are the browser's own texts for
// its date and time inputs: "2026-12-31" and "15:00", or empty.
export interface BidForm {
  name: string;
  client: string;
  tenderNumber: string;
  date: string;
  time: string;
  value: string;
}

export const EMPTY_FORM: BidForm = {
  name: "",
  client: "",
  tenderNumber: "",
  date: "",
  time: "",
  value: "",
};

export type Due =
  // No date and no time: the bid has no deadline yet, which is allowed.
  | { kind: "none" }
  // A time with no date to put it on.
  | { kind: "time-alone" }
  // Not a whole date yet: a year still being typed gives "0002-12-31".
  | { kind: "unfinished" }
  | {
      kind: "read";
      // What the api takes: the date alone, or the date and its IST time.
      sent: string;
      // The moment the api will store, for the read-back and the preview. A
      // date alone is due at the last second of its day in India.
      at: string;
      timeSet: boolean;
    };

const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
// The hour and the minutes; a browser may add seconds, which are not kept.
const TIME = /^([01][0-9]|2[0-3]):[0-5][0-9](:|$)/;

// A year under 1000 is one still being typed: the browser's date field gives
// "0002-12-31" after the first digit of 2026.
const FIRST_WHOLE_YEAR = 1000;

function isADay(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

// IST is +05:30 all year (format/date.ts), so the offset is written, never
// worked out from the browser's own zone.
export function readDue(date: string, time: string): Due {
  if (date === "") return time === "" ? { kind: "none" } : { kind: "time-alone" };
  const match = DATE.exec(date);
  if (!match) return { kind: "unfinished" };
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < FIRST_WHOLE_YEAR || !isADay(year, month, day)) return { kind: "unfinished" };
  if (time === "") {
    return { kind: "read", sent: date, at: `${date}T23:59:59+05:30`, timeSet: false };
  }
  if (!TIME.test(time)) return { kind: "unfinished" };
  const at = `${date}T${time.slice(0, 5)}:00+05:30`;
  return { kind: "read", sent: at, at, timeSet: true };
}

export interface FormRead {
  // Trimmed, and never cut: one that is too long stops the form as it stands.
  name: string;
  nameProblem: NameProblem | null;
  client: string | null;
  clientProblem: NameProblem | null;
  tenderNumber: string | null;
  due: Due;
  value: BidValue;
  // What is sent, or null while a name, the date or the value stops it.
  body: TenderCreateRequest | null;
}

const orNull = (typed: string) => typed.trim() || null;

export function readForm(form: BidForm): FormRead {
  const name = form.name.trim();
  const client = orNull(form.client);
  const tenderNumber = orNull(form.tenderNumber);
  const due = readDue(form.date, form.time);
  const value = readBidValue(form.value);

  const dueStands = due.kind === "none" || due.kind === "read";
  const valueStands = value.kind === "none" || value.kind === "read";
  const wrong = {
    nameProblem: nameProblem(name),
    clientProblem: client === null ? null : clientProblem(client),
  };
  const namesStand = wrong.nameProblem === null && wrong.clientProblem === null;
  const body: TenderCreateRequest | null =
    namesStand && dueStands && valueStands
      ? {
          name,
          client_name: client,
          tender_number: tenderNumber,
          estimated_value: value.kind === "read" ? value.sent : null,
          submission_due_at: due.kind === "read" ? due.sent : null,
        }
      : null;

  return { name, client, ...wrong, tenderNumber, due, value, body };
}

// The bid as Home's list would serve it the moment it is created: open, no
// run, and as many documents as are held to be sent, none of them read yet.
// A date or a value that does not stand is left out, as it would not be sent.
export function draftBid(
  read: FormRead,
  documents: number,
  organizationId: string,
  now: Date = new Date(),
): BidListItemResponse {
  const at = now.toISOString();
  return {
    id: "",
    organization_id: organizationId,
    name: read.name,
    client_name: read.client,
    tender_number: read.tenderNumber,
    estimated_value: read.value.kind === "read" ? read.value.sent : null,
    submission_due_at: read.due.kind === "read" ? read.due.at : null,
    submission_due_date: read.due.kind === "read" ? read.due.at.slice(0, 10) : null,
    due_time_set: read.due.kind === "read" && read.due.timeSet,
    status: "created",
    state_version: 1,
    created_by: null,
    created_at: at,
    updated_at: at,
    phase: { number: 1, label: "The tender" },
    documents: { total: documents, parsed: 0, failed: 0 },
    run: null,
    open_gate: null,
    outcome: null,
  };
}
