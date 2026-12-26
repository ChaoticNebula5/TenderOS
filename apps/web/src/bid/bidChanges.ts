import type { BidListItemResponse, RunStep, TenderUpdateRequest } from "../api/client";
import { readForm } from "../bidform/bidForm";
import type { BidForm, FormRead } from "../bidform/bidForm";
import { formatInr } from "../format/inr";
import { nameTogether } from "../gates/people";
import { isActiveRunStatus } from "../status/runStatuses";

// What Edit details is about to change (routes/BidEdit.tsx): which details
// differ from what is stored, what is sent, what somebody else changed
// meanwhile, and what the change does to the final check and to the pack.
// Plain functions, each with its test (bidChanges.test.ts). The sentences are
// in editWords.ts.
//
// A detail is compared by how it READS, never by its text: "96 crore" typed
// over "96,00,00,000" changes nothing. A field nobody touched reads as it did,
// so it is never a change, whatever is stored in it.

// The date and its time are one detail: the deadline.
export type DetailKey = "name" | "client" | "number" | "due" | "value";

// Each detail in the text the api takes, or null when it is empty: the due as
// "2027-01-15" or "2027-01-15T15:00:00+05:30", the value as "960000000.00".
export type Details = Readonly<Record<DetailKey, string | null>>;

const KEYS: readonly DetailKey[] = ["name", "client", "number", "due", "value"];

// A stored bid as the form's own texts. The api writes the due in India's
// time, so the time is read from that text and never through the computer's
// zone. A due given without a time leaves the time empty.
export function formOf(bid: BidListItemResponse): BidForm {
  const due = bid.submission_due_at ?? null;
  const value = bid.estimated_value ?? null;
  return {
    name: bid.name,
    client: bid.client_name ?? "",
    tenderNumber: bid.tender_number ?? "",
    date: due === null ? "" : (bid.submission_due_date ?? due.slice(0, 10)),
    time: due !== null && bid.due_time_set === true ? due.slice(11, 16) : "",
    value: value === null ? "" : formatInr(value, "figures").replace("₹", ""),
  };
}

function detailsOf(read: FormRead): Details {
  return {
    name: read.name,
    client: read.client,
    number: read.tenderNumber,
    due: read.due.kind === "read" ? read.due.sent : null,
    value: read.value.kind === "read" ? read.value.sent : null,
  };
}

// What is stored, as its own form reads it: so it is compared with the typed
// form like for like.
export const storedDetails = (bid: BidListItemResponse): Details =>
  detailsOf(readForm(formOf(bid)));

export interface Change {
  key: DetailKey;
  was: string | null;
  now: string | null;
}

export interface Typed {
  read: FormRead;
  // The date or the time has only some of its parts.
  halfTyped: boolean;
}

// A field that is refused is not a change yet: its error is beside it.
function refused({ read, halfTyped }: Typed): ReadonlySet<DetailKey> {
  const out = new Set<DetailKey>();
  if (read.nameProblem !== null) out.add("name");
  if (read.clientProblem !== null) out.add("client");
  if (halfTyped || (read.due.kind !== "none" && read.due.kind !== "read")) out.add("due");
  if (read.value.kind === "refused") out.add("value");
  return out;
}

export function changesOf(stored: Details, typed: Typed): Change[] {
  const now = detailsOf(typed.read);
  const not = refused(typed);
  return KEYS.filter((key) => !not.has(key) && now[key] !== stored[key]).map((key) => ({
    key,
    was: stored[key],
    now: now[key],
  }));
}

// Only what changed is sent: the api leaves the rest alone, so a colleague's
// change to another field is never written over.
export function bodyOf(changes: readonly Change[]): TenderUpdateRequest {
  const body: TenderUpdateRequest = {};
  for (const { key, now } of changes) {
    switch (key) {
      case "name":
        // Never null: an empty name is refused before it is a change.
        if (now !== null) body.name = now;
        break;
      case "client":
        body.client_name = now;
        break;
      case "number":
        body.tender_number = now;
        break;
      case "due":
        body.submission_due_at = now;
        break;
      case "value":
        body.estimated_value = now;
        break;
    }
  }
  return body;
}

// ------------------------------------------------------------ somebody else, meanwhile

// A detail this person is changing, that somebody else changed after the form
// opened.
export interface Conflict {
  key: DetailKey;
  theirs: string | null;
  mine: string | null;
}

