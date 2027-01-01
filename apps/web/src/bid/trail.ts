import type {
  BidListItemResponse,
  CommercialApprovalSummary,
  ComplianceReviewSummary,
  CostBudgetSummary,
  DocumentResponse,
  FindingResolutionSummary,
  GateResponse,
  GateType,
  RequirementReviewSummary,
  ResourceSelectionSummary,
  RunStep,
  SignOffStep,
} from "../api/client";
import { formatClock, formatDayOf, formatWhen } from "../format/date";
import type { DateView } from "../format/date";
import { nameDeciders } from "../gates/people";
import type { Actions, Holder } from "../home/bidState";
import { capital, countWord, plural } from "../home/homeWords";
import { isRevising } from "./bidMoment";
import type { Moment } from "./bidMoment";
import { redoReopens } from "./redoReopens";
import type { SignOffNow } from "./signOffNow";

// The bid, start to finish: eight steps in three groups, each done, now or
// later, with one line of words. Worked out from the three reads the page
// already has (the bid, its reviews, its documents) and nothing else.
//
// - Now is the step the run's own step belongs to. At the spend cap, and
//   between a decision and the next step, the run's step names no step of
//   these eight: Now is then the first step that is not done.
// - Checking compliance, the team and pricing is ONE step of the run's. On the
//   first pass it is Compliance. When it runs again it is for one review: the
//   one that was sent back, or the first one a sign-off redo opens again.
// - Done is a review step whose latest review is approved, or the Proposal
//   once the run is past drafting it. An approved review is done whatever the
//   run's step still says. The Final check has no review when TenderOS finds
//   nothing critical: it is then done once the run is past it.
// - A revision after the final check belongs to the Final check (isRevising).
// - After the sign-off sends the bid back, a later step either stands (its
//   review is not opened again) or is open again (redoReopens.ts).
//
// A count on a done step is what TenderOS found when that review opened, and
// is worded that way. What a person did has their name and the day.

export type StepKey =
  | "documents"
  | "requirements"
  | "compliance"
  | "team"
  | "pricing"
  | "proposal"
  | "final_check"
  | "sign_off";

export type StepState = "done" | "now" | "later";

export interface TrailStep {
  key: StepKey;
  name: string;
  state: StepState;
  // The run failed, was stopped or was sent back here, or a file here could
  // not be read: the dot is in alarm.
  alarm: boolean;
  words: string;
  // The page of this step, once it has something to show; null for plain text.
  to: string | null;
}

export interface TrailGroup {
  title: string;
  // False while every step in it is later and none was ever reached.
  reached: boolean;
  steps: TrailStep[];
}

export interface TrailFacts {
  bid: BidListItemResponse;
  holder: Holder;
  moment: Moment;
  // Null when not read yet, and when the read failed.
  gates: readonly GateResponse[] | null;
  docs: readonly DocumentResponse[] | null;
  actions: Actions;
  myId: string | null;
  // This tab's files to this bid, while any is on its way.
  sending: { arrived: number; of: number } | null;
  // "An approver or an admin", from the role table; null when not to hand.
  signers: string | null;
  // What the page knows of an open sign-off; null when none is open.
  signOff: SignOffNow | null;
  view?: DateView;
}

const ORDER: readonly StepKey[] = [
  "documents",
  "requirements",
  "compliance",
  "team",
  "pricing",
  "proposal",
  "final_check",
  "sign_off",
];

const GROUPS: readonly { title: string; keys: readonly StepKey[] }[] = [
  { title: "The tender", keys: ["documents", "requirements"] },
  { title: "Our response", keys: ["compliance", "team", "pricing", "proposal"] },
  { title: "Submission", keys: ["final_check", "sign_off"] },
];

const NAME: Readonly<Record<StepKey, string>> = {
  documents: "Documents",
  requirements: "Requirements",
  compliance: "Compliance",
  team: "Team",
  pricing: "Pricing",
  proposal: "Proposal",
  final_check: "Final check",
  sign_off: "Sign-off",
};

// The step inside a sentence: "Open again after compliance."
const AFTER: Readonly<Record<StepKey, string>> = {
  documents: "the documents",
  requirements: "the requirements",
  compliance: "compliance",
  team: "the team",
  pricing: "pricing",
  proposal: "the proposal",
  final_check: "the final check",
  sign_off: "the sign-off",
};

// Each step's page, under /tenders/:id.
export const STEP_PATH: Readonly<Record<StepKey, string>> = {
  documents: "documents",
  requirements: "requirements",
  compliance: "compliance",
  team: "team",
  pricing: "commercial",
  proposal: "proposal",
  final_check: "redteam",
  sign_off: "readiness",
};

const GATE_OF: Readonly<Partial<Record<StepKey, GateType>>> = {
  requirements: "requirement_review",
  compliance: "compliance_review",
  team: "resource_selection",
  pricing: "commercial_approval",
  final_check: "finding_resolution",
  sign_off: "final_readiness",
};

const STEP_OF_GATE: Readonly<Partial<Record<GateType, StepKey>>> = {
  requirement_review: "requirements",
  compliance_review: "compliance",
  resource_selection: "team",
  commercial_approval: "pricing",
  finding_resolution: "final_check",
  final_readiness: "sign_off",
};

