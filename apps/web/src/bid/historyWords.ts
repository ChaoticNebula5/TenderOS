import type {
  BidHistoryEntry,
  GateType,
  HistoryActionKey,
  HistoryActor,
  HistoryTargetLabel,
} from "../api/client";
import { daysLeft, formatClock, formatDayOf } from "../format/date";
import type { DateView } from "../format/date";
import { REVIEW_PLACE, capital } from "../home/homeWords";
import { RUN_ENDING } from "./runEndings";

// The bid's history in words (GET /tenders/{id}/history), for the newest four
// on the Bid page and for the full history. One table has a row for each of
// the api's action keys: TypeScript refuses to build when a key has none, and
// tests/unit/test_history_schema.py fails when the api has a key that
// client.ts does not. So a new key cannot arrive without words.
//
// An entry is everything one actor did in one part of the bid, with no more
// than ten minutes between two rows. The words may say no more than it holds:
//
// - it counts rows, and names at most three different targets. One
//   requirement edited four times is four rows, so a number is said only when
//   it is known to be the number of things ("several" when it is not);
// - it does not say which of two keys came first, so the words never do;
// - a target that has gone since has no name, and is left out.

export interface HistoryWords {
  // "You", "Meera Iyer", "TenderOS", "Someone". Null for a run that stopped:
  // nobody did that.
  who: string | null;
  // What they did, after the name. No full stop. With no name it is the whole
  // sentence: "The run stopped".
  did: string;
  // Why, as a sentence of its own, for a run that stopped.
  why: string | null;
  // What it was done to, and what else the entry holds.
  more: string | null;
  // A decision, how the bid stands, or a run starting or ending.
  large: boolean;
}

export const HISTORY_TITLE = "Who did what";
export const FULL_HISTORY = "Full history";
export const HISTORY_EMPTY = "Nothing is recorded for this bid yet.";
export const HISTORY_FAILED = "This could not be read just now.";
// What is shown is what was read before.
export const HISTORY_STALE = "This may be out of date. It could not be read again just now.";
export const SHOW_EARLIER = "Show earlier";
export const SHOWING_EARLIER = "Showing earlier";
export const EARLIER_FAILED = "The earlier part could not be read just now.";
export const PRICING_ONLY = "Only people who see pricing see this line.";

// ------------------------------------------------------------ small words

