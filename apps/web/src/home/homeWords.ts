import type {
  BidListItemResponse,
  BidListState,
  BidOpenGate,
  ComplianceReviewSummary,
  GateType,
  RolePermissionsResponse,
  RunFailureReason,
  RunStep,
  TenderStatus,
} from "../api/client";
import type { PillTone } from "../components/ui/Pill";
import type { TallyPart } from "../components/ui/Tally";
import { daysLeft, formatDayOf, formatDaysLeft, formatDue } from "../format/date";
import { formatInr } from "../format/inr";
import { formatUsd } from "../format/usd";
import { nameDeciders } from "../gates/people";
import { aRole } from "../organisation/roleFacts";
import type { Actions, BidState } from "./bidState";

// Every sentence Home and Bids show, worked out from the list's own fields
// (DESIGN.md, Words). bidState.ts decides which case a bid is in; this file
// says it. homeWords.test.ts holds each sentence.

const NUMBER_WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

// A count inside a sentence: one to nine in words, then figures. Nought is a
// figure too; a sentence about none is better written without a number.
export function countWord(count: number): string {
  return count >= 1 && count < NUMBER_WORDS.length ? NUMBER_WORDS[count] : String(count);
}

// After how many: "two answers wait for somebody else". Of compliance answers that
// are closed to the person who reads this, and that a colleague has to give
// (compliance/closedAnswers.ts).
export const waitOnOthers = (count: number): string =>
  `${count === 1 ? "waits" : "wait"} for somebody else`;

export interface HomeTitle {
  // "Good afternoon, Asha."
  greeting: string;
  // "Two things need you", the words in the band; null when nothing does.
  marked: string | null;
  // What ends the second sentence: " today.", or all of it when nothing is marked.
  rest: string;
}

// Home's title: "Good afternoon, Asha." then "Two things need you today." One
// to nine in words, then figures. The name is firstName's; without one the
// greeting stands alone.
export function homeTitle(count: number, name: string | null, now = new Date()): HomeTitle {
  const hello = greeting(name, now);
  if (count === 0) return { greeting: hello, marked: null, rest: "Nothing needs you today." };
  const number = capital(countWord(count));
  const marked = count === 1 ? `${number} thing needs you` : `${number} things need you`;
  return { greeting: hello, marked, rest: " today." };
}

// "Good afternoon, Asha.", or "Good afternoon." with no name. The sign-in page
// greets a person it remembers with the same words.
export function greeting(name: string | null, now = new Date()): string {
  return name === null ? `${timeOfDay(now)}.` : `${timeOfDay(now)}, ${name}.`;
}

// By the browser's clock, not IST: it is the person's own day that is greeted.
function timeOfDay(now: Date): string {
  const hour = now.getHours();
  if (hour < 12) return "Good morning";
  return hour < 17 ? "Good afternoon" : "Good evening";
}

// The title of each review's card and of its screen, as the canvas names them.
const REVIEW_TITLE: Readonly<Record<GateType, string>> = {
  requirement_review: "Confirm the requirements",
  cost_budget: "Approve more AI spend",
  compliance_review: "Confirm compliance",
  resource_selection: "Confirm the team",
  commercial_approval: "Approve pricing",
  finding_resolution: "Review the final check",
  final_readiness: "Sign off",
};

// What a person who may decide it can do, after "can".
export const REVIEW_ACT: Readonly<Record<GateType, string>> = {
  requirement_review: "confirm the requirements",
  cost_budget: "decide on more AI spend",
  compliance_review: "confirm compliance",
  resource_selection: "confirm the team",
  commercial_approval: "approve pricing",
  finding_resolution: "decide the final check",
  final_readiness: "sign off",
};

// The review as a place in the bid: "at the compliance review".
export const REVIEW_PLACE: Readonly<Record<GateType, string>> = {
  requirement_review: "the requirements review",
  cost_budget: "the AI spend review",
  compliance_review: "the compliance review",
  resource_selection: "the team review",
  commercial_approval: "the pricing review",
  finding_resolution: "the final check",
  final_readiness: "the sign-off",
};

const isGateType = (value: string | null): value is GateType =>
  value !== null && value in REVIEW_TITLE;

export const reviewTitle = (gateType: GateType): string => REVIEW_TITLE[gateType];