// The step each of the run's steps belongs to. The spend cap's has none.
const STEP_OF_RUN: Readonly<Partial<Record<RunStep, StepKey>>> = {
  planning: "requirements",
  extracting_requirements: "requirements",
  awaiting_requirement_review: "requirements",
  running_specialists: "compliance",
  awaiting_compliance_review: "compliance",
  awaiting_resource_selection: "team",
  awaiting_commercial_approval: "pricing",
  drafting: "proposal",
  projecting_graph: "proposal",
  red_teaming: "final_check",
  awaiting_finding_resolution: "final_check",
  generating_readiness: "sign_off",
  awaiting_final_approval: "sign_off",
};

const STEP_OF_SENT_BACK: Readonly<Record<SignOffStep, StepKey>> = {
  requirements: "requirements",
  compliance: "compliance",
  team: "team",
  pricing: "pricing",
  proposal: "proposal",
};

// These sets have no order of their own: each is written by name.
const PAST_DRAFTING: ReadonlySet<RunStep> = new Set([
  "awaiting_final_approval",
  "awaiting_finding_resolution",
  "generating_readiness",
  "red_teaming",
]);

const PAST_FINAL_CHECK: ReadonlySet<RunStep> = new Set([
  "awaiting_final_approval",
  "generating_readiness",
]);

// The three steps the run checks as one, in the order their reviews open.
const CHECKED_AS_ONE: readonly StepKey[] = ["compliance", "team", "pricing"];

// The run's steps that come after that one check.
const PAST_THE_CHECKS: ReadonlySet<RunStep> = new Set([
  "awaiting_commercial_approval",
  "awaiting_compliance_review",
  "awaiting_final_approval",
  "awaiting_finding_resolution",
  "awaiting_resource_selection",
  "drafting",
  "generating_readiness",
  "projecting_graph",
  "red_teaming",
]);

// A run that is over: no review of it will open. A closed bid's steps have
// words of their own (notDoneWords).
const RUN_OVER: ReadonlySet<Holder> = new Set([
  "failed",
  "cancelled",
  "stopped",
  "sent_back",
  "other",
]);

type Gate = GateResponse;
type GateOf<T extends GateType> = Extract<GateResponse, { gate_type: T }>;

const byOpening = (a: Gate, b: Gate) => Date.parse(a.requested_at) - Date.parse(b.requested_at);

// The latest review of one kind: a review sent back is opened again as a new
// one, and the newest is the one that counts.
export function latest<T extends GateType>(gates: readonly Gate[], type: T): GateOf<T> | null {
  return (
    gates
      .filter((gate): gate is GateOf<T> => gate.gate_type === type)
      .sort(byOpening)
      .at(-1) ?? null
  );
}

// The sign-off that sent the bid back to an earlier step, while that redo is
// going: the latest sign-off, when it asked for changes.
interface Redo {
  gate: Gate;
  to: StepKey;
  from: SignOffStep;
  at: number;
}

function redoOf(gates: readonly Gate[]): Redo | null {
  const signOff = latest(gates, "final_readiness");
  if (signOff === null || signOff.status !== "changes_requested") return null;
  const from = signOff.decision_payload?.send_back_to;
  if (typeof from !== "string" || !(from in STEP_OF_SENT_BACK)) return null;
  const at = Date.parse(signOff.decided_at ?? signOff.requested_at);
  return {
    gate: signOff,
    to: STEP_OF_SENT_BACK[from as SignOffStep],
    from: from as SignOffStep,
    at,
  };
}

interface Worked {
  facts: TrailFacts;
  gates: readonly Gate[];
  // False when the reviews could not be read: steps are told from the run's
  // step alone, and say less.
  known: boolean;
  redo: Redo | null;
  now: StepKey | null;
  done: ReadonlySet<StepKey>;
  // Approved once, and open again in this redo.
  openAgain: ReadonlySet<StepKey>;
  // Approved before the sign-off sent the bid back, and not opened again.
  stands: ReadonlySet<StepKey>;
}

