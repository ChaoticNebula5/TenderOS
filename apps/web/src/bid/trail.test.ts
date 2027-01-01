import { describe, expect, it } from "vitest";
import type {
  BidListItemResponse,
  BidOpenGate,
  BidPhase,
  BidRunSummary,
  DocumentResponse,
  GateDecider,
  GateResponse,
  GateType,
  PermissionAction,
  RunStep,
  SignOffStep,
  WorkflowTaskResponse,
} from "../api/client";
import type { Actions } from "../home/bidState";
import { bid, can, complianceGate, DECIDER, outcome, requirementGate, run } from "../home/testBids";
import { bidMoment } from "./bidMoment";
import { REDO_ALWAYS_REOPENS, REDO_REOPENS, redoReopens } from "./redoReopens";
import type { SignOffNow } from "./signOffNow";
import { NO_COUNTS, blockers, unchanged } from "./testSignOff";
import {
  checkedOnce,
  latest,
  liveSummary,
  redoSentence,
  STEP_PATH,
  trail,
  whoseAnswers,
} from "./trail";
import type { StepKey, StepState, TrailFacts, TrailStep } from "./trail";

// The bid, start to finish: the eight steps in their three groups, each one
// before, now and after with the words it has then, and what a send-back does
// to the line. Every time is read at noon in India on 18 Dec 2026.

const NOW = new Date("2026-12-18T06:30:00Z");
const VIEW = { now: NOW, viewerZone: "Asia/Kolkata" };

// 10:12 and 02:14 in India on that day.
const AT_1012 = "2026-12-18T04:42:00Z";
const AT_0214 = "2026-12-17T20:44:00Z";
// A day of December 2026, at noon in India unless a test gives the UTC time.
const on = (day: number, utc = "06:30") => `2026-12-${String(day).padStart(2, "0")}T${utc}:00Z`;

const ME: GateDecider = { user_id: "me-1", display_name: "Pat Person", role: "bid_manager" };
const ASHA: GateDecider = { user_id: "u3", display_name: "Asha Rao", role: "bid_manager" };
const VIKRAM: GateDecider = {
  user_id: "u4",
  display_name: "Vikram Menon",
  role: "commercial_reviewer",
};
const DEV: GateDecider = { user_id: "u5", display_name: "Dev Kapoor", role: "admin" };
// DECIDER, from testBids, is Meera Iyer.

const acts = (...names: PermissionAction[]): Actions => new Set(names);
const EVERY = acts("create_bid", "upload_client_docs", "review_requirements", "view_pricing");
const NO_PRICING = acts("create_bid", "upload_client_docs", "review_requirements");
const SIGNERS = "An approver or an admin";

// ------------------------------------------------------------- the reviews

type GateOf<T extends GateType> = Extract<GateResponse, { gate_type: T }>;
// What every review carries, whatever its kind.
type GateFields = Omit<GateResponse, "gate_type" | "summary" | "live_summary">;
interface Counts<T extends GateType> {
  summary?: GateOf<T>["summary"];
  live_summary?: GateOf<T>["summary"] | null;
}

// The numbers these tests use: 38 found and 24 mandatory, 34 met and 4 to judge,
// 9 roles and 2 with nobody, 2 findings and 1 critical, 3 open findings.
const SUMMARY: { [T in GateType]: GateOf<T>["summary"] } = {
  requirement_review: {
    requirement_count: 38,
    mandatory_count: 24,
    unverified_mandatory_count: 0,
    submission_item_count: 6,
    clarification_count: 0,
  },
  compliance_review: {
    compliance_entry_count: 40,
    pending_count: 0,
    high_risk_count: 0,
    status_counts: { fully_compliant: 34, partially_compliant: 6 },
    needs_judgement_count: 4,
  },
  resource_selection: {
    role_count: 9,
    candidate_count: 20,
    unselected_count: 5,
    unselected_role_count: 2,
  },
  commercial_approval: { finding_count: 2, pending_count: 2, critical_count: 1 },
  finding_resolution: { open_finding_count: 3, critical_count: 1 },
  cost_budget: { accumulated_cost_usd: 12, budget_usd: 10, overage_usd: 2 },
  final_readiness: { ready: true, blockers: [], counts: null, degraded_stages: [] },
};

// The compliance counts as they are now: so many need a person, and so many of those
// are closed to whoever reads the page.
const liveAnswers = (needs: number, closed: number) => ({
  ...SUMMARY.compliance_review,
  needs_judgement_count: needs,
  closed_needs_judgement_count: closed,
});

// A review as the reviews read serves it: approved by Asha Rao on 9 Dec unless
// a test says otherwise.
function gate<T extends GateType>(
  type: T,
  fields: Partial<GateFields> = {},
  counts: Counts<T> = {},
): GateOf<T> {
  const made = {
    gate_id: `gate-${type}`,
    workflow_run_id: "run-1",
    gate_type: type,
    status: "approved",
    targets: [],
    allowed_decisions: [],
    decision_payload: null,
    decided_by: ASHA.user_id,
    decided_by_name: ASHA.display_name,
    requested_at: on(9, "03:30"),
    decided_at: on(9),
    summary: SUMMARY[type],
    ...fields,
    ...counts,
  };
  return made as unknown as GateOf<T>;
}

// Opened at 09:00 and decided at noon, in India, on one day.
const decidedOn = (day: number, by: GateDecider | null) => ({
  requested_at: on(day, "03:30"),
  decided_at: on(day),
  decided_by: by?.user_id ?? null,
  decided_by_name: by?.display_name ?? null,
});

const approved = <T extends GateType>(type: T, day: number, by: GateDecider | null = ASHA) =>
  gate(type, decidedOn(day, by));

const sentBack = <T extends GateType>(type: T, day: number, by: GateDecider | null = VIKRAM) =>
  gate(type, { status: "changes_requested", ...decidedOn(day, by) });

// A review that is open, since 10:12 today.
const pending = <T extends GateType>(
  type: T,
  fields: Partial<GateFields> = {},
  counts: Counts<T> = {},
) =>
  gate(
    type,
    {
      status: "pending",
      requested_at: AT_1012,
      decided_at: null,
      decided_by: null,
      decided_by_name: null,
      ...fields,
    },
    counts,
  );

// The five reviews before the sign-off, each approved on its own day.
const REQUIREMENTS = approved("requirement_review", 9);
const COMPLIANCE = approved("compliance_review", 11);
const TEAM = approved("resource_selection", 12);
const PRICING = approved("commercial_approval", 14, VIKRAM);
const FINAL_CHECK = approved("finding_resolution", 15);
const HISTORY: readonly GateResponse[] = [REQUIREMENTS, COMPLIANCE, TEAM, PRICING, FINAL_CHECK];

// The sign-off, sent back to a step by Meera Iyer on 16 Dec.
const signOffSentBack = (to: SignOffStep, by: GateDecider | null = DECIDER) =>
  gate("final_readiness", {
    status: "changes_requested",
    ...decidedOn(16, by),
    decision_payload: { send_back_to: to },
  });

// The sign-off's stored counts, with this many critical or major findings.
const signOffCounts = (findings: number): Counts<"final_readiness"> => ({
  summary: {
    ready: true,
    blockers: [],
    counts: { critical_major_redteam_findings: findings },
    degraded_stages: [],
  },
});

// The bid's own open review, for the kinds testBids has no builder for.
type OtherType = Exclude<GateType, "requirement_review" | "compliance_review">;
type OpenOf<T extends GateType> = Extract<BidOpenGate, { gate_type: T }>;
type OpenFields = Pick<BidOpenGate, "gate_id" | "requested_at" | "deciders" | "can_decide">;

const OPEN_SUMMARY: { [T in OtherType]: OpenOf<T>["summary"] } = {
  resource_selection: SUMMARY.resource_selection,
  commercial_approval: SUMMARY.commercial_approval,
  finding_resolution: SUMMARY.finding_resolution,
  cost_budget: SUMMARY.cost_budget,
  final_readiness: { ready: true, blocker_count: 0, counts: null },
};

function open<T extends OtherType>(
  type: T,
  fields: Partial<OpenFields> = {},
  summary?: OpenOf<T>["summary"],
): OpenOf<T> {
  const made = {
    gate_id: `gate-${type}`,
    gate_type: type,
    requested_at: AT_1012,
    deciders: [ASHA],
    can_decide: true,
    summary: summary ?? OPEN_SUMMARY[type],
    ...fields,
  };
  return made as unknown as OpenOf<T>;
}

const requirementsOpen = (fields: Partial<OpenFields> = {}) =>
  requirementGate({
    requested_at: AT_1012,
    deciders: [ASHA],
    summary: SUMMARY.requirement_review,
    ...fields,
  });

const complianceOpen = (fields: Partial<OpenOf<"compliance_review">> = {}) =>
  complianceGate(null, {
    requested_at: AT_1012,
    deciders: [ASHA],
    summary: SUMMARY.compliance_review,
    ...fields,
  });

// The review is for these people, and not for the person reading.
const theirs = (...deciders: GateDecider[]): Partial<OpenFields> => ({
  can_decide: false,
  deciders,
});

// ---------------------------------------------------------------- the bids

const READ = { total: 3, parsed: 3, failed: 0 };
const SIX = { total: 6, parsed: 6, failed: 0 };
type PhaseNumber = 1 | 2 | 3;
const PHASE: Readonly<Record<PhaseNumber, BidPhase>> = {
  1: { number: 1, label: "The tender" },
  2: { number: 2, label: "Our response" },
  3: { number: 3, label: "Submission" },
};

// TenderOS has the bid, at this step.
const working = (step: RunStep | null, phase: PhaseNumber, more: Partial<BidRunSummary> = {}) =>
  bid({ documents: READ, phase: PHASE[phase], run: run({ step, ...more }) });