// "You, Vikram Menon or Meera Iyer can confirm compliance."
export function whoCanDecide(gate: BidOpenGate, myId: string | null): string {
  if (gate.deciders.length === 0) return `Nobody here can ${REVIEW_ACT[gate.gate_type]} yet.`;
  return `${nameDeciders(gate.deciders, myId)} can ${REVIEW_ACT[gate.gate_type]}.`;
}

// "Waiting on Vikram Menon or Meera Iyer to confirm compliance."
export function waitingOn(gate: BidOpenGate, myId: string | null): string {
  if (gate.deciders.length === 0) {
    return `Waiting for someone who can ${REVIEW_ACT[gate.gate_type]}.`;
  }
  return `Waiting on ${nameDeciders(gate.deciders, myId)} to ${REVIEW_ACT[gate.gate_type]}.`;
}

export const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

// The compliance answers in the status map's words and colours, in its order.
const COMPLIANCE_PARTS: readonly [string, string, TallyPart["tone"]][] = [
  ["fully_compliant", "met", "amber"],
  ["partially_compliant", "partly met", "slate"],
  ["non_compliant", "not met", "alarm"],
  ["evidence_unavailable", "no proof", "alarm"],
  ["clarification_required", "ask the client", "neutral"],
  ["not_reviewed", "not checked", "neutral"],
];

// The tally on a compliance card, or null when the review has no counts by
// status (one opened before PR 51). A part with none is left out.
export function complianceTally(gate: BidOpenGate): TallyPart[] | null {
  if (gate.gate_type !== "compliance_review") return null;
  const counts = gate.summary.status_counts;
  return counts ? tallyOf(counts) : null;
}

// The same parts from any count by status: the Bid page's tally has the
// counts as they are now, not the card's snapshot.
export function tallyOf(counts: Readonly<Record<string, number>>): TallyPart[] {
  return COMPLIANCE_PARTS.filter(([key]) => (counts[key] ?? 0) > 0).map(([key, label, tone]) => ({
    label,
    count: counts[key] ?? 0,
    tone,
  }));
}

// What needed the person when a compliance review opened: the api's own count.
// On a review from before that count, every answer not met.
function toJudge(summary: ComplianceReviewSummary): number | null {
  if (!summary.status_counts) return null;
  return (
    summary.needs_judgement_count ??
    summary.compliance_entry_count - (summary.status_counts.fully_compliant ?? 0)
  );
}

// The card's sentence. Its counts are the snapshot taken when the review
// opened, and it says so (KNOWN_LIMITATIONS.md: Home's review counts).
export function reviewSentence(gate: BidOpenGate): string {
  const opened = "When this review opened,";
  switch (gate.gate_type) {
    case "requirement_review": {
      const { requirement_count: all, mandatory_count: mandatory } = gate.summary;
      return `${opened} TenderOS had found ${plural(all, "requirement", "requirements")}, ${mandatory} of them mandatory.`;
    }
    case "cost_budget": {
      const { accumulated_cost_usd: spent, budget_usd: budget } = gate.summary;
      return `${opened} the run had cost ${formatUsd(spent)} of its ${formatUsd(budget)} budget.`;
    }
    case "compliance_review": {
      const all = gate.summary.compliance_entry_count;
      const left = toJudge(gate.summary);
      // The snapshot's numbers are everybody's. How many wait for somebody else is
      // this moment's and this person's, so it stands by itself.
      const others = gate.closed_needs_judgement_count;
      const wait =
        others === 0
          ? ""
          : ` ${capital(countWord(others))} ${others === 1 ? "answer" : "answers"} ${waitOnOthers(others)}.`;
      if (left === null)
        return `${opened} TenderOS had answered ${plural(all, "requirement", "requirements")}.${wait}`;
      const met = gate.summary.status_counts?.fully_compliant ?? 0;
      const whose = others === 0 ? "your" : left === 0 ? "anybody's" : "somebody's";
      const judgement = `${left === 0 ? "none" : left} needed ${whose} judgement`;
      return `${opened} ${met} of ${plural(all, "requirement was", "requirements were")} met and ${judgement}.${wait}`;
    }
    case "resource_selection": {
      const { role_count: roles, unselected_role_count: open } = gate.summary;
      const rolesWords = plural(roles, "role", "roles");
      if (open === null || open === undefined)
        return `${opened} the team had ${rolesWords} to fill.`;
      return `${opened} the team had ${rolesWords}, and ${open === 0 ? "every one had somebody selected" : `${open} had nobody selected`}.`;
    }
    case "commercial_approval": {
      const { finding_count: all, critical_count: critical } = gate.summary;
      return `${opened} the pricing check had ${plural(all, "finding", "findings")}, ${critical} of them critical.`;
    }
    case "finding_resolution": {
      const { open_finding_count: all, critical_count: serious } = gate.summary;
      return `${opened} the final check had ${plural(all, "open finding", "open findings")}, ${serious} of them critical or major.`;
    }
    case "final_readiness":
      return gate.summary.ready
        ? `${opened} the bid was ready to sign off.`
        : `${opened} the bid had ${plural(gate.summary.blocker_count, "blocker", "blockers")}.`;
  }
}