function work(facts: TrailFacts): Worked {
  const { bid, holder, moment } = facts;
  const known = facts.gates !== null || bid.run === null;
  const gates = facts.gates ?? [];
  const redo = bid.run !== null && holder !== "signed_off" ? redoOf(gates) : null;
  const step = bid.run?.step ?? null;
  const ran = step === null ? null : (STEP_OF_RUN[step] ?? null);

  const done = new Set<StepKey>();
  const openAgain = new Set<StepKey>();
  const stands = new Set<StepKey>();
  const signedOff = holder === "signed_off" || bid.outcome?.kind === "signed_off";

  // This tab's files on their way are not in the bid's counts yet, so "every
  // file is read" is not yet true of the bid the person is making.
  const { total, parsed } = bid.documents;
  const sending = facts.sending !== null && bid.run === null;
  if (bid.run !== null || (!sending && total > 0 && parsed === total)) done.add("documents");

  // In this pass: not from before the sign-off sent the bid back.
  const thisPass = (value: string | null | undefined) =>
    redo === null || (value != null && Date.parse(value) >= redo.at);

  for (const key of ORDER) {
    const type = GATE_OF[key];
    if (type === undefined) continue;
    if (signedOff) {
      done.add(key);
      continue;
    }
    if (!known) {
      // Without the reviews: what the run's step is past.
      if (ran !== null && ORDER.indexOf(key) < ORDER.indexOf(ran)) done.add(key);
      continue;
    }
    const gate = latest(gates, type);
    if (gate === null || gate.status !== "approved") continue;
    if (redo !== null && !thisPass(gate.requested_at) && redoReopens(redo.from, type)) {
      openAgain.add(key);
      continue;
    }
    done.add(key);
    // "It stands" is said of a step after the one the bid was sent back to:
    // an earlier one was never in question.
    if (
      redo !== null &&
      !thisPass(gate.requested_at) &&
      ORDER.indexOf(key) > ORDER.indexOf(redo.to)
    ) {
      stands.add(key);
    }
  }

  // The final check has a review only when something critical is left. With
  // none, or once a sent-back draft clears them, the run goes straight on to
  // the sign-off: the step is done because the run is past it.
  if (step !== null && PAST_FINAL_CHECK.has(step)) {
    done.add("final_check");
    openAgain.delete("final_check");
  }

  // The proposal has no review of its own: done once the run is past it, and
  // a final check review in this pass means it was drafted and checked.
  const checked = gates.some(
    (gate) => gate.gate_type === "finding_resolution" && thisPass(gate.requested_at),
  );
  const pastDrafting =
    signedOff ||
    (step !== null && PAST_DRAFTING.has(step)) ||
    isRevising(bid) ||
    (bid.phase.number === 3 && redo === null) ||
    checked;
  if (pastDrafting) done.add("proposal");
  else if (redo !== null && ORDER.indexOf(redo.to) <= ORDER.indexOf("proposal")) {
    openAgain.add("proposal");
  }

  // A review that was sent back and is not open again yet: its latest review
  // asked for changes. The sign-off's own is the redo, above.
  const sentBack =
    ORDER.find((key) => {
      const type = GATE_OF[key];
      if (type === undefined || type === "final_readiness") return false;
      const gate = latest(gates, type);
      return (
        gate !== null &&
        gate.status === "changes_requested" &&
        thisPass(gate.decided_at ?? gate.requested_at)
      );
    }) ?? null;

  return { facts, gates, known, redo, done, openAgain, stands, now: nowOf() };

  function firstNotDone(): StepKey | null {
    return ORDER.find((key) => !done.has(key)) ?? null;
  }

  // The step the run's own step is for.
  function where(): StepKey | null {
    if (ran === null) return null;
    // A sent-back review's step, while the run is at it or on its way back to
    // it. Once the run is past it (a sent-back draft with nothing critical
    // left goes on to the sign-off, and that review never opens again), the
    // run's own step is the truth.
    if (sentBack !== null && ORDER.indexOf(ran) <= ORDER.indexOf(sentBack)) return sentBack;
    if (step === "running_specialists" && redo !== null) {
      const again = CHECKED_AS_ONE.find((key) => openAgain.has(key));
      if (again !== undefined) return again;
    }
    return ran;
  }

  function nowOf(): StepKey | null {
    if (holder === "closed" || signedOff) return null;
    if (bid.run === null) return done.has("documents") ? null : "documents";
    if (holder === "cancelled" || holder === "other") return null;
    if (moment.kind === "review") {
      if (moment.gate.gate_type !== "cost_budget") {
        return STEP_OF_GATE[moment.gate.gate_type] ?? firstNotDone();
      }
      return bid.phase.number === 3 ? "final_check" : firstNotDone();
    }
    if (moment.kind === "working" && moment.how === "moving_on") return firstNotDone();
    if (moment.kind === "working" && step === null) return "requirements";
    // Working, or failed, stopped or sent back: where the run is, or ended.
    const at = where();
    // A revision after the final check never reopens an earlier review
    // (routing.py), and a redo's phase follows its step (bid_phase), so a
    // sent-back review and a revision cannot meet here.
    if (isRevising(bid)) return "final_check";
    return at ?? firstNotDone();
  }
}

export function trail(facts: TrailFacts): TrailGroup[] {
  const worked = work(facts);
  const steps = ORDER.map((key) => stepOf(key, worked));
  return GROUPS.map((group) => {
    const own = steps.filter((step) => group.keys.includes(step.key));
    return {
      title: group.title,
      reached: own.some((step) => step.state !== "later" || step.to !== null),
      steps: own,
    };
  });
}

// The reviews that were approved once and are open again after the sign-off
// sent the bid back, and whether each one's step is now or still to come. The
// panel "Where the bid stands" asks this (bidWords.ts), so it says of a review
// what this line says of its step. This tab's files and who may sign off bear
// on other steps' words only.
export function openAgainIn(
  facts: Omit<TrailFacts, "sending" | "signers">,
): ReadonlyMap<GateType, "now" | "later"> {
  const { openAgain, now } = work({ ...facts, sending: null, signers: null });
  const reviews = new Map<GateType, "now" | "later">();
  for (const key of openAgain) {
    const type = GATE_OF[key];
    if (type !== undefined) reviews.set(type, key === now ? "now" : "later");
  }
  return reviews;
}

// The steps that are done, for a closed bid's sentence: what of the bid there
// is to keep (closedWords.ts).
export const doneSteps = (facts: Omit<TrailFacts, "sending" | "signers">): ReadonlySet<StepKey> =>
  work({ ...facts, sending: null, signers: null }).done;

function stepOf(key: StepKey, worked: Worked): TrailStep {
  const { facts, now, done } = worked;
  const { bid, holder } = facts;
  // A step that is now is never also done: its review is open again.
  const state: StepState = now === key ? "now" : done.has(key) ? "done" : "later";
  const ended = holder === "failed" || holder === "stopped" || holder === "sent_back";
  const alarm =
    state === "now" && (ended || (key === "documents" && facts.moment.kind === "file_failed"));
  const words =
    state === "later" && holder === "closed" && key !== "documents"
      ? notDoneWords(key, worked)
      : WORDS[key](state, worked);
  return { key, name: NAME[key], state, alarm, words, to: linkOf(key, state, worked, bid.id) };
}