// A review is open, and the run waits at its step.
const waiting = (
  openGate: BidOpenGate,
  step: RunStep,
  phase: PhaseNumber,
  more: Partial<BidRunSummary> = {},
) =>
  bid({
    documents: READ,
    phase: PHASE[phase],
    run: run({ status: "waiting_for_human", step, ...more }),
    open_gate: openGate,
  });

// The run failed at this step, at 02:14 today unless a test says when.
const failed = (step: RunStep, phase: PhaseNumber, at = AT_0214) =>
  bid({
    documents: READ,
    phase: PHASE[phase],
    run: run({ status: "failed", step, completed_at: at }),
    outcome: outcome("failed", { decided_at: at }),
  });

// Signed off by Meera Iyer on 16 Dec at 16:20, with the reviews behind it.
const SIGNED_AT = on(16, "10:50");
const signedOff = () =>
  bid({
    documents: READ,
    phase: PHASE[3],
    run: run({ status: "completed", step: "awaiting_final_approval", completed_at: SIGNED_AT }),
    outcome: outcome("signed_off", {
      gate_type: "final_readiness",
      decided_by: DECIDER.user_id,
      decided_by_name: DECIDER.display_name,
      decided_at: SIGNED_AT,
    }),
  });
const SIGN_OFF = gate("final_readiness", { ...decidedOn(16, DECIDER), decided_at: SIGNED_AT });

// The step the api gives a run when the sign-off sends it back
// (orchestration/gates.py, SIGN_OFF_REDO_STATUS), and the phase of that step.
const SIGN_OFF_STEPS: readonly SignOffStep[] = [
  "requirements",
  "compliance",
  "team",
  "pricing",
  "proposal",
];
const REDO_RUN: Readonly<Record<SignOffStep, [RunStep, PhaseNumber]>> = {
  requirements: ["extracting_requirements", 1],
  compliance: ["running_specialists", 2],
  team: ["running_specialists", 2],
  pricing: ["running_specialists", 2],
  proposal: ["drafting", 2],
};
const redoing = (to: SignOffStep) => working(...REDO_RUN[to]);

function doc(n: number, more: Partial<DocumentResponse> = {}): DocumentResponse {
  return {
    id: `doc-${n}`,
    tender_id: "bid-1",
    organization_id: "org-1",
    side: "client",
    doc_type: "tender_document",
    filename: `file-${n}.pdf`,
    sha256: `sum-${n}`,
    mime_type: "application/pdf",
    file_size_bytes: 1000,
    page_count: 52,
    parse_status: "parsed",
    version: 1,
    created_at: on(8),
    ...more,
  };
}

const PROVIDER_RETRY: WorkflowTaskResponse = {
  id: "task-1",
  workflow_run_id: "run-1",
  task_key: "requirement_extraction",
  task_type: "requirement_extraction",
  assigned_agent: "requirements",
  status: "failed",
  priority: 1,
  attempt_count: 1,
  max_attempts: 3,
  error_code: null,
  created_at: on(18, "04:00"),
  started_at: on(18, "04:00"),
  completed_at: null,
  retrying: true,
  waiting_on_provider: true,
  retry_due_at: null,
};

// ---------------------------------------------------------------- the line

interface Given {
  gates?: readonly GateResponse[] | null;
  docs?: readonly DocumentResponse[] | null;
  actions?: Actions;
  myId?: string | null;
  sending?: TrailFacts["sending"];
  signers?: string | null;
  signOff?: SignOffNow | null;
  tasks?: readonly WorkflowTaskResponse[] | null;
}

// The facts as the page gives them: the moment and the holder are bidMoment's.
function factsOf(item: BidListItemResponse, given: Given = {}): TrailFacts {
  const {
    gates = [],
    docs = null,
    actions = EVERY,
    myId = ME.user_id,
    sending = null,
    signers = SIGNERS,
    // An open sign-off on a bid that has not changed since it opened.
    signOff = unchanged(item, gates),
    tasks = null,
  } = given;
  const { moment, holder } = bidMoment(item, actions, { sending: sending !== null, tasks });
  const facts = { bid: item, holder, moment, gates, docs, actions, myId, sending, signers };
  return { ...facts, signOff, view: VIEW };
}

type Line = Record<StepKey, TrailStep>;