// "Review the four" on a compliance review with a count, else "Open the
// review". The Bid page's button says the same with its own, live count. Where some
// wait for somebody else no number is claimed: theirs is not in what the card has.
export function reviewButton(gate: BidOpenGate): string {
  const left =
    gate.gate_type === "compliance_review" && gate.closed_needs_judgement_count === 0
      ? toJudge(gate.summary)
      : null;
  return left !== null && left > 0 ? reviewThe(left) : "Open the review";
}

// "Review the four"; with one left, "Review the answer".
export const reviewThe = (left: number) =>
  left === 1 ? "Review the answer" : `Review the ${countWord(left)}`;

// What TenderOS is doing, by the run's step.
const STEP_WORDS: Readonly<Partial<Record<RunStep, string>>> = {
  planning: "Planning the work",
  extracting_requirements: "Reading the tender",
  running_specialists: "Checking compliance, the team and pricing",
  drafting: "Drafting the proposal",
  projecting_graph: "Linking the evidence",
  red_teaming: "Running the final check",
  generating_readiness: "Preparing the sign-off",
};

// The same, inside a sentence: "timed out while taking the requirements".
export const STEP_DOING: Readonly<Partial<Record<RunStep, string>>> = {
  planning: "planning the work",
  extracting_requirements: "taking the requirements",
  running_specialists: "checking compliance, the team and pricing",
  drafting: "drafting the proposal",
  projecting_graph: "linking the evidence",
  red_teaming: "running the final check",
  generating_readiness: "preparing the sign-off",
};

// "Reading the tender, 12 of 30 parts". Extraction counts batches, so
// "parts" (KNOWN_LIMITATIONS.md: progress counts batches).
export function workingWords(bid: BidListItemResponse): string {
  const run = bid.run;
  if (run === null || run.step === null) return "Starting the run";
  const words = STEP_WORDS[run.step];
  if (words === undefined) return run.step.startsWith("awaiting_") ? "Opening a review" : "Working";
  const progress = run.step === "extracting_requirements" ? run.extraction : null;
  return progress && progress.total > 0
    ? `${words}, ${progress.done} of ${progress.total} parts`
    : words;
}

// What became of a failed run, after "The run on X": "timed out while taking
// the requirements". An unknown code has the server's own message instead.
function failedHow(reason: RunFailureReason | null, step: RunStep | null): string | null {
  const doing = step === null ? undefined : STEP_DOING[step];
  switch (reason?.code) {
    case "TIMED_OUT":
      return doing === undefined ? "timed out" : `timed out while ${doing}`;
    case "WORKER_LOST":
      return "stopped when the machine running it was lost";
    case "NEXT_STEP_NOT_STARTED":
      return "stopped because its next step did not start";
    case "AI_PROVIDER_FAILED":
      return "stopped because the AI provider did not answer";
    case "AI_ANSWER_UNREADABLE":
      return "stopped because the AI provider's answer could not be read";
    case "UNEXPECTED_ERROR":
      return "stopped on an unexpected error";
    default:
      return null;
  }
}

export const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

// The row's line for a failed run: "Timed out while taking the requirements".
export function failedWords(bid: BidListItemResponse): string {
  const reason = bid.outcome?.reason ?? null;
  const how = failedHow(reason, bid.run?.step ?? null);
  if (how !== null) return capital(how);
  return reason?.message ?? "The run stopped";
}