// A step's name is a link once its page has something to show: Documents
// always, and each later step from the moment it is now. A step the run has
// not reached is plain text. Three kinds of step are later and still have a
// page worth opening, so they keep their link: one that was done once and is
// open again; one that has had a review in this run, whatever came of it (the
// sign-off that sent the bid back); and the team and pricing once the run has
// checked them with compliance, which is how the approved look draws them
// while the compliance review is open. Pricing is never a link for a role
// that may not see pricing.
function linkOf(key: StepKey, state: StepState, worked: Worked, bidId: string): string | null {
  if (key === "pricing" && !worked.facts.actions.has("view_pricing")) return null;
  const type = GATE_OF[key];
  const reviewed = type !== undefined && latest(worked.gates, type) !== null;
  const checked = (key === "team" || key === "pricing") && specialistsRan(worked);
  const shown =
    key === "documents" || state !== "later" || worked.openAgain.has(key) || reviewed || checked;
  return shown ? `/tenders/${bidId}/${STEP_PATH[key]}` : null;
}

// Compliance, the team and pricing are checked in one step: once a compliance
// review exists, the answers are there, the team is proposed and pricing is
// checked. With the reviews not read, the run's own step says as much once it
// is past that check. The page asks this too, for the map's second line.
export function checkedOnce(bid: BidListItemResponse, gates: readonly Gate[] | null): boolean {
  if (gates !== null && latest(gates, "compliance_review") !== null) return true;
  const step = bid.run?.step ?? null;
  return step !== null && PAST_THE_CHECKS.has(step);
}

const specialistsRan = (worked: Worked) => checkedOnce(worked.facts.bid, worked.gates);

const runOver = (worked: Worked) => RUN_OVER.has(worked.facts.holder);

// ---------------------------------------------------------------- the words

type WordsOf = (state: StepState, worked: Worked) => string;

function view(worked: Worked): DateView {
  return worked.facts.view ?? {};
}

const at = (value: string | null | undefined, worked: Worked) =>
  formatWhen(value, "at", view(worked));

// "With Meera Iyer or Dev Kapoor since 10:12 today."
function withThem(gate: NonNullable<BidListItemResponse["open_gate"]>, worked: Worked): string {
  if (gate.deciders.length === 0) return "Nobody here can decide it yet.";
  const since = formatWhen(gate.requested_at, "since", view(worked));
  return `With ${nameDeciders(gate.deciders, worked.facts.myId)} since ${since}.`;
}

// "You confirmed them on 19 Dec.", "Asha Rao confirmed them on 19 Dec."
function whoDid(gate: Gate, did: string, worked: Worked): string {
  const when = at(gate.decided_at, worked);
  if (gate.decided_by !== null && gate.decided_by === worked.facts.myId) {
    return `You ${did} ${when}.`;
  }
  if (gate.decided_by_name) return `${gate.decided_by_name} ${did} ${when}.`;
  return `${capital(did)} ${when}.`;
}

// The open review of this step, when it is the one that is open.
function openHere(key: StepKey, worked: Worked) {
  const open = worked.facts.bid.open_gate;
  return open !== null && STEP_OF_GATE[open.gate_type] === key ? open : null;
}

// The counts of a review as they are now: the reviews read serves them for a
// pending review; the bid's own are from when the review opened.
// The sign-off is not here: it has no live counts, and its two reads carry
// different summaries.
interface Counts {
  requirement_review: RequirementReviewSummary;
  compliance_review: ComplianceReviewSummary;
  resource_selection: ResourceSelectionSummary;
  commercial_approval: CommercialApprovalSummary;
  finding_resolution: FindingResolutionSummary;
  cost_budget: CostBudgetSummary;
}

export function liveSummary<T extends keyof Counts>(
  type: T,
  gates: readonly Gate[],
  open: BidListItemResponse["open_gate"],
): Counts[T] | null {
  const gate: Gate | null = latest(gates, type);
  if (gate === null) {
    return open !== null && open.gate_type === type ? (open.summary as unknown as Counts[T]) : null;
  }
  const now = (gate as { live_summary?: unknown }).live_summary ?? gate.summary;
  return now as Counts[T];
}

const liveOf = <T extends keyof Counts>(type: T, worked: Worked) =>
  liveSummary(type, worked.gates, worked.facts.bid.open_gate);

// The answers that still need somebody, by whose they are: this person's own, and
// those that are closed to them because TenderOS read a money paper for them
// (compliance/closedAnswers.ts), which wait for a colleague. Null when nobody has
// counted them.
//
// The second number is always of this moment, and before the reviews are read the
// first can be from when the review opened: so it is never more than there are.
export function whoseAnswers(
  gates: readonly Gate[],
  open: BidListItemResponse["open_gate"],
): { mine: number; others: number } | null {
  const now = liveSummary("compliance_review", gates, open);
  const left = now?.needs_judgement_count ?? null;
  if (left === null) return null;
  const live = latest(gates, "compliance_review")?.live_summary;
  const closed = live ?? (open?.gate_type === "compliance_review" ? open : null);
  const others = Math.min(left, closed?.closed_needs_judgement_count ?? 0);
  return { mine: left - others, others };
}