const and = (words: readonly string[]): string =>
  words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)!}`;

const times = (count: number) => (count === 2 ? "twice" : `${count} times`);

// ------------------------------------------------------------ the names

// A final check finding, by its category. The api's own words for the same
// findings (domain/readiness_wording.py, which historyWords.test.ts reads):
// the sign-off page says them too. The model may write a category that is not
// here; it is then left out, never shown raw.
export const FINDING_KIND: Readonly<Record<string, string>> = {
  deselected_fact_in_use: "a deselected knowledge item that is still used",
  removed_employee_committed: "a person removed from the roster who is still named",
  archived_employee_selected: "a selected person who has left the roster",
  unsupported_claim: "a claim with no support",
  unsupported_grounded_claim: "a claim whose support no longer holds",
  missed_mandatory_requirement: "a mandatory requirement the proposal does not answer",
  expired_certification: "a certification that has expired",
  missing_mandatory_submission_item: "a required submission document that is missing",
  pricing_mismatch: "a price that differs from the price workbook",
  role_qualification_gap: "a selected person who does not meet a role's qualification",
  internal_inconsistency: "a contradiction inside the proposal",
  requirement_misalignment: "a claim that does not match its requirement",
  vague_claim: "a claim that is too vague",
  overstated_claim: "a claim that overstates",
};

// A pricing finding, by its type: the api's words again.
export const PRICING_KIND: Readonly<Record<string, string>> = {
  missing_cell: "a missing price",
  formula_error: "a formula error",
  wrong_total: "a total that does not add up",
  currency_mismatch: "a currency mismatch",
  duplicate_cost: "a cost counted twice",
  cross_doc_mismatch: "a price that differs between documents",
  unpriced_requirement: "a requirement with no price",
  needs_human_review: "a price that needs a person's check",
};

type Naming = (label: HistoryTargetLabel) => string | null;

const code: Naming = (label) => label.code;
const name: Naming = (label) => label.name;
const person: Naming = ({ name: role, detail: who }) =>
  role === null || who === null ? null : `${who} as ${role}`;
const finding: Naming = (label) => FINDING_KIND[label.name ?? ""] ?? null;
const pricing: Naming = ({ name: type, detail: sheet }) => {
  const kind = PRICING_KIND[type ?? ""];
  if (kind === undefined) return null;
  return sheet === null ? kind : `${kind} on the sheet ${sheet}`;
};

const isGateType = (value: string | null): value is GateType =>
  value !== null && value in REVIEW_PLACE;

const place: Naming = ({ name: review }) =>
  isGateType(review)
    ? review === "final_readiness"
      ? "from the sign-off"
      : `at ${REVIEW_PLACE[review]}`
    : null;

// ------------------------------------------------------------ the table

interface Row {
  // Said large in the full history.
  large?: true;
  one: string;
  // For more than one: how many, as "3" or "several".
  many?: (how: string) => string;
  // For more than one, with no `many`: said once whatever the count ("same"),
  // or with how often ("times"). Each row is one time, so that is exact.
  again?: "same" | "times";
  // Every row is a different target, so the count of rows is the count of
  // things. Each is held by the api:
  // - a document added or removed is a row of its own in the documents;
  // - approving an approved answer writes no row, and what takes an approval
  //   back is TenderOS's row, which ends the person's entry.
  exact?: true;
  // How a target is named in the second line.
  names?: Naming;
}

const TABLE: Readonly<
  Record<
    Exclude<
      HistoryActionKey,
      | "work_finished"
      | "review_decided"
      | "review_sent_back"
      | "run_stopped_worker_lost"
      | "run_stopped_timed_out"
    >,
    Row
  >
> = {
  // The bid
  bid_created: { large: true, one: "created the bid", again: "same" },
  bid_marked_submitted: { large: true, one: "marked the bid submitted", again: "same" },
  bid_marked_withdrawn: { large: true, one: "withdrew the bid", again: "same" },
  bid_marked_won: { large: true, one: "marked the bid won", again: "same" },
  bid_marked_lost: { large: true, one: "marked the bid lost", again: "same" },
  bid_reopened: { large: true, one: "opened the bid again", again: "same" },
  bid_details_edited: { one: "edited the bid's details", again: "times" },
  submission_pack_requested: { one: "asked for the pack", again: "times" },
  claims_check_again_requested: {
    one: "asked for the proposal's claims to be checked again",
    again: "times",
  },
  // Documents
  document_added: {
    one: "added a document",
    many: (how) => `added ${how} documents`,
    exact: true,
    names: name,
  },
  document_processed_again: {
    one: "had a document read again",
    many: (how) => `had ${how} documents read again`,
    names: name,
  },
  document_kind_changed: {
    one: "changed a document's kind",
    many: (how) => `changed the kind of ${how} documents`,
    names: name,
  },
  document_replaced: {
    one: "replaced a document",
    many: (how) => `replaced ${how} documents`,
    names: name,
  },
  document_removed: {
    one: "removed a document",
    many: (how) => `removed ${how} documents`,
    exact: true,
    names: name,
  },
  // The run
  run_started: { large: true, one: "started a run", many: (how) => `started ${how} runs` },
  run_cancelled: { large: true, one: "cancelled the run", many: (how) => `cancelled ${how} runs` },
  // TenderOS's work
  submission_pack_built: { one: "built the pack", again: "times" },
  // Requirements
  requirement_confirmed: {
    one: "confirmed a requirement",
    many: (how) => `confirmed ${how} requirements`,
    names: code,
  },
  requirement_set_aside: {
    one: "set a requirement aside",
    many: (how) => `set ${how} requirements aside`,
    names: code,
  },
  requirement_restored: {
    one: "brought back a requirement",
    many: (how) => `brought back ${how} requirements`,
    names: code,
  },
  requirement_edited: {
    one: "edited a requirement",
    many: (how) => `edited ${how} requirements`,
    names: code,
  },
  requirements_merged: { one: "merged requirements", again: "times", names: code },
  requirement_split: {
    one: "split a requirement",
    many: (how) => `split ${how} requirements`,
    names: code,
  },
  requirement_check_requested: {
    one: "asked for a requirement to be checked again",
    many: (how) => `asked for ${how} requirements to be checked again`,
    names: code,
  },
  submission_item_changed: {
    one: "updated a submission form",
    many: (how) => `updated ${how} submission forms`,
    names: name,
  },
  // Compliance
  compliance_approved: {
    one: "approved an answer",
    many: (how) => `approved ${how} answers`,
    exact: true,
    names: code,
  },
  // Met answers approved from a list, in one act: a row for each. Exact for
  // the same reason as an approval.
  compliance_confirmed_together: {
    one: "confirmed an answer",
    many: (how) => `confirmed ${how} answers at once`,
    exact: true,
    names: code,
  },
  compliance_overridden: {
    one: "changed an answer",
    many: (how) => `changed ${how} answers`,
    names: code,
  },
  // A person gave up the answer in effect for TenderOS's own.
  compliance_tenderos_answer_taken: {
    one: "took TenderOS's answer",
    many: (how) => `took TenderOS's answer for ${how} requirements`,
    names: code,
  },
  // Both of these are TenderOS's rows, whoever caused them. The second is
  // written for every answer to an edited requirement, approved before or not,
  // so it does not say that an approval was taken back.
  compliance_approval_cleared_on_reevaluation: {
    one: "took back an approval when it checked again",
    many: (how) => `took back ${how} approvals when it checked again`,
    names: code,
  },
  compliance_approval_cleared_on_requirement_edit: {
    one: "asked for an answer to be approved again, because its requirement changed",
    many: (how) =>
      `asked for ${how} answers to be approved again, because their requirements changed`,
    names: code,
  },
  compliance_check_requested: {
    one: "asked for an answer to be checked again",
    many: (how) => `asked for ${how} answers to be checked again`,
    names: code,
  },
  // The team
  candidate_selected: {
    one: "chose a person",
    many: (how) => `chose ${how} people`,
    names: person,
  },
  candidate_deselected: {
    one: "took a person off the team",
    many: (how) => `took ${how} people off the team`,
    names: person,
  },
  // Knowledge
  knowledge_selected: {
    one: "chose a knowledge item",
    many: (how) => `chose ${how} knowledge items`,
    names: name,
  },
  knowledge_deselected: {
    one: "left out a knowledge item",
    many: (how) => `left out ${how} knowledge items`,
    names: name,
  },
  knowledge_change_reapply_requested: {
    one: "asked for a knowledge change to be applied again",
    again: "times",
    names: name,
  },
  // The proposal and the final check
  proposal_section_edited: {
    one: "edited a section of the proposal",
    many: (how) => `edited ${how} sections of the proposal`,
    names: name,
  },
  redteam_finding_resolved: {
    one: "settled a finding of the final check",
    many: (how) => `settled ${how} findings of the final check`,
    names: finding,
  },
  // Pricing
  pricing_finding_resolved: {
    one: "settled a pricing finding",
    many: (how) => `settled ${how} pricing findings`,
    names: pricing,
  },
  pricing_unit_set: {
    one: "said what unit a workbook's prices are in",
    many: (how) => `said what unit ${how} workbooks' prices are in`,
    names: name,
  },
};