const STATUS_WORD: Readonly<Record<Exclude<TenderStatus, "created">, string>> = {
  submitted: "Submitted",
  won: "Won",
  lost: "Lost",
  withdrawn: "Withdrawn",
};

const statusWord = (status: TenderStatus) =>
  status === "created" ? "Open" : (STATUS_WORD[status] ?? capital(status));

export interface RowWords {
  pill: string;
  tone: PillTone;
  working: boolean;
  // The state line beside the pill, or null for none.
  line: string | null;
  // Under the phase bar: "2 of 3 · Our response", "Not started".
  phase: string;
}

// The pill, the line and the phase words of a bid's row.
export function rowWords(bid: BidListItemResponse, state: BidState, myId: string | null): RowWords {
  const mine = state.card !== null;
  // A closed bid's pill says how it closed; the phase words do not say it again.
  const phase =
    state.holder === "closed"
      ? "Closed"
      : bid.run === null
        ? "Not started"
        : `${bid.phase.number} of 3 · ${bid.phase.label}`;
  const row = (pill: string, tone: PillTone, line: string | null, working = false): RowWords => ({
    pill,
    tone,
    working,
    line,
    phase,
  });
  const needsYou = (line: string) => row("Needs you", "ink", line);
  const outcome = bid.outcome;
  const at = isGateType(outcome?.gate_type ?? null)
    ? REVIEW_PLACE[outcome!.gate_type as GateType]
    : null;

  switch (state.holder) {
    case "closed":
      return row(statusWord(bid.status), "neutral", null);
    case "signed_off": {
      const by = outcome?.decided_by_name ? ` by ${outcome.decided_by_name}` : "";
      const on = outcome?.decided_at ? ` on ${formatDayOf(outcome.decided_at)}` : "";
      return row("Approved", "amber", `Signed off${by}${on}`);
    }
    case "review": {
      const gate = bid.open_gate!;
      return mine
        ? needsYou(REVIEW_TITLE[gate.gate_type])
        : row("In review", "neutral", waitingOn(gate, myId));
    }
    case "working":
      return row("TenderOS", "slate", workingWords(bid), true);
    case "failed":
      return row("Run failed", "alarm", failedWords(bid));
    case "stopped": {
      const by = outcome?.decided_by_name ? ` by ${outcome.decided_by_name}` : "";
      return row("Stopped", "alarm", at ? `Stopped at ${at}${by}` : `Stopped${by}`);
    }
    case "cancelled":
      return row("Cancelled", "neutral", "The run was cancelled");
    case "sent_back":
      return row("Sent back", "neutral", at ? `Changes asked for at ${at}` : "Changes asked for");
    case "no_documents":
      return mine
        ? needsYou("Add the tender documents")
        : row("Not started", "neutral", "Waiting for the tender documents");
    case "file_failed": {
      const { failed, total } = bid.documents;
      const words = `${failed} of ${plural(total, "file", "files")} could not be read`;
      return mine ? needsYou(words) : row("Not started", "neutral", words);
    }
    case "preparing": {
      const { parsed, total } = bid.documents;
      return row("TenderOS", "slate", `Preparing the files, ${parsed} of ${total} done`, true);
    }
    case "files_in":
      return mine ? needsYou("Start the run") : row("Not started", "neutral", "Every file is in");
    case "other":
      return row("Not started", "neutral", null);
  }
}

// "Kaveri Metro Rail Corporation · ₹96 crore", or "... · value not set".
export function clientAndValue(bid: BidListItemResponse): string {
  const value =
    bid.estimated_value === null || bid.estimated_value === undefined
      ? "value not set"
      : formatInr(bid.estimated_value, "words");
  return bid.client_name ? `${bid.client_name} · ${value}` : value;
}

export interface DeadlineWords {
  // The figure: "12 days", "Due today", "Deadline passed", "No deadline set";
  // null on a closed bid with a due date, which shows the date alone.
  days: string | null;
  // Under it: "12 Dec, 15:00", "12 Dec, time not set"; null with no due date.
  date: string | null;
  // In --alarm, the row's own state (DESIGN.md, Emphasis): an open bid, not
  // signed off, due today or within NEAR_DAYS IST calendar days.
  near: boolean;
  // Past its deadline, or with none: the words take the date line's look,
  // never the figure's and never alarm.
  quiet: boolean;
}

export const NEAR_DAYS = 3;