// The met answers that need nobody. Beside "9 to judge" it is this number that
// adds up, since a met answer opened again, or given for older words, is among
// the nine. Null when it is not known, and when every met answer needs a
// person: "0 met" would say that none is.
export function metForNobody(now: ComplianceReviewSummary): number | null {
  if (!now.status_counts) return null;
  const met = now.status_counts.fully_compliant ?? 0;
  const again = now.met_needs_judgement_count ?? 0;
  return again > 0 && again >= met ? null : met - again;
}

// What every "now" step says first when the run is not at a review.
function beforeReview(key: StepKey, worked: Worked): string | null {
  const { facts, redo } = worked;
  const { bid, holder, moment } = facts;
  const ended = bid.run?.completed_at ?? bid.outcome?.decided_at ?? null;
  if (holder === "failed") return `Stopped here ${at(ended, worked)}.`;
  if (holder === "stopped") {
    const by = bid.outcome?.decided_by_name;
    const when = at(bid.outcome?.decided_at ?? ended, worked);
    return by ? `Stopped here by ${by} ${when}.` : `Stopped here ${when}.`;
  }
  if (holder === "sent_back") {
    const by = bid.outcome?.decided_by_name;
    const when = at(bid.outcome?.decided_at ?? ended, worked);
    return by ? `${by} asked for changes here ${when}.` : `Changes were asked for here ${when}.`;
  }
  if (moment.kind === "review" && moment.gate.gate_type === "cost_budget") {
    return "Paused until the spend is approved.";
  }
  if (moment.kind !== "working") return null;
  if (moment.how === "moving_on") return "Starting now.";
  if (moment.slow !== null) {
    return moment.slow.why === "provider" ? "Waiting on the AI provider." : "Trying a step again.";
  }
  // This step's own review was sent back, and it is being done again. Said
  // before the sign-off's send-back: inside a redo, a review sent back again
  // is the nearer reason. Not for the sign-off, whose own send-back is the
  // redo.
  const type = GATE_OF[key];
  const own = type === undefined || type === "final_readiness" ? null : latest(worked.gates, type);
  if (own !== null && own.status === "changes_requested") {
    const by = own.decided_by_name;
    const when = at(own.decided_at, worked);
    return `Sent back${by ? ` by ${by}` : ""} ${when}. Being done again now.`;
  }
  // The sign-off sent the bid back to this step.
  if (redo !== null && redo.to === key) {
    return `${sentBackFromSignOff(redo, worked)} Being done again now.`;
  }
  return null;
}

// What the page's sentence starts with while a sign-off redo is going: "Meera
// Iyer sent this bid back from the sign-off to compliance on 5 Jan." Null when
// no redo is going, and when the reviews are not read.
export function redoSentence(
  bid: BidListItemResponse,
  holder: Holder,
  gates: readonly GateResponse[] | null,
  view: DateView = {},
): string | null {
  if (gates === null || bid.run === null || holder === "signed_off") return null;
  const redo = redoOf(gates);
  if (redo === null) return null;
  const when = formatWhen(redo.gate.decided_at, "at", view);
  const who = redo.gate.decided_by_name;
  return who
    ? `${who} sent this bid back from the sign-off to ${AFTER[redo.to]} ${when}.`
    : `This bid was sent back from the sign-off to ${AFTER[redo.to]} ${when}.`;
}

function sentBackFromSignOff(redo: Redo, worked: Worked): string {
  const by = redo.gate.decided_by_name;
  return `Sent back from the sign-off${by ? ` by ${by}` : ""} ${at(redo.gate.decided_at, worked)}.`;
}

// After a review's usual words, when it was sent back before.
function sentBackBefore(key: StepKey, worked: Worked): string {
  const open = openHere(key, worked);
  if (open === null) return "";
  const type = GATE_OF[key];
  // How often THIS review was sent back: its own earlier reviews that asked
  // for changes. The api's send_back_number on a review counts the run's
  // send-backs, whichever review each was of, so it cannot be used here.
  const own = worked.gates.filter(
    (gate) => gate.gate_type === type && gate.status === "changes_requested",
  );
  // The sign-off sent the bid back to this step, and nobody has sent this
  // review back since: that is the nearer reason it is open again.
  const redo = worked.redo;
  if (redo !== null && redo.to === key) {
    const since = own.filter((gate) => Date.parse(gate.decided_at ?? gate.requested_at) >= redo.at);
    if (since.length === 0) return ` ${sentBackFromSignOff(redo, worked)}`;
  }
  const times = own.length;
  if (times === 0) return "";
  const often = times === 1 ? "once" : times === 2 ? "twice" : `${times} times`;
  return ` Sent back ${often} before.`;
}

// A later step in a redo: done once, and open again.
function openAgainWords(key: StepKey, worked: Worked): string | null {
  if (!worked.openAgain.has(key)) return null;
  const type = GATE_OF[key];
  const gate = type === undefined ? null : latest(worked.gates, type);
  const once =
    gate?.decided_at != null ? `Done once, ${at(gate.decided_at, worked)}.` : "Done once.";
  const earlier = ORDER.slice(0, ORDER.indexOf(key))
    .reverse()
    .find((one) => !worked.done.has(one));
  return earlier === undefined ? once : `${once} Open again after ${AFTER[earlier]}.`;
}