export interface Settled {
  // The form on the bid as it is now: this person's own changes, and the
  // stored text in every field they did not change.
  form: BidForm;
  // What is left to save. A change somebody else has already made is not in it.
  changes: Change[];
  conflicts: Conflict[];
}

// The form opened on `opened`; the bid is now `latest`.
export function settle(
  opened: BidListItemResponse,
  form: BidForm,
  typed: Typed,
  latest: BidListItemResponse,
): Settled {
  const before = storedDetails(opened);
  const after = storedDetails(latest);
  const mine = changesOf(before, typed);
  const conflicts = mine
    .filter(({ key, now }) => after[key] !== before[key] && after[key] !== now)
    .map(({ key, now }) => ({ key, theirs: after[key], mine: now }));
  const changes = mine
    .filter(({ key, now }) => after[key] !== now)
    .map(({ key, now }) => ({ key, was: after[key], now }));
  return { form: withTyped(formOf(latest), form, changes), changes, conflicts };
}

function withTyped(stored: BidForm, typed: BidForm, changes: readonly Change[]): BidForm {
  const form = { ...stored };
  for (const { key } of changes) copyDetail(form, typed, key);
  return form;
}

function copyDetail(to: BidForm, from: BidForm, key: DetailKey): void {
  switch (key) {
    case "due":
      to.date = from.date;
      to.time = from.time;
      return;
    case "number":
      to.tenderNumber = from.tenderNumber;
      return;
    default:
      to[key] = from[key];
  }
}

// One detail put back to what is stored: "Keep 12 Jan 2027".
export function putBack(form: BidForm, bid: BidListItemResponse, key: DetailKey): BidForm {
  const next = { ...form };
  copyDetail(next, formOf(bid), key);
  return next;
}

// ------------------------------------------------------------ what a change does

export type Warning =
  // The final check is done, and no longer counts: it has to run again.
  | {
      kind: "check_again";
      because: "due" | "due_cleared" | "name";
      // "Meera Iyer and Dev Kapoor", who have the sign-off open; null when it
      // is not open yet, or when more than two could decide it.
      signOffWith: string | null;
    }
  // The final check is starting or running, and may not count the change.
  | { kind: "check_running" }
  // The bid is signed off: a pack made from now on says something else.
  | { kind: "pack_differs"; what: "name" | "number" | "both" };

const CHECK_DONE: ReadonlySet<RunStep> = new Set([
  "awaiting_final_approval",
  "awaiting_finding_resolution",
  "generating_readiness",
]);
const CHECK_RUNNING: ReadonlySet<RunStep> = new Set(["projecting_graph", "red_teaming"]);

// The India day of a due in the api's text: its first ten characters.
const dayOf = (due: string | null) => due?.slice(0, 10) ?? null;

// The api counts a bid's version up when its name or its due DAY changes, and
// a finished final check counts for one version only. A new time on the same
// day, the client, the number and the value change no version. After the
// sign-off nothing is left to block, and the name and the number are in the
// proposal that was signed.
export function warningFor(
  bid: BidListItemResponse,
  changes: readonly Change[],
  myId: string | null,
): Warning | null {
  if (bid.status !== "created") return null;
  const change = (key: DetailKey) => changes.find((one) => one.key === key) ?? null;
  const name = change("name");
  if (bid.outcome?.kind === "signed_off") {
    const number = change("number");
    if (name === null && number === null) return null;
    return {
      kind: "pack_differs",
      what: name === null ? "number" : number === null ? "name" : "both",
    };
  }

  const due = change("due");
  const newDay = due !== null && dayOf(due.was) !== dayOf(due.now);
  if (name === null && !newDay) return null;
  const step = bid.run !== null && isActiveRunStatus(bid.run.status) ? bid.run.step : null;
  if (step === null) return null;
  if (CHECK_RUNNING.has(step)) return { kind: "check_running" };
  if (!CHECK_DONE.has(step)) return null;
  const gate = bid.open_gate;
  const known =
    gate?.gate_type === "final_readiness" &&
    (gate.deciders.length === 1 || gate.deciders.length === 2);
  return {
    kind: "check_again",
    because: !newDay ? "name" : due.now === null ? "due_cleared" : "due",
    signOffWith: known ? nameTogether(gate.deciders, myId) : null,
  };
}