export function deadlineWords(
  bid: BidListItemResponse,
  holder: BidState["holder"],
  now = new Date(),
): DeadlineWords {
  const due = bid.submission_due_at ?? null;
  if (due === null) return { days: "No deadline set", date: null, near: false, quiet: true };
  const date = formatDue(due, bid.due_time_set, { now });
  if (holder === "closed") return { days: null, date, near: false, quiet: false };
  const words = formatDaysLeft(due, bid.due_time_set, now);
  const passed = words === "deadline passed";
  const left = daysLeft(due, now);
  const near =
    !passed && holder !== "signed_off" && left !== null && left >= 0 && left <= NEAR_DAYS;
  return { days: words === null ? null : capital(words), date, near, quiet: passed };
}

// "5 open, closest deadline first", or "1 open".
export function openLine(count: number): string {
  return count === 1 ? "1 open" : `${count} open, closest deadline first`;
}

// The order each chip's list is in (bidOrder.ts puts Closed in it).
const ORDER_WORDS: Readonly<Record<BidListState, string>> = {
  open: "closest deadline first",
  closed: "latest deadline first",
  all: "earliest deadline first",
};

// The Bids page's line, for the chip chosen.
export function bidsLine(count: number, chip: BidListState): string {
  return count === 1 ? "1 bid" : `${plural(count, "bid", "bids")}, ${ORDER_WORDS[chip]}`;
}

// Who may start a run, from the served role table: "A bid manager or an
// admin". Null when the table is not to hand or no role may.
export function whoStartsRuns(roles: readonly RolePermissionsResponse[] | null): string | null {
  if (roles === null) return null;
  const may = roles
    .filter((one) => one.actions.includes("create_bid"))
    .map((one) => aRole(one.role));
  if (may.length === 0) return null;
  const last = may.pop()!;
  return capital(may.length > 0 ? `${may.join(", ")} or ${last}` : last);
}

export interface NewsLine {
  id: string;
  // The pill of the bid's own row, so the two never disagree.
  pill: string;
  tone: PillTone;
  words: string;
}

// The lines under the title: bids with news that is not a card, one signed off
// or one whose run failed. Two bids at most, closest deadline first. Each line
// is whole, so a failed run's says who can start it again.
export function newsLines(
  bids: readonly BidListItemResponse[],
  states: readonly BidState[],
  can: Actions,
  starters: string | null,
  now = new Date(),
): NewsLine[] {
  return bids
    .map((bid, i) => ({ bid, state: states[i] }))
    .filter(({ state: { holder } }) => holder === "signed_off" || holder === "failed")
    .slice(0, 2)
    .map(({ bid, state }) => {
      const { pill, tone } = rowWords(bid, state, null);
      const words =
        state.holder === "signed_off"
          ? signedOffSentence(bid, now)
          : failedSentences(bid, can, starters);
      return { id: bid.id, pill, tone, words };
    });
}

function failedSentences(bid: BidListItemResponse, can: Actions, starters: string | null): string {
  const how = failedHow(bid.outcome?.reason ?? null, bid.run?.step ?? null) ?? "stopped";
  const what = `The run on ${bid.name} ${how}.`;
  if (can.has("create_bid")) return `${what} You can start it again from the bid.`;
  return starters === null ? what : `${what} ${starters} can start it again.`;
}

function signedOffSentence(bid: BidListItemResponse, now: Date): string {
  const due = bid.submission_due_at ?? null;
  const left = daysLeft(due, now);
  const words = formatDaysLeft(due, bid.due_time_set, now);
  if (left === null || words === null || words === "deadline passed")
    return `${bid.name} is signed off.`;
  if (words === "due today") return `${bid.name} is signed off, and it is due today.`;
  return `${bid.name} is signed off, ${words} before its deadline.`;
}

// What the status region says when a new card appears.
export function newCardWords(bid: BidListItemResponse, state: BidState): string {
  switch (state.card) {
    case "review":
      return `${REVIEW_TITLE[bid.open_gate!.gate_type]} is waiting for you on ${bid.name}.`;
    case "add_documents":
      return `${bid.name} is waiting for its tender documents.`;
    case "fix_file":
      return `A file on ${bid.name} could not be read.`;
    case "start_run":
      return `Every file on ${bid.name} is in, and its run can start.`;
    default:
      return "";
  }
}