const stands = (key: StepKey, worked: Worked) => (worked.stands.has(key) ? " It stands." : "");

// A step a closed bid never finished. On an open bid a later step says what
// will happen; nothing will on a closed one, so it says how far this step got.
function notDoneWords(key: Exclude<StepKey, "documents">, worked: Worked): string {
  const type = GATE_OF[key];
  const own = type === undefined ? null : latest(worked.gates, type);
  if (worked.openAgain.has(key)) {
    if (own?.decided_at != null) return `Done once, ${at(own.decided_at, worked)}.`;
    return key === "proposal" ? "Drafted once." : "Done once.";
  }
  const checked = specialistsRan(worked);
  switch (key) {
    case "requirements":
      return "Not confirmed.";
    case "compliance":
      return checked ? "Checked, not confirmed." : "Not checked.";
    case "team":
      return checked ? "Proposed, not confirmed." : "Not filled.";
    case "pricing":
      return checked ? "Checked, not approved." : "Not decided.";
    case "proposal":
      return "Not written.";
    case "final_check": {
      // It had its review, or its first pass sent the draft back to be revised.
      const passed = own !== null || (worked.facts.bid.run?.revision_count ?? 0) > 0;
      return passed ? "Checked, not settled." : "Not checked.";
    }
    case "sign_off":
      return worked.redo === null
        ? "Not signed off."
        : `${sentBackFromSignOff(worked.redo, worked)} Not signed off.`;
  }
}