function line(item: BidListItemResponse, given: Given = {}): Line {
  const steps = trail(factsOf(item, given)).flatMap((group) => group.steps);
  return Object.fromEntries(steps.map((step) => [step.key, step])) as Line;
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

const states = (steps: Line): StepState[] => ORDER.map((key) => steps[key].state);
const nowIn = (steps: Line): StepKey[] => ORDER.filter((key) => steps[key].state === "now");
const inAlarm = (steps: Line): StepKey[] => ORDER.filter((key) => steps[key].alarm);

// Done up to the step that is now, and later after it.
const around = (now: StepKey): StepState[] =>
  ORDER.map((key) =>
    key === now ? "now" : ORDER.indexOf(key) < ORDER.indexOf(now) ? "done" : "later",
  );

describe("trail: the shape", () => {
  it("has eight steps in three groups", () => {
    const groups = trail(factsOf(bid()));
    expect(groups.map((group) => group.title)).toEqual([
      "The tender",
      "Our response",
      "Submission",
    ]);
    expect(groups.map((group) => group.steps.map((step) => step.name))).toEqual([
      ["Documents", "Requirements"],
      ["Compliance", "Team", "Pricing", "Proposal"],
      ["Final check", "Sign-off"],
    ]);
    expect(groups.flatMap((group) => group.steps.map((step) => step.key))).toEqual(ORDER);
  });

  it("a group is not reached while all its steps are later and none ever was", () => {
    const reached = (item: BidListItemResponse, given: Given = {}) =>
      trail(factsOf(item, given)).map((group) => group.reached);
    expect(reached(bid())).toEqual([true, false, false]);
    expect(reached(working("extracting_requirements", 1))).toEqual([true, false, false]);
    expect(reached(working("running_specialists", 2), { gates: [REQUIREMENTS] })).toEqual([
      true,
      true,
      false,
    ]);
    expect(reached(working("red_teaming", 3), { gates: HISTORY.slice(0, 4) })).toEqual([
      true,
      true,
      true,
    ]);
  });

  it("a group reached once stays reached when the sign-off sends the bid back", () => {
    const groups = trail(
      factsOf(redoing("compliance"), { gates: [...HISTORY, signOffSentBack("compliance")] }),
    );
    const submission = groups[2];
    expect(submission.steps.map((step) => step.state)).toEqual(["later", "later"]);
    expect(submission.reached).toBe(true);
  });
});

describe("trail: which step is now", () => {
  it.each<[RunStep, PhaseNumber, number, StepKey]>([
    ["planning", 1, 0, "requirements"],
    ["extracting_requirements", 1, 0, "requirements"],
    ["running_specialists", 2, 1, "compliance"],
    ["drafting", 2, 4, "proposal"],
    ["projecting_graph", 2, 4, "proposal"],
    ["red_teaming", 3, 4, "final_check"],
    ["generating_readiness", 3, 5, "sign_off"],
  ])("while TenderOS is at %s", (step, phase, approvals, now) => {
    const steps = line(working(step, phase), { gates: HISTORY.slice(0, approvals) });
    expect(states(steps)).toEqual(around(now));
    expect(inAlarm(steps)).toEqual([]);
  });

  it.each<[RunStep, BidOpenGate, PhaseNumber, number, StepKey]>([
    ["awaiting_requirement_review", requirementsOpen(), 1, 0, "requirements"],
    ["awaiting_compliance_review", complianceOpen(), 2, 1, "compliance"],
    ["awaiting_resource_selection", open("resource_selection"), 2, 2, "team"],
    ["awaiting_commercial_approval", open("commercial_approval"), 2, 3, "pricing"],
    ["awaiting_finding_resolution", open("finding_resolution"), 3, 4, "final_check"],
    ["awaiting_final_approval", open("final_readiness"), 3, 5, "sign_off"],
  ])("while a review is open at %s", (step, openGate, phase, approvals, now) => {
    const gates = [...HISTORY.slice(0, approvals), pending(openGate.gate_type)];
    const steps = line(waiting(openGate, step, phase), { gates });
    expect(states(steps)).toEqual(around(now));
    expect(inAlarm(steps)).toEqual([]);
  });

  it("with no run, Documents is now until every file is read, and then no step is", () => {
    const reading = line(bid({ documents: { total: 3, parsed: 2, failed: 0 } }));
    expect(states(reading)).toEqual(around("documents"));

    const read = line(bid({ documents: READ }));
    expect(nowIn(read)).toEqual([]);
    expect(read.documents.state).toBe("done");
    expect(states(read).slice(1)).toEqual(ORDER.slice(1).map(() => "later"));
  });

  it("at the spend cap, now is the first step that is not done", () => {
    const cap = () => waiting(open("cost_budget"), "awaiting_cost_budget_review", 2);

    const early = line(cap(), { gates: [REQUIREMENTS, pending("cost_budget")] });
    expect(states(early)).toEqual(around("compliance"));
    expect(early.compliance.words).toBe("Paused until the spend is approved.");

    const late = line(cap(), { gates: [...HISTORY.slice(0, 4), pending("cost_budget")] });
    expect(states(late)).toEqual(around("proposal"));
    expect(late.proposal.words).toBe("Paused until the spend is approved.");
  });

  it.each<[RunStep, PhaseNumber, number, StepKey]>([
    ["extracting_requirements", 1, 0, "requirements"],
    ["running_specialists", 2, 1, "compliance"],
    ["drafting", 2, 4, "proposal"],
    ["red_teaming", 3, 4, "final_check"],
    ["generating_readiness", 3, 5, "sign_off"],
  ])("a run that failed at %s keeps its step as now, in alarm", (step, phase, approvals, now) => {
    const steps = line(failed(step, phase), { gates: HISTORY.slice(0, approvals) });
    expect(states(steps)).toEqual(around(now));
    expect(inAlarm(steps)).toEqual([now]);
  });

  it("a run that failed on another day says the day it stopped", () => {
    const steps = line(failed("extracting_requirements", 1, on(16)));
    expect(steps.requirements.words).toBe("Stopped here on 16 Dec.");
  });

  it("a run a reviewer stopped keeps its step as now, in alarm", () => {
    const item = bid({
      documents: READ,
      phase: PHASE[2],
      run: run({ status: "stopped", step: "awaiting_commercial_approval", completed_at: on(16) }),
      outcome: outcome("stopped", {
        gate_type: "commercial_approval",
        decided_by: VIKRAM.user_id,
        decided_by_name: VIKRAM.display_name,
        decided_at: on(16),
      }),
    });
    const stopped = gate("commercial_approval", { status: "rejected", ...decidedOn(16, VIKRAM) });
    const steps = line(item, { gates: [REQUIREMENTS, COMPLIANCE, TEAM, stopped] });
    expect(states(steps)).toEqual(around("pricing"));
    expect(inAlarm(steps)).toEqual(["pricing"]);
  });
});

describe("trail: a revision after the final check", () => {
  it.each<RunStep>(["running_specialists", "drafting", "projecting_graph"])(
    "in phase 3, %s is the Final check",
    (step) => {
      const steps = line(working(step, 3, { revision_count: 1 }), {
        gates: HISTORY.slice(0, 4),
      });
      expect(states(steps)).toEqual(around("final_check"));
      expect(steps.final_check.words).toBe("Being revised after the final check. Revision 1 of 2.");
    },
  );

  it("in phase 3, the spend cap is the Final check", () => {
    const item = waiting(open("cost_budget"), "awaiting_cost_budget_review", 3, {
      revision_count: 1,
    });
    const steps = line(item, { gates: [...HISTORY.slice(0, 4), pending("cost_budget")] });
    expect(states(steps)).toEqual(around("final_check"));
  });

  it("in phase 3, the spend cap is the Final check when the reviews could not be read", () => {
    // With no reviews the first step not done is an early one: the phase,
    // not the history, is what says where a spend cap in a revision belongs.
    const item = waiting(open("cost_budget"), "awaiting_cost_budget_review", 3, {
      revision_count: 1,
    });
    const steps = line(item, { gates: null });
    expect(steps.final_check.state).toBe("now");
    expect(ORDER.filter((key) => steps[key].state === "now")).toEqual(["final_check"]);
  });

  it.each<[SignOffStep, RunStep, StepKey]>([
    ["compliance", "running_specialists", "compliance"],
    ["proposal", "drafting", "proposal"],
    ["proposal", "projecting_graph", "proposal"],
  ])("a sign-off redo to %s, at %s, is not moved to the Final check", (to, step, now) => {
    // The api's phase follows the step in a redo, whatever was revised before.
    const steps = line(working(step, 2, { revision_count: 1 }), {
      gates: [...HISTORY, signOffSentBack(to)],
    });
    expect(nowIn(steps)).toEqual([now]);
    expect(steps.final_check.state).toBe("later");
  });
});

describe("trail: after a decision, before the next step starts", () => {
  it.each<[RunStep, PhaseNumber, number, StepKey]>([
    ["awaiting_requirement_review", 1, 1, "compliance"],
    ["awaiting_cost_budget_review", 2, 1, "compliance"],
    ["awaiting_compliance_review", 2, 2, "team"],
    ["awaiting_resource_selection", 2, 3, "pricing"],
    ["awaiting_commercial_approval", 2, 4, "proposal"],
    ["awaiting_finding_resolution", 3, 5, "sign_off"],
  ])("still at %s with no review open", (step, phase, approvals, now) => {
    const steps = line(working(step, phase), { gates: HISTORY.slice(0, approvals) });
    // The approved review is done, whatever the run's step still says.
    expect(states(steps)).toEqual(around(now));
    expect(steps[now].words).toBe("Starting now.");
  });
});

describe("trail: Documents", () => {
  it("has none yet on a new bid", () => {
    expect(line(bid()).documents.words).toBe("None yet.");
  });

  it("counts the files in while this tab sends them", () => {
    const item = bid({ documents: { total: 1, parsed: 0, failed: 0 } });
    const steps = line(item, { sending: { arrived: 1, of: 3 } });
    expect(steps.documents).toMatchObject({ state: "now", words: "1 of 3 in." });
  });

  it("counts the files read while they are being read", () => {
    const steps = line(bid({ documents: { total: 3, parsed: 2, failed: 0 } }));
    expect(steps.documents).toMatchObject({ state: "now", words: "2 of 3 read." });
  });

  it("a file that could not be read needs the person who can put it right", () => {
    const item = () => bid({ documents: { total: 4, parsed: 3, failed: 1 } });
    expect(line(item(), { actions: can("solution_architect") }).documents.words).toBe(
      "3 of 4 read. One needs you.",
    );
    expect(line(item(), { actions: can("approver") }).documents.words).toBe(
      "3 of 4 read. One could not be read.",
    );
  });

  it("once read, says how many and their pages", () => {
    const docs = [1, 2, 3, 4, 5, 6].map((n) => doc(n));
    const steps = line(bid({ documents: SIX }), { docs });
    expect(steps.documents).toMatchObject({ state: "done", words: "6 read, 312 pages." });
  });

  it("counts a workbook's sheets beside the pages", () => {
    const docs = [
      ...[60, 60, 60, 60, 72].map((pages, i) => doc(i + 1, { page_count: pages })),
      doc(6, { filename: "prices.xlsx", page_count: null, sheet_count: 4 }),
    ];
    const item = bid({ documents: SIX, run: run() });
    expect(line(item, { docs }).documents.words).toBe("6 read, 312 pages and 4 sheets.");
  });

  it("leaves the pages out when one file's count is missing", () => {
    const docs = [...[1, 2, 3, 4, 5].map((n) => doc(n)), doc(6, { page_count: null })];
    const item = bid({ documents: SIX, run: run() });
    expect(line(item, { docs }).documents.words).toBe("6 read.");
  });
});

describe("trail: Requirements", () => {
  it("before: who confirms them", () => {
    const item = () => bid({ documents: READ });
    expect(line(item()).requirements).toMatchObject({
      state: "later",
      words: "You confirm what TenderOS finds.",
    });
    expect(line(item(), { actions: acts("create_bid") }).requirements.words).toBe(
      "A person confirms what TenderOS finds.",
    );
  });

  it("now, while TenderOS takes them out", () => {
    const item = () => working("extracting_requirements", 1);
    expect(line(item()).requirements.words).toBe("Being taken out now. Yours to confirm next.");
    expect(line(item(), { actions: acts() }).requirements.words).toBe("Being taken out now.");
  });

  it("now, while the run waits for the provider to answer", () => {
    const steps = line(working("extracting_requirements", 1), { tasks: [PROVIDER_RETRY] });
    expect(steps.requirements).toMatchObject({
      state: "now",
      words: "Waiting on the AI provider.",
    });
  });

  it("now, with the review open: mine, and theirs", () => {
    const gates = [pending("requirement_review")];
    const at = (openGate: BidOpenGate) =>
      line(waiting(openGate, "awaiting_requirement_review", 1), { gates }).requirements.words;
    expect(at(requirementsOpen())).toBe("38 found, 24 of them mandatory. Waiting for you.");
    expect(at(requirementsOpen(theirs(ASHA)))).toBe(
      "38 found, 24 of them mandatory. With Asha Rao since 10:12 today.",
    );
    expect(at(requirementsOpen({ ...theirs(ASHA), requested_at: on(16) }))).toBe(
      "38 found, 24 of them mandatory. With Asha Rao since 16 Dec.",
    );
  });

  it("after: what was found, who confirmed it and when", () => {
    const done = (review: GateResponse) =>
      line(working("running_specialists", 2), { gates: [review] }).requirements;
    expect(done(approved("requirement_review", 9, ME))).toMatchObject({
      state: "done",
      words: "38 found, 24 of them mandatory. You confirmed them on 9 Dec.",
    });
    expect(done(REQUIREMENTS).words).toBe(
      "38 found, 24 of them mandatory. Asha Rao confirmed them on 9 Dec.",
    );
    const today = gate("requirement_review", { ...decidedOn(17, ME), decided_at: AT_1012 });
    expect(done(today).words).toBe(
      "38 found, 24 of them mandatory. You confirmed them at 10:12 today.",
    );
  });
});

describe("trail: Compliance", () => {
  it("before", () => {
    expect(line(working("extracting_requirements", 1)).compliance).toMatchObject({
      state: "later",
      words: "Each one answered, with its proof.",
    });
  });

  it("now, while the three checks run", () => {
    const steps = line(working("running_specialists", 2), { gates: [REQUIREMENTS] });
    expect(steps.compliance.words).toBe("Being checked now, with the team and pricing.");
  });

  it("now, with the review open: mine, and theirs, with the counts as they are now", () => {
    // Six needed a person when the review opened; four do now.
    const review = pending(
      "compliance_review",
      {},
      {
        summary: { ...SUMMARY.compliance_review, needs_judgement_count: 6 },
        live_summary: SUMMARY.compliance_review,
      },
    );
    const at = (openGate: BidOpenGate) =>
      line(waiting(openGate, "awaiting_compliance_review", 2), {
        gates: [REQUIREMENTS, review],
      }).compliance.words;
    expect(at(complianceOpen())).toBe("34 met. Four are waiting for you.");
    expect(at(complianceOpen(theirs(VIKRAM, DECIDER)))).toBe(
      "34 met, 4 to judge. With Vikram Menon or Meera Iyer since 10:12 today.",
    );
  });

  it("now, with met answers that need a person: they are not among the met ones", () => {
    const at = (openGate: BidOpenGate, needs: number, met: number) =>
      line(waiting(openGate, "awaiting_compliance_review", 2), {
        gates: [
          REQUIREMENTS,
          pending(
            "compliance_review",
            {},
            {
              live_summary: {
                ...SUMMARY.compliance_review,
                needs_judgement_count: needs,
                met_needs_judgement_count: met,
              },
            },
          ),
        ],
      }).compliance.words;
    expect(at(complianceOpen(), 5, 1)).toBe("33 met. Five are waiting for you.");
    expect(at(complianceOpen(theirs(VIKRAM, DECIDER)), 5, 1)).toBe(
      "33 met, 5 to judge. With Vikram Menon or Meera Iyer since 10:12 today.",
    );
    // Every met one needs a person: "0 met" would say that none is.
    expect(at(complianceOpen(), 40, 34)).toBe("40 are waiting for you.");
  });

  it("now, with some that are closed to this person: it says for whom each one waits", () => {
    const at = (needs: number, closed: number, openGate: BidOpenGate = complianceOpen()) =>
      line(waiting(openGate, "awaiting_compliance_review", 2), {
        gates: [
          REQUIREMENTS,
          pending("compliance_review", {}, { live_summary: liveAnswers(needs, closed) }),
        ],
      }).compliance.words;
    expect(at(4, 2)).toBe("34 met. Two are waiting for you, and two for somebody else.");
    expect(at(2, 1)).toBe("34 met. One is waiting for you, and one for somebody else.");
    expect(at(2, 2)).toBe("34 met. Two are waiting for somebody else.");
    expect(at(1, 1)).toBe("34 met. One is waiting for somebody else.");
    // Nothing waits for anybody.
    expect(at(0, 0)).toBe("34 met. Ready for you to confirm.");
    // To somebody whose review it is not it says what it always did.
    expect(at(4, 2, complianceOpen(theirs(VIKRAM, DECIDER)))).toBe(
      "34 met, 4 to judge. With Vikram Menon or Meera Iyer since 10:12 today.",
    );
  });

  it("after: who confirmed the answers, and the count from when the review opened", () => {
    const steps = line(working("drafting", 2), {
      gates: [REQUIREMENTS, approved("compliance_review", 11, ME), TEAM, PRICING],
    });
    expect(steps.compliance).toMatchObject({
      state: "done",
      words: "You confirmed the answers on 11 Dec. 34 were met when the review opened.",
    });
  });
});

describe("trail: Team", () => {
  it("before the three checks have run", () => {
    expect(line(working("extracting_requirements", 1)).team).toMatchObject({
      state: "later",
      words: "People from Talent, matched to each role.",
    });
  });

  it("now, with the review open: mine, and theirs", () => {
    const gates = [REQUIREMENTS, COMPLIANCE, pending("resource_selection")];
    const at = (openGate: BidOpenGate) =>
      line(waiting(openGate, "awaiting_resource_selection", 2), { gates }).team.words;
    expect(at(open("resource_selection"))).toBe("9 roles, 2 with nobody yet. Waiting for you.");
    expect(at(open("resource_selection", theirs(ASHA)))).toBe(
      "9 roles, 2 with nobody yet. With Asha Rao since 10:12 today.",
    );
  });

  it("after: the roles, who confirmed the team and when", () => {
    const steps = line(working("drafting", 2), {
      gates: [REQUIREMENTS, COMPLIANCE, approved("resource_selection", 12, ME), PRICING],
    });
    expect(steps.team).toMatchObject({
      state: "done",
      words: "9 roles. You confirmed the team on 12 Dec.",
    });
  });
});

describe("trail: Pricing", () => {
  const gates = [REQUIREMENTS, COMPLIANCE, TEAM, pending("commercial_approval")];
  const atReview = (openGate: BidOpenGate, actions: Actions = EVERY) =>
    line(waiting(openGate, "awaiting_commercial_approval", 2), { gates, actions }).pricing;

  it("before the three checks have run", () => {
    expect(line(working("extracting_requirements", 1)).pricing).toMatchObject({
      state: "later",
      words: "Your workbook, checked for mistakes.",
    });
  });

  it("now, for a person who may see pricing: mine, and theirs, with the counts", () => {
    expect(atReview(open("commercial_approval")).words).toBe(
      "2 findings, 1 critical. Waiting for you.",
    );
    expect(atReview(open("commercial_approval", theirs(VIKRAM))).words).toBe(
      "2 findings, 1 critical. With Vikram Menon since 10:12 today.",
    );
  });

  it("now, for a person who may not see pricing: no count, and no link", () => {
    const step = atReview(open("commercial_approval", theirs(VIKRAM)), NO_PRICING);
    expect(step).toMatchObject({ state: "now", words: "Waiting for a decision.", to: null });
  });

  it("is never a link for a person who may not see pricing", () => {
    const later = line(working("extracting_requirements", 1), { actions: NO_PRICING });
    expect(later.pricing.to).toBeNull();
    const done = line(working("drafting", 2), {
      gates: HISTORY.slice(0, 4),
      actions: NO_PRICING,
    });
    expect(done.pricing).toMatchObject({ state: "done", to: null });
  });

  it("after: who approved it and when", () => {
    const steps = line(working("drafting", 2), { gates: HISTORY.slice(0, 4) });
    expect(steps.pricing).toMatchObject({
      state: "done",
      words: "Approved by Vikram Menon on 14 Dec.",
    });
  });
});

describe("trail: Team and Pricing while the first review after the three checks is open", () => {
  it("are later, and say what is true of them", () => {
    const steps = line(waiting(complianceOpen(), "awaiting_compliance_review", 2), {
      gates: [REQUIREMENTS, pending("compliance_review")],
    });
    expect(steps.team).toMatchObject({
      state: "later",
      words: "Proposed. Its review opens after compliance.",
    });
    expect(steps.pricing).toMatchObject({
      state: "later",
      words: "Checked. Its review opens after the team.",
    });
  });

  it("Pricing still says so while the team's review is open", () => {
    const steps = line(waiting(open("resource_selection"), "awaiting_resource_selection", 2), {
      gates: [REQUIREMENTS, COMPLIANCE, pending("resource_selection")],
    });
    expect(steps.pricing).toMatchObject({
      state: "later",
      words: "Checked. Its review opens after the team.",
    });
  });
});

describe("trail: Proposal", () => {
  const gates = HISTORY.slice(0, 4);

  it("before", () => {
    expect(
      line(working("running_specialists", 2), { gates: [REQUIREMENTS] }).proposal,
    ).toMatchObject({ state: "later", words: "Written once pricing is approved." });
  });

  it("now: drafted, then its evidence linked", () => {
    expect(line(working("drafting", 2), { gates }).proposal.words).toBe("Being drafted now.");
    expect(line(working("projecting_graph", 2), { gates }).proposal.words).toBe(
      "Drafted. Its evidence is being linked.",
    );
  });

  it("after: done once the run is past it", () => {
    expect(line(working("red_teaming", 3), { gates }).proposal).toMatchObject({
      state: "done",
      words: "Drafted.",
    });
  });
});

describe("trail: Final check", () => {
  const gates = HISTORY.slice(0, 4);

  it("before", () => {
    expect(line(working("drafting", 2), { gates }).final_check).toMatchObject({
      state: "later",
      words: "TenderOS checks its own draft and fixes what it can.",
    });
  });

  it("now, while TenderOS checks, the first time and after a revision", () => {
    expect(line(working("red_teaming", 3), { gates }).final_check.words).toBe("Being checked now.");
    const again = working("red_teaming", 3, { revision_count: 1 });
    expect(line(again, { gates }).final_check.words).toBe(
      "Being checked again, after revision 1 of 2.",
    );
  });

  it("now, with the review open and mine", () => {
    const item = waiting(open("finding_resolution"), "awaiting_finding_resolution", 3);
    const steps = line(item, { gates: [...gates, pending("finding_resolution")] });
    expect(steps.final_check.words).toBe("3 open findings, 1 critical or major. Waiting for you.");
  });

  it("after, before the sign-off exists: who reviewed it and when", () => {
    const steps = line(working("generating_readiness", 3), { gates: HISTORY });
    expect(steps.final_check).toMatchObject({
      state: "done",
      words: "Reviewed by Asha Rao on 15 Dec.",
    });
  });

  it.each([
    [0, "Nothing critical or major left open."],
    [2, "2 critical or major findings left open."],
  ])("after, once the sign-off exists: its count of %i", (findings, words) => {
    const item = waiting(open("final_readiness"), "awaiting_final_approval", 3);
    const signOff = pending("final_readiness", {}, signOffCounts(findings));
    const steps = line(item, { gates: [...HISTORY, signOff] });
    expect(steps.final_check).toMatchObject({ state: "done", words });
  });

  it.each<[string, SignOffNow, string]>([
    [
      "the report's count, not the review's",
      {
        kind: "current",
        blockers: [],
        counts: { ...NO_COUNTS, critical_major_redteam_findings: 1 },
        mayBeOld: false,
      },
      "1 critical or major finding left open.",
    ],
    ["no count once the bid has changed", { kind: "changed", checked: false }, "Checked."],
    [
      "the review's own, as it opened, with no report",
      { kind: "opened", blocked: 0, failed: true },
      "2 critical or major findings left open when the sign-off opened.",
    ],
  ])("at an open sign-off: %s", (_, signOff, words) => {
    const item = waiting(open("final_readiness"), "awaiting_final_approval", 3);
    const gates = [...HISTORY, pending("final_readiness", {}, signOffCounts(2))];
    // With no review of the check to speak of, only what is known now is said.
    const alone = gates.filter((one) => one.gate_type !== "finding_resolution");
    expect(line(item, { gates: alone, signOff }).final_check.words).toBe(words);
  });

  it("a decided sign-off keeps its own count", () => {
    const decided = { ...SIGN_OFF, ...signOffCounts(2) } as GateResponse;
    expect(line(signedOff(), { gates: [...HISTORY, decided] }).final_check.words).toBe(
      "2 critical or major findings left open.",
    );
  });
});

describe("trail: Sign-off", () => {
  const atReview = (openGate: BidOpenGate, signOff?: SignOffNow) =>
    line(waiting(openGate, "awaiting_final_approval", 3), {
      gates: [...HISTORY, pending("final_readiness")],
      signOff,
    }).sign_off;

  it("before the sign-off exists: the roles that have the last word", () => {
    expect(line(working("drafting", 2), { gates: HISTORY.slice(0, 4) }).sign_off).toMatchObject({
      state: "later",
      words: "An approver or an admin has the last word.",
    });
  });

  it("now, while TenderOS prepares it", () => {
    const steps = line(working("generating_readiness", 3), { gates: HISTORY });
    expect(steps.sign_off.words).toBe("Being prepared now.");
  });

  it("now, with the review open and mine, with and without blockers", () => {
    expect(atReview(open("final_readiness")).words).toBe("Waiting for you.");
    const blocked = open("final_readiness", {}, { ready: false, blocker_count: 3, counts: null });
    expect(atReview(blocked).words).toBe("3 blockers. Waiting for you.");
  });

  it("now, and mine: what the page knows, whatever the review said as it opened", () => {
    const opened = open("final_readiness", {}, { ready: false, blocker_count: 3, counts: null });
    const now = (signOff: SignOffNow) => atReview(opened, signOff).words;
    const current = { kind: "current", counts: NO_COUNTS, mayBeOld: false } as const;
    expect(now({ ...current, blockers: [] })).toBe("Waiting for you.");
    expect(now({ ...current, blockers: blockers(1) })).toBe("1 blocker. Waiting for you.");
    expect(now({ kind: "changed", checked: true })).toBe("The bid has changed. Waiting for you.");
    expect(now({ kind: "opened", blocked: 3, failed: true })).toBe(
      "3 blockers when it opened. Waiting for you.",
    );
    expect(now({ kind: "opened", blocked: 0, failed: false })).toBe("Waiting for you.");
  });

  it("now, with the review open and theirs: their names", () => {
    expect(atReview(open("final_readiness", theirs(DECIDER, DEV))).words).toBe(
      "With Meera Iyer or Dev Kapoor since 10:12 today.",
    );
  });

  it("after: who signed it off, the day and the time", () => {
    const steps = line(signedOff(), { gates: [...HISTORY, SIGN_OFF] });
    expect(states(steps)).toEqual(ORDER.map(() => "done"));
    expect(steps.sign_off.words).toBe("Meera Iyer, 16 Dec at 16:20.");
    expect(inAlarm(steps)).toEqual([]);
  });
});

describe("trail: a step's link", () => {
  const path = (item: BidListItemResponse, key: StepKey) => `/tenders/${item.id}/${STEP_PATH[key]}`;

  it("each step's page is the one the app has for it", () => {
    expect(STEP_PATH).toEqual({
      documents: "documents",
      requirements: "requirements",
      compliance: "compliance",
      team: "team",
      pricing: "commercial",
      proposal: "proposal",
      final_check: "redteam",
      sign_off: "readiness",
    });
  });

  it("Documents is always a link, and a step that is still later is not", () => {
    const item = bid();
    const steps = line(item);
    expect(steps.documents.to).toBe(`/tenders/${item.id}/documents`);
    expect(ORDER.slice(1).map((key) => steps[key].to)).toEqual(ORDER.slice(1).map(() => null));
  });

  it("a later step is a link from the moment it is now", () => {
    const item = waiting(requirementsOpen(), "awaiting_requirement_review", 1);
    const steps = line(item, { gates: [pending("requirement_review")] });
    expect(steps.documents.to).toBe(path(item, "documents"));
    expect(steps.requirements.to).toBe(path(item, "requirements"));
    expect(ORDER.slice(2).map((key) => steps[key].to)).toEqual(ORDER.slice(2).map(() => null));
  });

  it("and stays one once it is done", () => {
    const item = working("drafting", 2);
    const steps = line(item, { gates: HISTORY.slice(0, 4) });
    expect(ORDER.map((key) => steps[key].to)).toEqual([
      path(item, "documents"),
      path(item, "requirements"),
      path(item, "compliance"),
      path(item, "team"),
      path(item, "pricing"),
      path(item, "proposal"),
      null,
      null,
    ]);
  });

  it("every step is a link on a bid that is signed off", () => {
    const item = signedOff();
    const steps = line(item, { gates: [...HISTORY, SIGN_OFF] });
    expect(ORDER.map((key) => steps[key].to)).toEqual(ORDER.map((key) => path(item, key)));
  });
});

describe("trail: a review sent back", () => {
  it("stays now while TenderOS does the requirements again", () => {
    const steps = line(working("extracting_requirements", 1), {
      gates: [sentBack("requirement_review", 16)],
    });
    expect(states(steps)).toEqual(around("requirements"));
    expect(steps.requirements.words).toBe(
      "Sent back by Vikram Menon on 16 Dec. Being done again now.",
    );
    expect(inAlarm(steps)).toEqual([]);
  });

  it("stays now while TenderOS does compliance again", () => {
    const steps = line(working("running_specialists", 2), {
      gates: [REQUIREMENTS, sentBack("compliance_review", 16)],
    });
    expect(states(steps)).toEqual(around("compliance"));
    expect(steps.compliance.words).toBe(
      "Sent back by Vikram Menon on 16 Dec. Being done again now.",
    );
  });

  it("when its review opens again: the usual words, then that it was sent back before", () => {
    const requirements = line(waiting(requirementsOpen(), "awaiting_requirement_review", 1), {
      gates: [
        sentBack("requirement_review", 16),
        pending("requirement_review", { gate_id: "gate-2", send_back_number: 1 }),
      ],
    });
    expect(requirements.requirements.words).toBe(
      "38 found, 24 of them mandatory. Waiting for you. Sent back once before.",
    );

    const again = pending("compliance_review", { gate_id: "gate-2", send_back_number: 1 });
    const compliance = (openGate: BidOpenGate) =>
      line(waiting(openGate, "awaiting_compliance_review", 2), {
        gates: [REQUIREMENTS, sentBack("compliance_review", 16), again],
      }).compliance.words;
    expect(compliance(complianceOpen())).toBe(
      "34 met. Four are waiting for you. Sent back once before.",
    );
    expect(compliance(complianceOpen(theirs(ASHA)))).toBe(
      "34 met, 4 to judge. With Asha Rao since 10:12 today. Sent back once before.",
    );
  });

  it.each<[StepKey, BidOpenGate, RunStep, PhaseNumber, number, string]>([
    [
      "team",
      open("resource_selection"),
      "awaiting_resource_selection",
      2,
      2,
      "9 roles, 2 with nobody yet. Waiting for you. Sent back once before.",
    ],
    [
      "pricing",
      open("commercial_approval"),
      "awaiting_commercial_approval",
      2,
      3,
      "2 findings, 1 critical. Waiting for you. Sent back once before.",
    ],
    [
      "final_check",
      open("finding_resolution"),
      "awaiting_finding_resolution",
      3,
      4,
      "3 open findings, 1 critical or major. Waiting for you. Sent back once before.",
    ],
  ])("the %s review open again", (key, openGate, step, phase, approvals, words) => {
    const type = openGate.gate_type;
    const steps = line(waiting(openGate, step, phase), {
      gates: [
        ...HISTORY.slice(0, approvals),
        sentBack(type, 16),
        pending(type, { gate_id: "gate-2", send_back_number: 1 }),
      ],
    });
    expect(states(steps)).toEqual(around(key));
    expect(steps[key].words).toBe(words);
  });

  it("a review opened for the first time says nothing of a send-back", () => {
    const steps = line(waiting(complianceOpen(), "awaiting_compliance_review", 2), {
      gates: [REQUIREMENTS, pending("compliance_review", { send_back_number: null })],
    });
    expect(steps.compliance.words).toBe("34 met. Four are waiting for you.");
  });
});

describe("trail: the sign-off sent back to an earlier step", () => {
  const redo = (to: SignOffStep) => line(redoing(to), { gates: [...HISTORY, signOffSentBack(to)] });

  // Team and pricing run under the same step of the run as compliance
  // (running_specialists): the redo is what says which of the three is now.
  it.each<[SignOffStep, StepKey]>([
    ["requirements", "requirements"],
    ["compliance", "compliance"],
    ["team", "team"],
    ["pricing", "pricing"],
    ["proposal", "proposal"],
  ])("sent back to %s: that step is now, and being done again", (to, now) => {
    const steps = redo(to);
    expect(nowIn(steps)).toEqual([now]);
    expect(steps[now].words).toBe(
      "Sent back from the sign-off by Meera Iyer on 16 Dec. Being done again now.",
    );
    expect(inAlarm(steps)).toEqual([]);
  });

  // Which later steps open again, and which stand: REDO_REOPENS and
  // REDO_ALWAYS_REOPENS (redoReopens.ts), step by step.
  const LATER: Readonly<Record<SignOffStep, { again: StepKey[]; stands: StepKey[] }>> = {
    requirements: { again: ["compliance", "team", "final_check"], stands: ["pricing"] },
    compliance: { again: ["final_check"], stands: ["team", "pricing"] },
    team: { again: ["final_check"], stands: ["pricing"] },
    pricing: { again: ["final_check"], stands: [] },
    proposal: { again: ["final_check"], stands: [] },
  };
  const USUAL: Readonly<Partial<Record<StepKey, string>>> = {
    team: "9 roles. Asha Rao confirmed the team on 12 Dec.",
    pricing: "Approved by Vikram Menon on 14 Dec.",
  };

  it.each(SIGN_OFF_STEPS)("sent back to %s: the later steps that open again", (to) => {
    const steps = redo(to);
    for (const key of LATER[to].again) {
      expect(steps[key].state, key).toBe("later");
      expect(steps[key].words, key).toMatch(/^Done once, on 1[125] Dec\./);
      // It was reached once, so its page is still a link.
      expect(steps[key].to, key).not.toBeNull();
    }
  });

  it.each(SIGN_OFF_STEPS)("sent back to %s: the later steps that stand", (to) => {
    const steps = redo(to);
    for (const key of LATER[to].stands) {
      expect(steps[key].state, key).toBe("done");
      expect(steps[key].words, key).toBe(`${USUAL[key]} It stands.`);
    }
  });

  it.each(SIGN_OFF_STEPS)("sent back to %s: the sign-off itself is later again", (to) => {
    expect(redo(to).sign_off.state).toBe("later");
  });

  // Its review was open once in this run, so its page has what blocked it.
  it.each(SIGN_OFF_STEPS)("sent back to %s: the sign-off keeps its link", (to) => {
    expect(redo(to).sign_off.to).toMatch(/\/readiness$/);
  });

  it("a step that opens again says when it was done, and what it waits for", () => {
    const steps = redo("requirements");
    expect(steps.team.words).toBe("Done once, on 12 Dec. Open again after compliance.");
    expect(steps.compliance.words).toBe("Done once, on 11 Dec. Open again after the requirements.");
    expect(steps.final_check.words).toBe("Done once, on 15 Dec. Open again after the proposal.");
  });

  it.each<[SignOffStep, StepKey, BidOpenGate, RunStep, RegExp]>([
    [
      "compliance",
      "compliance",
      complianceOpen(),
      "awaiting_compliance_review",
      /^34 met\. Four are waiting for you\./,
    ],
    [
      "team",
      "team",
      open("resource_selection"),
      "awaiting_resource_selection",
      /^9 roles, 2 with nobody yet\. Waiting for you\./,
    ],
    [
      "pricing",
      "pricing",
      open("commercial_approval"),
      "awaiting_commercial_approval",
      /^2 findings, 1 critical\. Waiting for you\./,
    ],
  ])(
    "sent back to %s: that step is now when its review opens, with its usual words",
    (to, now, openGate, step, words) => {
      const steps = line(waiting(openGate, step, 2), {
        gates: [
          ...HISTORY,
          signOffSentBack(to),
          pending(openGate.gate_type, { gate_id: "gate-2" }),
        ],
      });
      expect(nowIn(steps)).toEqual([now]);
      expect(steps[now].words).toMatch(words);
    },
  );
});

describe("trail: a review approved again in a redo", () => {
  it("is done, with who confirmed it the second time, and not open again", () => {
    const steps = line(working("drafting", 2), {
      gates: [
        ...HISTORY,
        signOffSentBack("compliance"),
        gate("compliance_review", { gate_id: "gate-2", ...decidedOn(17, ME) }),
      ],
    });
    expect(steps.compliance).toMatchObject({
      state: "done",
      words: "You confirmed the answers on 17 Dec. 34 were met when the review opened.",
    });
    expect(nowIn(steps)).toEqual(["proposal"]);
    // The team's review was not opened again: it still stands.
    expect(steps.team.words).toBe("9 roles. Asha Rao confirmed the team on 12 Dec. It stands.");
  });

  it("the next review the redo opens again is now, and the one after it still waits", () => {
    const item = waiting(complianceOpen(), "awaiting_compliance_review", 2);
    const steps = line(item, {
      gates: [
        ...HISTORY,
        signOffSentBack("requirements"),
        gate("requirement_review", { gate_id: "gate-2", ...decidedOn(17, ME) }),
        pending("compliance_review", { gate_id: "gate-3" }),
      ],
    });
    expect(steps.requirements).toMatchObject({
      state: "done",
      words: "38 found, 24 of them mandatory. You confirmed them on 17 Dec.",
    });
    expect(nowIn(steps)).toEqual(["compliance"]);
    expect(steps.team).toMatchObject({
      state: "later",
      words: "Done once, on 12 Dec. Open again after compliance.",
    });
  });

  it("once the sign-off is open again, the line reads as it does with no redo", () => {
    const item = waiting(open("final_readiness"), "awaiting_final_approval", 3);
    const steps = line(item, {
      gates: [
        ...HISTORY,
        signOffSentBack("compliance"),
        gate("compliance_review", { gate_id: "gate-2", ...decidedOn(17, ME) }),
        gate("finding_resolution", { gate_id: "gate-3", ...decidedOn(17, ASHA) }),
        pending("final_readiness", { gate_id: "gate-4" }),
      ],
    });
    expect(states(steps)).toEqual(around("sign_off"));
    expect(steps.pricing.words).toBe("Approved by Vikram Menon on 14 Dec.");
    for (const key of ORDER) {
      expect(steps[key].words, key).not.toMatch(/It stands|Done once|Open again/);
    }
  });
});

// The run has ONE step for checking compliance, the team and pricing. On the
// first pass that step is Compliance. When it runs again it is for one review,
// and the reviews read is what says which.
describe("trail: a second pass through the three checks is for one review", () => {
  it.each<[StepKey, GateType, number]>([
    ["team", "resource_selection", 2],
    ["pricing", "commercial_approval", 3],
  ])("the %s review sent back: that step is now, not Compliance", (key, type, approvals) => {
    const steps = line(working("running_specialists", 2), {
      gates: [...HISTORY.slice(0, approvals), sentBack(type, 16)],
    });
    expect(states(steps)).toEqual(around(key));
    expect(steps[key].words).toBe("Sent back by Vikram Menon on 16 Dec. Being done again now.");
    expect(steps.compliance.words).toBe(
      "Asha Rao confirmed the answers on 11 Dec. 34 were met when the review opened.",
    );
    expect(inAlarm(steps)).toEqual([]);
  });

  it("a run that failed while doing the team again stopped at Team", () => {
    const steps = line(failed("running_specialists", 2), {
      gates: [...HISTORY.slice(0, 2), sentBack("resource_selection", 16)],
    });
    expect(nowIn(steps)).toEqual(["team"]);
    expect(inAlarm(steps)).toEqual(["team"]);
    expect(steps.team.words).toBe("Stopped here at 02:14 today.");
  });

  it("in a redo from the requirements, the checks are for compliance first", () => {
    const steps = line(working("running_specialists", 2), {
      gates: [
        ...HISTORY,
        signOffSentBack("requirements"),
        gate("requirement_review", { gate_id: "gate-2", ...decidedOn(17, ME) }),
      ],
    });
    expect(nowIn(steps)).toEqual(["compliance"]);
    // Pricing does not run again in this redo, so "with the team and pricing"
    // would be untrue.
    expect(steps.compliance.words).toBe("Being checked again now.");
  });

  it("a review sent back inside a redo says its own send-back, the nearer one", () => {
    const gates = [...HISTORY, signOffSentBack("team"), sentBack("resource_selection", 17)];
    const doing = line(working("running_specialists", 2), { gates });
    expect(nowIn(doing)).toEqual(["team"]);
    expect(doing.team.words).toBe("Sent back by Vikram Menon on 17 Dec. Being done again now.");

    const item = waiting(open("resource_selection"), "awaiting_resource_selection", 2);
    const again = line(item, {
      gates: [...gates, pending("resource_selection", { gate_id: "gate-3" })],
    });
    expect(again.team.words).toBe(
      "9 roles, 2 with nobody yet. Waiting for you. Sent back once before.",
    );
  });

  it("'sent back before' counts that review's own send-backs, not the run's", () => {
    // Compliance was sent back first, then the team: the api numbers the
    // team's reopened review 2, the run's second send-back.
    const item = waiting(open("resource_selection"), "awaiting_resource_selection", 2);
    const steps = line(item, {
      gates: [
        REQUIREMENTS,
        sentBack("compliance_review", 10),
        approved("compliance_review", 11),
        sentBack("resource_selection", 16),
        pending("resource_selection", { gate_id: "gate-2", send_back_number: 2 }),
      ],
    });
    expect(steps.team.words).toBe(
      "9 roles, 2 with nobody yet. Waiting for you. Sent back once before.",
    );
  });

  it("an earlier step is not said to stand: it was never in question", () => {
    const steps = line(redoing("team"), { gates: [...HISTORY, signOffSentBack("team")] });
    expect(steps.requirements.words).toBe(
      "38 found, 24 of them mandatory. Asha Rao confirmed them on 9 Dec.",
    );
    expect(steps.compliance.words).toBe(
      "Asha Rao confirmed the answers on 11 Dec. 34 were met when the review opened.",
    );
    expect(steps.pricing.words).toBe("Approved by Vikram Menon on 14 Dec. It stands.");
  });

  it.each<[SignOffStep, string]>([
    ["requirements", "Drafted once. Written again after the team."],
    ["compliance", "Drafted once. Written again after compliance."],
    ["team", "Drafted once. Written again after the team."],
    ["pricing", "Drafted once. Written again after pricing."],
  ])("sent back to %s: the proposal says what it is written again after", (to, words) => {
    const steps = line(redoing(to), { gates: [...HISTORY, signOffSentBack(to)] });
    expect(steps.proposal).toMatchObject({ state: "later", words });
  });
});

describe("trail: the final check's review sent back", () => {
  const gates = [...HISTORY.slice(0, 4), sentBack("finding_resolution", 16)];

  // The api's step for it is drafting, and its phase is 2 unless a revision
  // came first (bid_progress.py): either way the step that was sent back is
  // the one that is now.
  it.each<[RunStep, PhaseNumber, number]>([
    ["drafting", 2, 0],
    ["projecting_graph", 2, 0],
    ["red_teaming", 3, 0],
    ["drafting", 3, 1],
  ])("stays now at %s (phase %i, %i revisions)", (step, phase, revision_count) => {
    const steps = line(working(step, phase, { revision_count }), { gates });
    expect(states(steps)).toEqual(around("final_check"));
    expect(steps.final_check.words).toBe(
      "Sent back by Vikram Menon on 16 Dec. Being done again now.",
    );
    expect(steps.proposal.words).toBe("Drafted.");
  });

  it("is still now at the spend cap on the way back", () => {
    const item = waiting(open("cost_budget"), "awaiting_cost_budget_review", 2);
    const steps = line(item, { gates: [...gates, pending("cost_budget")] });
    expect(states(steps)).toEqual(around("final_check"));
    expect(steps.final_check.words).toBe("Paused until the spend is approved.");
  });

  it("is done once the new draft leaves nothing critical and the run goes on", () => {
    // That review never opens again: its latest stays "changes requested".
    const steps = line(working("generating_readiness", 3), { gates });
    expect(states(steps)).toEqual(around("sign_off"));
    expect(steps.final_check.words).toBe("Checked. Nothing critical left open.");
  });
});

describe("trail: the final check with no review (TenderOS found nothing critical)", () => {
  const gates = HISTORY.slice(0, 4);

  it("is done while the sign-off is prepared, and is a link", () => {
    const steps = line(working("generating_readiness", 3), { gates });
    expect(states(steps)).toEqual(around("sign_off"));
    expect(steps.final_check).toMatchObject({
      state: "done",
      words: "Checked. Nothing critical left open.",
    });
    expect(steps.final_check.to).not.toBeNull();
  });

  it("is done at the sign-off, which has its own count", () => {
    const item = waiting(open("final_readiness"), "awaiting_final_approval", 3);
    const signOff = pending("final_readiness", {}, signOffCounts(0));
    const steps = line(item, { gates: [...gates, signOff] });
    expect(states(steps)).toEqual(around("sign_off"));
    expect(steps.final_check.words).toBe("Nothing critical or major left open.");
  });

  it("claims nothing about findings when the reviews are not read", () => {
    const steps = line(working("generating_readiness", 3), { gates: null });
    expect(steps.final_check).toMatchObject({ state: "done", words: "Checked." });
  });

  it("in a redo, the count of the sign-off that sent it back is not said of the new pass", () => {
    const sentBackSignOff = gate(
      "final_readiness",
      {
        status: "changes_requested",
        ...decidedOn(16, DECIDER),
        decision_payload: { send_back_to: "proposal" },
      },
      signOffCounts(2),
    );
    const steps = line(working("generating_readiness", 3), {
      gates: [...HISTORY, sentBackSignOff],
    });
    expect(steps.final_check).toMatchObject({
      state: "done",
      words: "Checked. Nothing critical left open.",
    });
    expect(steps.sign_off).toMatchObject({ state: "now", words: "Being prepared again now." });
  });

  it("a wait on the provider during a revision is said before the revision", () => {
    const item = working("drafting", 3, { revision_count: 1 });
    const steps = line(item, { gates, tasks: [PROVIDER_RETRY] });
    expect(nowIn(steps)).toEqual(["final_check"]);
    expect(steps.final_check.words).toBe("Waiting on the AI provider.");
  });
});

describe("trail: what the line must not promise", () => {
  it("Documents is still now while this tab sends more files to a bid whose others are read", () => {
    const item = bid({ documents: { total: 2, parsed: 2, failed: 0 } });
    const steps = line(item, { sending: { arrived: 1, of: 3 } });
    expect(steps.documents).toMatchObject({ state: "now", words: "1 of 3 in." });
  });

  // The approved look draws both as links while the compliance review is
  // open: the run has proposed the team and checked the pricing by then, so
  // each page has something to show though its review has not opened.
  it("Team and Pricing are later, and links, once the run has checked them with compliance", () => {
    const item = waiting(complianceOpen(), "awaiting_compliance_review", 2);
    const steps = line(item, { gates: [REQUIREMENTS, pending("compliance_review")] });
    expect(steps.team).toMatchObject({
      state: "later",
      to: `/tenders/${item.id}/team`,
      words: "Proposed. Its review opens after compliance.",
    });
    expect(steps.pricing).toMatchObject({
      state: "later",
      to: `/tenders/${item.id}/commercial`,
      words: "Checked. Its review opens after the team.",
    });
  });

  it("Pricing checked is still no link for a person who may not see pricing", () => {
    const item = waiting(complianceOpen(), "awaiting_compliance_review", 2);
    const steps = line(item, {
      gates: [REQUIREMENTS, pending("compliance_review")],
      actions: NO_PRICING,
    });
    expect(steps.team.to).toBe(`/tenders/${item.id}/team`);
    expect(steps.pricing.to).toBeNull();
  });

  it("Team and Pricing are plain text while the run is still checking them", () => {
    const item = working("running_specialists", 2);
    const steps = line(item, { gates: [REQUIREMENTS] });
    expect(steps.team).toMatchObject({ state: "later", to: null });
    expect(steps.pricing).toMatchObject({ state: "later", to: null });
  });

  it("with the reviews not read, Team and Pricing still say their work is done", () => {
    const item = waiting(complianceOpen(), "awaiting_compliance_review", 2);
    const steps = line(item, { gates: null });
    expect(steps.team.words).toBe("Proposed. Its review opens after compliance.");
    expect(steps.pricing.words).toBe("Checked. Its review opens after the team.");
  });

  it("a run that is over opens no review, so Team and Pricing promise none", () => {
    const item = bid({
      documents: READ,
      phase: PHASE[2],
      run: run({ status: "failed", step: "awaiting_compliance_review", completed_at: on(17) }),
      outcome: outcome("stopped", {
        gate_type: "compliance_review",
        decided_by: VIKRAM.user_id,
        decided_by_name: VIKRAM.display_name,
        decided_at: on(17),
      }),
    });
    const steps = line(item, {
      gates: [
        REQUIREMENTS,
        gate("compliance_review", { status: "rejected", ...decidedOn(17, VIKRAM) }),
      ],
    });
    expect(steps.team).toMatchObject({ state: "later", words: "Proposed." });
    expect(steps.pricing).toMatchObject({ state: "later", words: "Checked." });
  });
});

// Nothing comes later on a closed bid, so a step that was not done says that,
// and never what will happen.
describe("trail: a closed bid", () => {
  const closed = (phase: PhaseNumber, last: Partial<BidRunSummary> | null) =>
    bid({
      status: "withdrawn",
      documents: READ,
      phase: PHASE[phase],
      run: last === null ? null : run({ status: "cancelled", completed_at: on(17), ...last }),
      outcome: last === null ? null : outcome("cancelled"),
    });
  const wordsOf = (steps: Line) => ORDER.slice(1).map((key) => steps[key].words);

  it("says what was not done, when it never got past its documents", () => {
    for (const item of [closed(1, null), closed(1, { step: "extracting_requirements" })]) {
      const steps = line(item, { gates: [] });
      expect(nowIn(steps)).toEqual([]);
      expect(wordsOf(steps)).toEqual([
        "Not confirmed.",
        "Not checked.",
        "Not filled.",
        "Not decided.",
        "Not written.",
        "Not checked.",
        "Not signed off.",
      ]);
    }
  });

  it("says what TenderOS had done by the compliance review the cancel closed", () => {
    const item = closed(2, { step: "awaiting_compliance_review" });
    const gates = [
      REQUIREMENTS,
      gate("compliance_review", {
        status: "rejected",
        ...decidedOn(17, null),
        decision_payload: { closed_by: "run_cancelled" },
      }),
    ];
    const steps = line(item, { gates });
    expect(steps.requirements.state).toBe("done");
    expect(wordsOf(steps).slice(1)).toEqual([
      "Checked, not confirmed.",
      "Proposed, not confirmed.",
      "Checked, not approved.",
      "Not written.",
      "Not checked.",
      "Not signed off.",
    ]);
  });

  it("says that the final check ran, when it did and nobody settled it", () => {
    const item = closed(2, { step: "drafting", revision_count: 1 });
    const steps = line(item, { gates: [REQUIREMENTS, COMPLIANCE, TEAM, PRICING] });
    expect(steps.final_check.words).toBe("Checked, not settled.");
    expect(steps.sign_off.words).toBe("Not signed off.");
  });

  it("says of a step in a redo that it was done once", () => {
    const item = closed(2, { step: "awaiting_compliance_review", send_back_count: 1 });
    const gates = [...HISTORY, signOffSentBack("compliance")];
    const steps = line(item, { gates });
    expect(steps.compliance.words).toMatch(/^Done once, .+\.$/);
    expect(steps.proposal.words).toBe("Drafted once.");
    expect(steps.sign_off.words).toMatch(
      /^Sent back from the sign-off by Meera .* Not signed off\.$/,
    );
  });

  it("promises nothing whatever step its run ended at, and has no step that is now", () => {
    const every: [RunStep, PhaseNumber][] = [
      ["extracting_requirements", 1],
      ["awaiting_requirement_review", 1],
      ["running_specialists", 2],
      ["awaiting_compliance_review", 2],
      ["drafting", 2],
      ["red_teaming", 3],
      ["awaiting_final_approval", 3],
    ];
    for (const [step, phase] of every) {
      const steps = line(closed(phase, { step }), { gates: [REQUIREMENTS] });
      expect(nowIn(steps)).toEqual([]);
      for (const words of wordsOf(steps)) {
        expect(words).not.toMatch(/\b(will|opens|once|after|next|later|until)\b|You confirm/i);
      }
    }
  });
});

describe("redoSentence", () => {
  const holderOf = (item: BidListItemResponse) =>
    bidMoment(item, EVERY, { sending: false, tasks: null }).holder;
  const sentence = (item: BidListItemResponse, gates: readonly GateResponse[] | null) =>
    redoSentence(item, holderOf(item), gates, VIEW);

  it.each<[SignOffStep, string]>([
    ["requirements", "the requirements"],
    ["compliance", "compliance"],
    ["team", "the team"],
    ["pricing", "pricing"],
    ["proposal", "the proposal"],
  ])("says who sent the bid back to %s, and when", (to, words) => {
    expect(sentence(redoing(to), [...HISTORY, signOffSentBack(to)])).toBe(
      `Meera Iyer sent this bid back from the sign-off to ${words} on 16 Dec.`,
    );
  });

  it("says it without a name when the api has none", () => {
    const gates = [...HISTORY, signOffSentBack("compliance", null)];
    expect(sentence(redoing("compliance"), gates)).toBe(
      "This bid was sent back from the sign-off to compliance on 16 Dec.",
    );
  });

  it("says the time when it was sent back today", () => {
    const today = gate("final_readiness", {
      status: "changes_requested",
      ...decidedOn(17, DECIDER),
      decided_at: AT_1012,
      decision_payload: { send_back_to: "compliance" },
    });
    expect(sentence(redoing("compliance"), [...HISTORY, today])).toBe(
      "Meera Iyer sent this bid back from the sign-off to compliance at 10:12 today.",
    );
  });

  it("is null when no redo is going", () => {
    expect(sentence(working("drafting", 2), HISTORY.slice(0, 4))).toBeNull();
    // The sign-off is open again: the redo is over.
    const item = waiting(open("final_readiness"), "awaiting_final_approval", 3);
    const gates = [
      ...HISTORY,
      signOffSentBack("compliance"),
      pending("final_readiness", { gate_id: "gate-2" }),
    ];
    expect(sentence(item, gates)).toBeNull();
  });

  it("is null when the reviews are not read", () => {
    expect(sentence(redoing("compliance"), null)).toBeNull();
  });

  it("is null for a bid with no run", () => {
    const gates = [...HISTORY, signOffSentBack("compliance")];
    expect(sentence(bid({ documents: READ }), gates)).toBeNull();
  });

  it("is null once the bid is signed off", () => {
    const item = signedOff();
    expect(holderOf(item)).toBe("signed_off");
    expect(sentence(item, [...HISTORY, signOffSentBack("compliance")])).toBeNull();
    expect(sentence(item, [...HISTORY, SIGN_OFF])).toBeNull();
  });
});

describe("latest", () => {
  const first = sentBack("compliance_review", 11);
  const second = pending("compliance_review", { gate_id: "gate-2" });

  it("picks the newest review of a kind, in whatever order they are served", () => {
    expect(latest([first, REQUIREMENTS, second], "compliance_review")).toBe(second);
    expect(latest([second, REQUIREMENTS, first], "compliance_review")).toBe(second);
    expect(latest([second, REQUIREMENTS, first], "requirement_review")).toBe(REQUIREMENTS);
  });

  it("is null when there is none of that kind", () => {
    expect(latest([first, second], "resource_selection")).toBeNull();
    expect(latest([], "compliance_review")).toBeNull();
  });
});

describe("checkedOnce", () => {
  it("is false until a compliance review exists", () => {
    expect(checkedOnce(working("running_specialists", 2), [REQUIREMENTS])).toBe(false);
    expect(checkedOnce(bid(), [])).toBe(false);
  });

  it("is true from the first compliance review, whatever came of it", () => {
    const gates = [REQUIREMENTS, pending("compliance_review")];
    expect(checkedOnce(waiting(complianceOpen(), "awaiting_compliance_review", 2), gates)).toBe(
      true,
    );
    // A sign-off redo back at the requirements: the answers of the first pass
    // are still there.
    expect(checkedOnce(working("extracting_requirements", 1), HISTORY)).toBe(true);
  });

  it("with the reviews not read, goes by the run's step", () => {
    expect(checkedOnce(working("drafting", 2), null)).toBe(true);
    expect(checkedOnce(waiting(complianceOpen(), "awaiting_compliance_review", 2), null)).toBe(
      true,
    );
    expect(checkedOnce(working("running_specialists", 2), null)).toBe(false);
    expect(checkedOnce(working("extracting_requirements", 1), null)).toBe(false);
  });
});

describe("liveSummary", () => {
  const stored = SUMMARY.compliance_review;
  const live = { ...stored, needs_judgement_count: 1 };

  it("prefers the counts as they are now on an open review", () => {
    const gates = [pending("compliance_review", {}, { live_summary: live })];
    expect(liveSummary("compliance_review", gates, null)).toEqual(live);
  });

  it("falls back to the counts stored when the review opened", () => {
    expect(liveSummary("compliance_review", [pending("compliance_review")], null)).toEqual(stored);
    const none = [pending("compliance_review", {}, { live_summary: null })];
    expect(liveSummary("compliance_review", none, null)).toEqual(stored);
    const decided = [gate("compliance_review", {}, { live_summary: null })];
    expect(liveSummary("compliance_review", decided, null)).toEqual(stored);
  });

  it("goes by the newest review of the kind", () => {
    const gates = [
      pending("compliance_review", { gate_id: "gate-2" }, { live_summary: live }),
      sentBack("compliance_review", 11),
    ];
    expect(liveSummary("compliance_review", gates, null)).toEqual(live);
  });

  it("uses the bid's own open review when the reviews read has none of the kind", () => {
    const openGate = complianceOpen();
    expect(liveSummary("compliance_review", [], openGate)).toEqual(stored);
    expect(liveSummary("resource_selection", [], openGate)).toBeNull();
    expect(liveSummary("compliance_review", [], null)).toBeNull();
  });
});

describe("whoseAnswers", () => {
  const withLive = (needs: number, closed: number) => [
    pending("compliance_review", {}, { live_summary: liveAnswers(needs, closed) }),
  ];

  it("splits those that are left: this person's own, and a colleague's", () => {
    expect(whoseAnswers(withLive(4, 1), null)).toEqual({ mine: 3, others: 1 });
    expect(whoseAnswers(withLive(4, 0), null)).toEqual({ mine: 4, others: 0 });
  });

  it("goes by the reviews read, and by the bid's own before it is there", () => {
    const openGate = complianceOpen({ closed_needs_judgement_count: 3 });
    expect(whoseAnswers(withLive(4, 1), openGate)).toEqual({ mine: 3, others: 1 });
    expect(whoseAnswers([], openGate)).toEqual({ mine: 1, others: 3 });
    // The review is there, and its counts of this moment are not.
    expect(whoseAnswers([pending("compliance_review")], openGate)).toEqual({ mine: 1, others: 3 });
  });

  it("never has more of them than there are", () => {
    const openGate = complianceOpen({ closed_needs_judgement_count: 9 });
    expect(whoseAnswers([], openGate)).toEqual({ mine: 0, others: 4 });
  });

  it("is nothing when nobody has counted those that are left", () => {
    const older = { ...SUMMARY.compliance_review, needs_judgement_count: undefined };
    expect(whoseAnswers([pending("compliance_review", {}, { summary: older })], null)).toBeNull();
    expect(whoseAnswers([], null)).toBeNull();
    // No compliance review is open, and the one that is says nothing of answers.
    expect(whoseAnswers([COMPLIANCE], open("resource_selection"))).toEqual({ mine: 4, others: 0 });
  });
});

describe("redoReopens", () => {
  it("the two tables are the api's", () => {
    expect(REDO_REOPENS).toEqual({
      requirements: ["requirement_review", "compliance_review", "resource_selection"],
      compliance: ["compliance_review"],
      team: ["resource_selection"],
      pricing: ["commercial_approval"],
      proposal: [],
    });
    expect(REDO_ALWAYS_REOPENS).toEqual(["finding_resolution", "final_readiness"]);
  });

  const TYPES: readonly GateType[] = [
    "commercial_approval",
    "compliance_review",
    "cost_budget",
    "final_readiness",
    "finding_resolution",
    "requirement_review",
    "resource_selection",
  ];
  // Sent back to requirements: requirements, compliance and team open again.
  // To compliance, team or pricing: only that review. To the proposal: none.
  // The final check and the sign-off open again every time.
  const OPENS: Readonly<Record<SignOffStep, readonly GateType[]>> = {
    requirements: [
      "requirement_review",
      "compliance_review",
      "resource_selection",
      "finding_resolution",
      "final_readiness",
    ],
    compliance: ["compliance_review", "finding_resolution", "final_readiness"],
    team: ["resource_selection", "finding_resolution", "final_readiness"],
    pricing: ["commercial_approval", "finding_resolution", "final_readiness"],
    proposal: ["finding_resolution", "final_readiness"],
  };

  it.each(SIGN_OFF_STEPS.flatMap((step) => TYPES.map((type) => [step, type] as const)))(
    "sent back to %s: %s",
    (step, type) => {
      expect(redoReopens(step, type)).toBe(OPENS[step].includes(type));
    },
  );
});

describe("trail: when the reviews are not read", () => {
  const plain = (steps: Line) => {
    for (const key of ORDER) {
      expect(steps[key].words, key).not.toBe("");
      expect(steps[key].words, key).not.toMatch(/undefined|null|NaN/);
    }
  };

  it("a bid with no run reads as it does with them", () => {
    const item = bid({ documents: { total: 3, parsed: 2, failed: 0 } });
    expect(line(item, { gates: null })).toEqual(line(item, { gates: [] }));
  });

  it("a working bid is done up to the run's step", () => {
    const steps = line(working("drafting", 2), { gates: null });
    expect(states(steps)).toEqual(around("proposal"));
    expect(steps.proposal.words).toBe("Being drafted now.");
    plain(steps);
  });

  it("an open review still has the bid's own counts and people", () => {
    const mine = line(waiting(complianceOpen(), "awaiting_compliance_review", 2), {
      gates: null,
    });
    expect(states(mine)).toEqual(around("compliance"));
    expect(mine.compliance.words).toBe("34 met. Four are waiting for you.");
    plain(mine);

    const other = waiting(requirementsOpen(theirs(ASHA)), "awaiting_requirement_review", 1);
    expect(line(other, { gates: null }).requirements.words).toBe(
      "38 found, 24 of them mandatory. With Asha Rao since 10:12 today.",
    );
  });

  it("a failed run still keeps its step as now, in alarm", () => {
    const steps = line(failed("red_teaming", 3), { gates: null });
    expect(states(steps)).toEqual(around("final_check"));
    expect(inAlarm(steps)).toEqual(["final_check"]);
    plain(steps);
  });

  it("a signed-off bid is done from end to end", () => {
    const steps = line(signedOff(), { gates: null });
    expect(states(steps)).toEqual(ORDER.map(() => "done"));
    plain(steps);
  });
});