// The keys said by their labels, or as an ending.
const SPECIAL_LARGE: ReadonlySet<HistoryActionKey> = new Set([
  "review_decided",
  "review_sent_back",
  "run_stopped_worker_lost",
  "run_stopped_timed_out",
]);

const isPlain = (key: HistoryActionKey): key is keyof typeof TABLE => key in TABLE;

// The order two keys are said in: this file's, not the order they were done.
const ORDER: readonly HistoryActionKey[] = [
  "review_decided",
  "review_sent_back",
  "run_stopped_worker_lost",
  "run_stopped_timed_out",
  "work_finished",
  ...(Object.keys(TABLE) as (keyof typeof TABLE)[]),
];

export const isLarge = (key: HistoryActionKey): boolean =>
  isPlain(key) ? TABLE[key].large === true : SPECIAL_LARGE.has(key);

// ------------------------------------------------------------ one key

interface Said {
  did: string;
  // "REQ-014, REQ-021, REQ-030 and 1 more". Null with nothing to name.
  what: string | null;
}

// The api names at most three different targets of a key.
const NAMED = 3;

function howMany(rows: number, targets: number, exact: boolean): number | "several" {
  // About the bid or a run: a row for each.
  if (targets === 0) return rows;
  if (targets < NAMED) return targets;
  return rows === NAMED || exact ? rows : "several";
}

function whatOf(labels: readonly HistoryTargetLabel[], how: number | "several", naming?: Naming) {
  if (naming === undefined) return null;
  const known = labels.map(naming).filter((one) => one !== null);
  if (known.length === 0) return null;
  const different = [...new Set(known)];
  if (how === "several") return `among them ${and(different)}`;
  // Two findings of one kind read as that kind, once.
  const others = how - known.length;
  return others > 0 ? `${different.join(", ")} and ${others} more` : different.join(", ");
}