const WORDS: Readonly<Record<StepKey, WordsOf>> = {
  documents(state, worked) {
    const { bid, docs, sending, moment } = worked.facts;
    const { total, parsed, failed } = bid.documents;
    if (state === "done" || (bid.run !== null && failed === 0 && parsed === total)) {
      return readWords(parsed, docs);
    }
    if (sending !== null) return `${sending.arrived} of ${sending.of} in.`;
    if (total === 0) return "None yet.";
    const read = `${parsed} of ${total} read.`;
    if (failed === 0) return read;
    const which = failed === 1 ? "One" : capital(countWord(failed));
    if (moment.kind === "file_failed" && moment.mine) {
      return `${read} ${which} ${failed === 1 ? "needs" : "need"} you.`;
    }
    return `${read} ${which} could not be read.`;
  },

  requirements(state, worked) {
    const { actions } = worked.facts;
    const summary = liveOf("requirement_review", worked);
    const found =
      summary === null
        ? null
        : `${summary.requirement_count} found, ${summary.mandatory_count} of them mandatory.`;
    if (state === "later") {
      return (
        openAgainWords("requirements", worked) ??
        (actions.has("review_requirements")
          ? "You confirm what TenderOS finds."
          : "A person confirms what TenderOS finds.")
      );
    }
    if (state === "done") {
      const gate = latest(worked.gates, "requirement_review");
      if (gate === null) return "Confirmed.";
      return `${found} ${whoDid(gate, "confirmed them", worked)}${stands("requirements", worked)}`;
    }
    const open = openHere("requirements", worked);
    if (open !== null) {
      const who = open.can_decide ? "Waiting for you." : withThem(open, worked);
      return `${found ?? ""} ${who}${sentBackBefore("requirements", worked)}`.trim();
    }
    const first = beforeReview("requirements", worked);
    if (first !== null) return first;
    const step = worked.facts.bid.run?.step ?? null;
    if (step !== "extracting_requirements") return "Starting now.";
    return actions.has("review_requirements")
      ? "Being taken out now. Yours to confirm next."
      : "Being taken out now.";
  },

  compliance(state, worked) {
    const summary = liveOf("compliance_review", worked);
    const met = summary === null ? null : metForNobody(summary);
    if (state === "later") {
      return openAgainWords("compliance", worked) ?? "Each one answered, with its proof.";
    }
    if (state === "done") {
      const gate = latest(worked.gates, "compliance_review");
      if (gate === null) return "Confirmed.";
      const opened = gate.summary.status_counts?.fully_compliant;
      const then = opened === undefined ? "" : ` ${opened} were met when the review opened.`;
      return `${whoDid(gate, "confirmed the answers", worked)}${then}${stands("compliance", worked)}`;
    }
    const open = openHere("compliance", worked);
    if (open !== null) {
      const left = summary?.needs_judgement_count ?? null;
      const again = sentBackBefore("compliance", worked);
      if (open.can_decide) {
        const waiting =
          left === null
            ? "Waiting for you."
            : left === 0
              ? "Ready for you to confirm."
              : whomTheyWaitFor(whoseAnswers(worked.gates, open)!);
        return `${met === null ? "" : `${met} met. `}${waiting}${again}`;
      }
      const counts =
        met === null ? "" : left === null ? `${met} met. ` : `${met} met, ${left} to judge. `;
      return `${counts}${withThem(open, worked)}${again}`;
    }
    const first = beforeReview("compliance", worked);
    if (first !== null) return first;
    // "With the team and pricing" is true of the first pass only: a pass
    // that runs again is for the reviews it opens again.
    return latest(worked.gates, "compliance_review") === null
      ? "Being checked now, with the team and pricing."
      : "Being checked again now.";
  },

  team(state, worked) {
    const summary = liveOf("resource_selection", worked);
    if (state === "later") {
      const again = openAgainWords("team", worked);
      if (again !== null) return again;
      if (!specialistsRan(worked)) return "People from Talent, matched to each role.";
      // A run that is over opens no review.
      return runOver(worked) ? "Proposed." : "Proposed. Its review opens after compliance.";
    }
    if (state === "done") {
      const gate = latest(worked.gates, "resource_selection");
      if (gate === null) return "Confirmed.";
      const roles = plural(gate.summary.role_count, "role", "roles");
      return `${roles}. ${whoDid(gate, "confirmed the team", worked)}${stands("team", worked)}`;
    }
    const open = openHere("team", worked);
    if (open !== null) {
      const again = sentBackBefore("team", worked);
      const who = open.can_decide ? "Waiting for you." : withThem(open, worked);
      if (summary === null) return `${who}${again}`;
      const roles = plural(summary.role_count, "role", "roles");
      const empty = summary.unselected_role_count;
      const nobody =
        empty === null || empty === undefined
          ? ""
          : empty === 0
            ? ", each with somebody"
            : `, ${empty} with nobody yet`;
      return `${roles}${nobody}. ${who}${again}`;
    }
    return beforeReview("team", worked) ?? "Being matched now.";
  },

  pricing(state, worked) {
    const sees = worked.facts.actions.has("view_pricing");
    if (state === "later") {
      const again = openAgainWords("pricing", worked);
      if (again !== null) return again;
      if (!specialistsRan(worked)) return "Your workbook, checked for mistakes.";
      return runOver(worked) ? "Checked." : "Checked. Its review opens after the team.";
    }
    if (state === "done") {
      const gate = latest(worked.gates, "commercial_approval");
      if (gate === null) return "Approved.";
      const mine = gate.decided_by !== null && gate.decided_by === worked.facts.myId;
      const when = at(gate.decided_at, worked);
      const who = mine
        ? `You approved it ${when}.`
        : gate.decided_by_name
          ? `Approved by ${gate.decided_by_name} ${when}.`
          : `Approved ${when}.`;
      return `${who}${stands("pricing", worked)}`;
    }
    const open = openHere("pricing", worked);
    if (open !== null) {
      // No count for a role that may not see pricing.
      if (!sees) return "Waiting for a decision.";
      const summary = liveOf("commercial_approval", worked);
      const again = sentBackBefore("pricing", worked);
      const who = open.can_decide ? "Waiting for you." : withThem(open, worked);
      if (summary === null) return `${who}${again}`;
      const findings = plural(summary.finding_count, "finding", "findings");
      const critical = summary.finding_count === 0 ? "" : `, ${summary.critical_count} critical`;
      return `${findings}${critical}. ${who}${again}`;
    }
    return beforeReview("pricing", worked) ?? "Being checked now.";
  },

  proposal(state, worked) {
    if (state === "done") return "Drafted.";
    if (state === "later") {
      if (!worked.openAgain.has("proposal")) return "Written once pricing is approved.";
      // The same form as a review that is open again. It has no day: the
      // proposal has no review of its own to take one from.
      const earlier = ORDER.slice(0, ORDER.indexOf("proposal"))
        .reverse()
        .find((one) => !worked.done.has(one));
      return earlier === undefined
        ? "Drafted once. Written again in this pass."
        : `Drafted once. Written again after ${AFTER[earlier]}.`;
    }
    const first = beforeReview("proposal", worked);
    if (first !== null) return first;
    return worked.facts.bid.run?.step === "projecting_graph"
      ? "Drafted. Its evidence is being linked."
      : "Being drafted now.";
  },

  final_check(state, worked) {
    const run = worked.facts.bid.run;
    if (state === "later") {
      return (
        openAgainWords("final_check", worked) ??
        "TenderOS checks its own draft and fixes what it can."
      );
    }
    if (state === "done") {
      const { redo } = worked;
      // The sign-off's own count, once this pass has a sign-off: one that
      // sent the bid back counted the draft before it was done again.
      const signOff = latest(worked.gates, "final_readiness");
      const { left, asOpened } =
        signOff === null || signOff.status === "changes_requested"
          ? { left: null, asOpened: false }
          : findingsAtSignOff(signOff, worked.facts.signOff);
      if (left !== null) {
        const words =
          left === 0
            ? "Nothing critical or major left open"
            : `${plural(left, "critical or major finding", "critical or major findings")} left open`;
        return `${words}${asOpened ? " when the sign-off opened" : ""}.`;
      }
      // A person reviewed it in this pass. With no such review the run went
      // on by itself, which it does only when nothing critical is left open.
      const own = latest(worked.gates, "finding_resolution");
      const gate =
        own !== null &&
        own.status === "approved" &&
        (redo === null || Date.parse(own.requested_at) >= redo.at)
          ? own
          : null;
      // At an open sign-off the bid may have changed since: no such claim.
      if (gate === null) {
        return worked.known && !asOpened ? "Checked. Nothing critical left open." : "Checked.";
      }
      const mine = gate.decided_by !== null && gate.decided_by === worked.facts.myId;
      const when = at(gate.decided_at, worked);
      if (mine) return `You reviewed it ${when}.`;
      return gate.decided_by_name
        ? `Reviewed by ${gate.decided_by_name} ${when}.`
        : `Reviewed ${when}.`;
    }
    const open = openHere("final_check", worked);
    if (open !== null) {
      const summary = liveOf("finding_resolution", worked);
      const again = sentBackBefore("final_check", worked);
      const who = open.can_decide ? "Waiting for you." : withThem(open, worked);
      if (summary === null) return `${who}${again}`;
      const all = plural(summary.open_finding_count, "open finding", "open findings");
      const serious =
        summary.open_finding_count === 0 ? "" : `, ${summary.critical_count} critical or major`;
      return `${all}${serious}. ${who}${again}`;
    }
    const revision =
      run === null || run.revision_count < 1
        ? null
        : `${run.revision_count} of ${run.max_revisions}`;
    // A send-back, a wait or a stop is said before the revision: each is the
    // nearer fact.
    const first = beforeReview("final_check", worked);
    if (first !== null) return first;
    if (worked.facts.moment.kind === "working" && worked.facts.moment.how === "revising") {
      return revision === null
        ? "Being revised after the final check."
        : `Being revised after the final check. Revision ${revision}.`;
    }
    return revision === null
      ? "Being checked now."
      : `Being checked again, after revision ${revision}.`;
  },

  sign_off(state, worked) {
    const { facts, redo } = worked;
    if (state === "later") {
      if (redo !== null) {
        const earlier = ORDER.slice(0, -1)
          .reverse()
          .find((one) => !worked.done.has(one));
        const again = earlier === undefined ? "" : ` Open again after ${AFTER[earlier]}.`;
        return `${sentBackFromSignOff(redo, worked)}${again}`;
      }
      return facts.signers === null
        ? "A person has the last word."
        : `${facts.signers} has the last word.`;
    }
    if (state === "done") {
      const gate = latest(worked.gates, "final_readiness");
      const by = gate?.decided_by_name ?? facts.bid.outcome?.decided_by_name ?? null;
      const when = gate?.decided_at ?? facts.bid.outcome?.decided_at ?? null;
      if (when === null) return by === null ? "Signed off." : `${by}.`;
      const day = dayAndTime(when, worked);
      return by === null ? `Signed off ${day}.` : `${by}, ${day}.`;
    }
    const open = openHere("sign_off", worked);
    if (open !== null) {
      const again = sentBackBefore("sign_off", worked);
      if (!open.can_decide) return `${withThem(open, worked)}${again}`;
      return `${blockersNow(facts.signOff)}Waiting for you.${again}`;
    }
    const first = beforeReview("sign_off", worked);
    if (first !== null) return first;
    return redo === null ? "Being prepared now." : "Being prepared again now.";
  },
};

// "Four are waiting for you.", "Two are waiting for you, and two for somebody else."
function whomTheyWaitFor({ mine, others }: { mine: number; others: number }): string {
  const waiting = (count: number) =>
    `${capital(countWord(count))} ${count === 1 ? "is" : "are"} waiting for`;
  if (others === 0) return `${waiting(mine)} you.`;
  if (mine === 0) return `${waiting(others)} somebody else.`;
  return `${waiting(mine)} you, and ${countWord(others)} for somebody else.`;
}

// Before "Waiting for you.", at a sign-off that is this person's.
function blockersNow(signOff: SignOffNow | null): string {
  switch (signOff?.kind) {
    case "current": {
      const count = signOff.blockers.length;
      return count === 0 ? "" : `${plural(count, "blocker", "blockers")}. `;
    }
    case "changed":
      return "The bid has changed. ";
    case "opened":
      return signOff.blocked === 0
        ? ""
        : `${plural(signOff.blocked, "blocker", "blockers")} when it opened. `;
    default:
      return "";
  }
}

// How many critical or major findings the sign-off has open; null when that is
// not known. A sign-off that was decided keeps its own count. An open one's is
// the page's one answer, and `asOpened` when that is from before a change.
function findingsAtSignOff(
  signOff: GateOf<"final_readiness">,
  now: SignOffNow | null,
): { left: number | null; asOpened: boolean } {
  const own = signOff.summary.counts?.critical_major_redteam_findings ?? null;
  if (signOff.status !== "pending") return { left: own, asOpened: false };
  if (now?.kind === "current") {
    return { left: now.counts.critical_major_redteam_findings, asOpened: false };
  }
  return { left: now?.kind === "opened" ? own : null, asOpened: true };
}

// "5 Jan at 16:20", or "today at 16:20".
function dayAndTime(value: string, worked: Worked): string {
  const when = formatWhen(value, "since", view(worked));
  if (when.endsWith(" today")) return `today at ${when.slice(0, -" today".length)}`;
  return `${formatDayOf(value, view(worked))} at ${formatClock(value, view(worked))}`;
}

// "6 read, 312 pages and 4 sheets." A file with no count is left out of the
// pages; with none counted at all the words stop at "6 read."
function readWords(parsed: number, docs: readonly DocumentResponse[] | null): string {
  const read = (docs ?? []).filter((doc) => doc.parse_status === "parsed");
  const pages = read.reduce((sum, doc) => sum + (doc.page_count ?? 0), 0);
  const sheets = read.reduce((sum, doc) => sum + (doc.sheet_count ?? 0), 0);
  const counted = read.every(
    (doc) =>
      (doc.page_count !== null && doc.page_count !== undefined) ||
      (doc.sheet_count !== null && doc.sheet_count !== undefined),
  );
  const count = docs === null ? parsed : read.length;
  if (docs === null || !counted || pages + sheets === 0) return `${count} read.`;
  const parts = [
    pages > 0 ? plural(pages, "page", "pages") : null,
    sheets > 0 ? plural(sheets, "sheet", "sheets") : null,
  ].filter((part) => part !== null);
  return `${count} read, ${parts.join(" and ")}.`;
}