function sayPlain(
  key: keyof typeof TABLE,
  rows: number,
  labels: readonly HistoryTargetLabel[],
): Said {
  const row: Row = TABLE[key];
  const how = howMany(rows, labels.length, row.exact === true);
  const what = whatOf(labels, how, row.names);
  if (row.again === "same" || rows === 1) return { did: row.one, what };
  if (row.again === "times") return { did: `${row.one} ${times(rows)}`, what };
  if (how === 1) return { did: row.one, what };
  return { did: row.many!(String(how)), what };
}

// "finished checking compliance and pricing"
function sayWork(labels: readonly HistoryTargetLabel[]): Said {
  const done = new Set(labels.map((label) => label.name));
  const checked = [
    ...(done.has("compliance_analysis") ? ["compliance"] : []),
    ...(done.has("commercial_validation") ? ["pricing"] : []),
  ];
  const work = [
    ...(done.has("requirement_extraction") ? ["reading the tender"] : []),
    ...(done.has("talent_analysis") ? ["proposing the team"] : []),
    ...(checked.length > 0 ? [`checking ${and(checked)}`] : []),
  ];
  return {
    did: work.length === 0 ? "finished a step of its work" : `finished ${and(work)}`,
    what: null,
  };
}

// ------------------------------------------------------------ the reviews

const APPROVED: Readonly<Record<GateType, { confirmed: string } | string>> = {
  requirement_review: { confirmed: "the requirements" },
  cost_budget: "approved more AI spend",
  compliance_review: { confirmed: "the compliance answers" },
  resource_selection: { confirmed: "the team" },
  commercial_approval: "approved pricing",
  finding_resolution: "settled the final check",
  final_readiness: "signed the bid off",
};

const REVIEWS = Object.keys(APPROVED) as GateType[];

// A review is decided once, so rows that have no label left are reviews of
// their own: "decided 2 other reviews".
function sayDecided(rows: number, labels: readonly HistoryTargetLabel[]): Said {
  const confirmed: string[] = [];
  const others: string[] = [];
  let known = 0;
  for (const review of REVIEWS) {
    for (const label of labels.filter((one) => one.name === review)) {
      const approved = APPROVED[review];
      if (label.detail === "approved") {
        if (typeof approved === "string") others.push(approved);
        else confirmed.push(approved.confirmed);
      } else if (label.detail === "rejected") {
        others.push(`stopped the bid at ${REVIEW_PLACE[review]}`);
      } else if (label.detail === "changes_requested") {
        // From before a review sent back had its own key.
        others.push(`asked for changes at ${REVIEW_PLACE[review]}`);
      } else {
        continue;
      }
      known += 1;
    }
  }
  const left = rows - known;
  const did = [
    ...(confirmed.length > 0 ? [`confirmed ${and([...new Set(confirmed)])}`] : []),
    ...new Set(others),
  ];
  if (did.length === 0) {
    return { did: left === 1 ? "decided a review" : `decided ${left} reviews`, what: null };
  }
  if (left > 0) did.push(left === 1 ? "decided another review" : `decided ${left} other reviews`);
  return { did: and(did), what: null };
}

// "sent the bid back at the compliance review". More than once: how often, and
// where under it.
function saySentBack(rows: number, labels: readonly HistoryTargetLabel[]): Said {
  const where = [...new Set(labels.map(place).filter((one) => one !== null))];
  if (rows > 1) {
    return {
      did: `sent the bid back ${times(rows)}`,
      what: where.length === 0 ? null : where.join(", "),
    };
  }
  return { did: ["sent the bid back", ...where].join(" "), what: null };
}

function sayKey(key: HistoryActionKey, entry: BidHistoryEntry): Said {
  const rows = entry.counts[key] ?? 0;
  const labels = entry.labels[key] ?? [];
  if (isPlain(key)) return sayPlain(key, rows, labels);
  if (key === "work_finished") return sayWork(labels);
  if (key === "review_decided") return sayDecided(rows, labels);
  return saySentBack(rows, labels);
}

// ------------------------------------------------------------ an entry

function whoOf(actor: HistoryActor, myId: string | null): string {
  if (actor.kind === "tenderos") return "TenderOS";
  if (actor.user_id !== null && actor.user_id === myId) return "You";
  return actor.display_name ?? "Someone";
}

// A run TenderOS lost or stopped at its limit. A run ends once, so with two
// rows two runs ended.
function ending(entry: BidHistoryEntry): HistoryWords | null {
  const lost = entry.counts.run_stopped_worker_lost ?? 0;
  const late = entry.counts.run_stopped_timed_out ?? 0;
  if (lost + late === 0) return null;
  const why = [
    ...(lost > 0 ? [`${RUN_ENDING.worker_lost}.`] : []),
    ...(late > 0 ? [`${RUN_ENDING.timed_out}.`] : []),
  ].join(" ");
  const runs = lost + late;
  return {
    who: null,
    did: runs === 1 ? "The run stopped" : `${runs} runs stopped`,
    // Two runs that ended the same way: said of each.
    why: runs === 1 ? why : `Each time: ${why}`,
    more: null,
    large: true,
  };
}

export function historyWords(entry: BidHistoryEntry, myId: string | null): HistoryWords {
  const stopped = ending(entry);
  if (stopped !== null) return stopped;

  const keys = ORDER.filter((key) => (entry.counts[key] ?? 0) > 0);
  const large = keys.filter(isLarge);
  // The large ones make the sentence; with none, the two with the most rows.
  const main =
    large.length > 0
      ? large.slice(0, 2)
      : keys.length <= 2
        ? keys
        : [...keys]
            .sort((a, b) => entry.counts[b]! - entry.counts[a]!)
            .slice(0, 2)
            .sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const rest = keys.filter((key) => !main.includes(key));

  const said = main.map((key) => sayKey(key, entry));
  const more: string[] = [];
  if (said.length === 1) {
    if (said[0].what !== null) more.push(capital(said[0].what));
  } else {
    // Two things in one sentence: what each was done to, with the thing again,
    // so nobody has to guess which names belong to which.
    for (const { did, what } of said) if (what !== null) more.push(`${capital(did)}: ${what}`);
  }
  if (rest.length > 0) {
    const also = rest.map((key) => {
      const { did, what } = sayKey(key, entry);
      return what === null ? did : `${did} (${what})`;
    });
    more.push(`Also ${and(also)}`);
  }
  if (entry.family === "pricing") more.push(PRICING_ONLY.slice(0, -1));
  // A list of names alone has no full stop; sentences have theirs.
  const onlyNames = more.length === 1 && said.length === 1 && said[0].what !== null;

  return {
    who: whoOf(entry.actor, myId),
    did: said.length === 0 ? "changed something on the bid" : and(said.map((one) => one.did)),
    why: null,
    more: more.length === 0 ? null : `${more.join(". ")}${onlyNames ? "" : "."}`,
    large: large.length > 0,
  };
}

// The sentence in one piece, for a screen reader's news and for the tests:
// "Meera Iyer signed the bid off."
export function historySentence({ who, did, why }: HistoryWords): string {
  const first = who === null ? `${did}.` : `${who} ${did}.`;
  return why === null ? first : `${first} ${why}`;
}

// Said once an earlier part has come: how many, and how far back it goes.
export function earlierCame(came: readonly BidHistoryEntry[], more: boolean): string {
  const oldest = came.at(-1);
  if (oldest === undefined) return "That is all of it.";
  const count = `${came.length} more, back to ${formatDayOf(oldest.at)}.`;
  return more ? count : `${count} That is all of it.`;
}

// ------------------------------------------------------------ when

const INDIA: DateView["viewerZone"] = "Asia/Kolkata";

// The time beside an entry, under its day: "16:20", "17:10 to 17:21". An
// entry stands under its newest row's day, so one that began before midnight
// in India says so: "from 23:55 the day before to 00:04". A person outside
// India sees "IST" once, at the end.
export function entryTime(entry: BidHistoryEntry, view: DateView = {}): string {
  const last = formatClock(entry.at, view);
  const first = formatClock(entry.first_at, { viewerZone: INDIA });
  const earlier = daysLeft(entry.at, new Date(entry.first_at)) ?? 0;
  if (earlier === 1) return `from ${first} the day before to ${last}`;
  if (earlier > 1) return `from ${first} on ${formatDayOf(entry.first_at, view)} to ${last}`;
  return first === formatClock(entry.at, { viewerZone: INDIA }) ? last : `${first} to ${last}`;
}

// With its day, for the Bid page: "5 Jan, 16:20", "Today, 11:31".
export function entryDayAndTime(entry: BidHistoryEntry, view: DateView = {}): string {
  const now = view.now ?? new Date();
  const day = daysLeft(entry.at, now) === 0 ? "Today" : formatDayOf(entry.at, view);
  return `${day}, ${entryTime(entry, view)}`;
}
