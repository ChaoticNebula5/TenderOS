import type { Page, Route } from "@playwright/test";

import { bidItem, istAt } from "./madeUpBids.js";
import type { MadeUpBid } from "./madeUpBids.js";
import type { Role } from "./people.js";

// One bid's page, made up in this browser, so that a state of the Bid page
// does not need a run and its reviews on the server. madeUpBids.ts answers the
// list of bids; this answers every read the page makes of one bid: the bid,
// its documents, its run's reviews and tasks, the background checks, and what
// "Start with this one" reads. Who is signed in and the table of roles are
// the real api's.
//
// One review is written once. The one that is "pending" is the open review in
// the reviews read and the bid read's open_gate, so the two cannot disagree.
//
// The run's stream is never answered: it stays connecting, and no message
// moves the page while a state is checked.

// The api knows no bid by this id, so the page opens on "This bid is not
// here" until a state's answers are in place.
export const BID_ID = "00000000-0000-4000-8000-000000000001";
export const BID_PATH = `/tenders/${BID_ID}`;
const RUN_ID = `${BID_ID}-run`;

// The look's own afternoon: 16 days before the bid in it is due.
export const LOOK_DAY = new Date("2026-12-23T14:00:00+05:30");

export type Person = { name: string; me?: true; role?: Role };

export type ReviewType =
  | "commercial_approval"
  | "compliance_review"
  | "cost_budget"
  | "final_readiness"
  | "finding_resolution"
  | "requirement_review"
  | "resource_selection";

export type MadeUpReview = {
  type: ReviewType;
  status: "pending" | "approved" | "changes_requested" | "rejected";
  // The counts from when it opened, as the api names them for this review.
  summary: Record<string, unknown>;
  // The counts as they are now, on a pending review. Left out: the summary.
  live?: Record<string, unknown>;
  // Pending: who can decide, and since when: [days ago, "HH:MM" IST].
  deciders?: Person[];
  since?: [number, string];
  // Decided: who, when, and what they wrote.
  by?: Person;
  when?: [number, string];
  notes?: string;
  // The sign-off sent back: the step it went back to.
  sendBackTo?: "requirements" | "compliance" | "team" | "pricing" | "proposal";
};

export type MadeUpFile = {
  name: string;
  kind?: string;
  pages?: number;
  sheets?: number;
  // "parsed" unless said.
  status?: "parsing" | "failed";
  failure?: { code: string; message: string };
  // A running extraction has the file on its list.
  beingRead?: true;
};

export type MadeUpTask = {
  // A retry that is waiting, due at this time today; the provider's or not.
  retryAt?: string;
  provider?: true;
};

// One requirement and TenderOS's answer to it.
export type MadeUpAnswer = {
  code: string;
  mandatory: boolean;
  status: string;
  why?: string;
  // TenderOS could not match the requirement to its page.
  checkFailed?: true;
};

// One finding of the pricing check, in the api's own words.
export type MadeUpFinding = { severity: "critical" | "major" | "minor"; note: string };

export type MadeUpBidPage = {
  bid: MadeUpBid;
  // The day and time the browser's clock is held at. Left out: LOOK_DAY.
  today?: Date;
  number?: string;
  // The bid's files. Its document counts are counted from them.
  files?: MadeUpFile[];
  // The run's reviews, oldest first.
  reviews?: MadeUpReview[];
  // The run's times today, "HH:MM" IST, and its revisions so far.
  startedAt?: string;
  endedAt?: string;
  revisions?: number;
  tasks?: MadeUpTask[];
  // A check after a change to the bid's knowledge.
  check?: "running" | "failed";
  answers?: MadeUpAnswer[];
  findings?: MadeUpFinding[];
  // The tender's sentence for the answer to start with.
  sentence?: { file: string; page: number; of: number; text: string };
};

// The look's bid and its people. Asha is whoever is signed in.
const ASHA: Person = { name: "Asha Rao", me: true, role: "bid_manager" };
const VIKRAM: Person = { name: "Vikram Menon", role: "commercial_reviewer" };
const MEERA: Person = { name: "Meera Iyer", role: "approver" };
const DEV: Person = { name: "Dev Kapoor", role: "admin" };
const KAVYA: Person = { name: "Kavya Nair", role: "bid_manager" };

const KMRC: MadeUpBid = {
  name: "Signalling and telecom works, Phase 2",
  client: "Kaveri Metro Rail Corporation",
  value: "960000000.00",
  due: [16, "15:00"],
};
const NUMBER = "KMRC/S&T/2026/14";
// Thirteen days on, three days before it is due; and the day after that.
const JAN_5 = new Date("2027-01-05T14:00:00+05:30");
const JAN_6 = new Date("2027-01-06T14:00:00+05:30");

const RFP: MadeUpFile = { name: "KMRC_RFP.pdf", pages: 240 };
const ANNEXURE_A: MadeUpFile = { name: "Annexure_A_eligibility.pdf", pages: 7 };
const RATES: MadeUpFile = { name: "RateSchedule_2026.xlsx", sheets: 4 };
const THREE_FILES = [RFP, ANNEXURE_A, RATES];
// 312 pages in all.
const SIX_FILES: MadeUpFile[] = [
  RFP,
  ANNEXURE_A,
  { name: "Annexure_B_drawings.pdf", pages: 41 },
  { name: "Corrigendum_1.pdf", pages: 6 },
  { name: "Technical_specification.pdf", pages: 18 },
  RATES,
];

// 38 answers: 34 met, two partly met, one with no evidence (REQ-014, the
// first mandatory one that can stop the sign-off) and one to clarify.
const NOT_MET: Record<number, [string, string]> = {
  7: ["partially_compliant", "The certificate covers two of the three sites."],
  14: ["evidence_unavailable", "Nothing in your library names a subcontractor."],
  21: ["clarification_required", "The tender does not say which year's turnover it means."],
  30: ["partially_compliant", "The project named is smaller than the one asked for."],
};
const ANSWERS: MadeUpAnswer[] = Array.from({ length: 38 }, (_, i) => {
  const [status, why] = NOT_MET[i + 1] ?? ["fully_compliant", undefined];
  return { code: `REQ-${String(i + 1).padStart(3, "0")}`, mandatory: i < 24, status, why };
});

const decided = (
  type: ReviewType,
  summary: Record<string, unknown>,
  daysAgo: number,
  by: Person = ASHA,
): MadeUpReview => ({ type, status: "approved", summary, by, when: [daysAgo, "11:30"] });

const REQUIREMENTS = {
  requirement_count: 38,
  mandatory_count: 24,
  unverified_mandatory_count: 0,
  submission_item_count: 6,
  clarification_count: 1,
  mandatory_not_verified_yet_count: 0,
  mandatory_verification_failed_count: 0,
};
const COMPLIANCE = {
  compliance_entry_count: 38,
  pending_count: 4,
  high_risk_count: 1,
  status_counts: {
    fully_compliant: 34,
    partially_compliant: 2,
    evidence_unavailable: 1,
    clarification_required: 1,
  },
  needs_judgement_count: 4,
};
const TEAM = {
  role_count: 9,
  candidate_count: 21,
  unselected_count: 12,
  unselected_role_count: 0,
  archived_selected_count: 0,
};
const PRICING = { finding_count: 2, pending_count: 2, critical_count: 1 };
const FINAL_CHECK = { open_finding_count: 0, critical_count: 0 };
const SIGN_OFF = {
  ready: true,
  blockers: [],
  counts: {
    requirements_total: 38,
    requirements_completed: 38,
    mandatory_requirements_unresolved: 0,
    compliance_decisions_awaiting_approval: 0,
    requirements_lacking_valid_evidence: 0,
    critical_major_redteam_findings: 0,
    missing_submission_artefacts: 0,
    commercial_findings_open: 0,
    resource_gaps: 0,
    proposal_claims_needing_review: 0,
    open_clarifications: 0,
  },
  degraded_stages: [],
};

// Every review before the sign-off, decided, the last one `daysAgo` ago: the
// requirements on 19 Dec, compliance on 23 Dec, the team on 28 Dec, pricing on
// 30 Dec and the final check on 2 Jan when `daysAgo` is 3.
const upToTheSignOff = (daysAgo: number): MadeUpReview[] => [
  decided("requirement_review", REQUIREMENTS, daysAgo + 14),
  decided("compliance_review", COMPLIANCE, daysAgo + 10),
  decided("resource_selection", TEAM, daysAgo + 5),
  decided("commercial_approval", PRICING, daysAgo + 3, VIKRAM),
  decided("finding_resolution", FINAL_CHECK, daysAgo),
];

const signedOff = (daysAgo: number): MadeUpReview => ({
  type: "final_readiness",
  status: "approved",
  summary: SIGN_OFF,
  by: MEERA,
  when: [daysAgo, "16:20"],
  notes: "Pricing holds and every mandatory answer has its proof. Good to go.",
});

const spendCap = (deciders: Person[]): MadeUpBidPage => ({
  bid: {
    ...KMRC,
    phase: 2,
    run: { status: "waiting_for_human", step: "awaiting_cost_budget_review" },
  },
  today: new Date("2026-12-23T15:10:00+05:30"),
  number: NUMBER,
  files: SIX_FILES,
  reviews: [
    decided("requirement_review", REQUIREMENTS, 4),
    {
      type: "cost_budget",
      status: "pending",
      summary: { accumulated_cost_usd: 25.62, budget_usd: 25, overage_usd: 0.62 },
      deciders,
      since: [0, "15:02"],
    },
  ],
});

const working = (tasks: MadeUpTask[]): MadeUpBidPage => ({
  bid: {
    ...KMRC,
    run: {
      status: "running",
      step: "extracting_requirements",
      extraction: { done: 12, total: 30 },
    },
  },
  today: new Date("2026-12-23T14:25:00+05:30"),
  number: NUMBER,
  // As the look has it: the two documents are on the extraction's list, and
  // the workbook is kept for the pricing check. While the extraction waits to
  // try again no file is being read, as the api answers it: it counts a
  // running task's files only. The look draws the two as being read then.
  files: THREE_FILES.map((file) =>
    file.sheets === undefined && tasks.length === 0 ? { ...file, beingRead: true } : file,
  ),
  startedAt: "14:19",
  tasks,
});

// The sign-off with three things in its way, in the api's own words
// (readiness_wording.py).
const BLOCKED = {
  ...SIGN_OFF,
  ready: false,
  blockers: [
    {
      category: "unresolved_mandatory_requirement",
      reason: "no_evidence",
      target_type: "requirement",
      target_id: null,
      message:
        "REQ-014 is mandatory and no evidence was found for it. Add evidence, or decide it on the Compliance page.",
    },
    {
      category: "role_with_no_selected_candidate",
      target_type: "role",
      target_id: null,
      message: "'Signalling lead' has nobody selected.",
    },
    {
      category: "missing_mandatory_submission_item",
      target_type: "submission_item",
      target_id: null,
      message: "'Bid security declaration' is required and missing.",
    },
  ],
  counts: {
    ...SIGN_OFF.counts,
    requirements_completed: 37,
    mandatory_requirements_unresolved: 1,
    missing_submission_artefacts: 1,
    resource_gaps: 1,
  },
};

// One made-up bid for each state of the Bid page that screens.ts checks. The
// thirteen the look shows carry its own data, so the built page can be set
// beside it.
export const BID_PAGES = {
  // The three other reviews that are this person's and have something to
  // start with: a requirement that failed its check, a critical finding and
  // the first of three blockers.
  requirementsYours: {
    bid: {
      ...KMRC,
      run: { status: "waiting_for_human", step: "awaiting_requirement_review" },
    },
    number: NUMBER,
    files: SIX_FILES,
    reviews: [
      {
        type: "requirement_review",
        status: "pending",
        summary: {
          ...REQUIREMENTS,
          unverified_mandatory_count: 1,
          mandatory_verification_failed_count: 1,
        },
        deciders: [ASHA, KAVYA, DEV],
        since: [0, "10:12"],
      },
    ],
    answers: ANSWERS.map((one) =>
      one.code === "REQ-009" ? { ...one, checkFailed: true as const } : one,
    ),
    sentence: {
      file: "KMRC_RFP.pdf",
      page: 41,
      of: 240,
      text: "The Bidder shall keep its bid valid for 180 days from the date the bids are opened.",
    },
  },
  pricingYours: {
    bid: {
      ...KMRC,
      phase: 2,
      run: { status: "waiting_for_human", step: "awaiting_commercial_approval" },
    },
    number: NUMBER,
    files: SIX_FILES,
    reviews: [
      decided("requirement_review", REQUIREMENTS, 6),
      decided("compliance_review", COMPLIANCE, 3),
      decided("resource_selection", TEAM, 1),
      {
        type: "commercial_approval",
        status: "pending",
        summary: PRICING,
        deciders: [ASHA, VIKRAM, MEERA, DEV],
        since: [0, "10:12"],
      },
    ],
    // The critical one is the second: it is still the one to start with.
    findings: [
      { severity: "major", note: "'Cable trays, Phase 2 depots' has no unit cost recorded." },
      {
        severity: "critical",
        note: "'Telecom works, lot 3' is priced in 'USD', but the sheet's other line items use 'INR'.",
      },
    ],
  },
  signOffYours: {
    bid: {
      ...KMRC,
      due: [3, "15:00"],
      phase: 3,
      run: { status: "waiting_for_human", step: "awaiting_final_approval" },
    },
    today: JAN_5,
    number: NUMBER,
    files: SIX_FILES,
    reviews: [
      ...upToTheSignOff(3),
      {
        type: "final_readiness",
        status: "pending",
        summary: BLOCKED,
        deciders: [ASHA, MEERA, DEV],
        since: [0, "10:12"],
      },
    ],
  },
  // A compliance review that is this person's: 01 in the look.
  yours: {
    bid: {
      ...KMRC,
      phase: 2,
      run: { status: "waiting_for_human", step: "awaiting_compliance_review" },
    },
    number: NUMBER,
    files: SIX_FILES,
    reviews: [
      decided("requirement_review", REQUIREMENTS, 4),
      {
        type: "compliance_review",
        status: "pending",
        summary: COMPLIANCE,
        deciders: [ASHA, VIKRAM, MEERA, DEV],
        since: [0, "10:12"],
      },
    ],
    answers: ANSWERS,
    sentence: {
      file: "KMRC_RFP.pdf",
      page: 67,
      of: 240,
      text: "The Bidder shall name every subcontractor proposed for the telecom works and attach its written consent.",
    },
  },
  // The sign-off, with two people who can decide: 10 in the look.
  theirs: {
    bid: {
      ...KMRC,
      due: [3, "15:00"],
      phase: 3,
      run: { status: "waiting_for_human", step: "awaiting_final_approval" },
    },
    today: JAN_5,
    number: NUMBER,
    files: SIX_FILES,
    reviews: [
      ...upToTheSignOff(3),
      {
        type: "final_readiness",
        status: "pending",
        summary: SIGN_OFF,
        deciders: [MEERA, DEV],
        since: [0, "10:12"],
      },
    ],
  },
  // Pricing, with four who can decide, for a role that does not see pricing;
  // a long name, no value and no deadline: 11 in the look.
  limited: {
    bid: {
      name: "Supply, installation, testing and commissioning of an integrated security and surveillance system for 42 stations, Phase 2 (re-tender)",
      client: "Kaveri Metro Rail Corporation",
      due: null,
      phase: 2,
      run: { status: "waiting_for_human", step: "awaiting_commercial_approval" },
    },
    files: SIX_FILES,
    reviews: [
      decided("requirement_review", REQUIREMENTS, 6, KAVYA),
      decided("compliance_review", COMPLIANCE, 3, KAVYA),
      decided("resource_selection", TEAM, 1, KAVYA),
      {
        type: "commercial_approval",
        status: "pending",
        summary: PRICING,
        deciders: [KAVYA, VIKRAM, MEERA, DEV],
        since: [0, "10:12"],
      },
    ],
  },
  // No file yet: 02 in the look. Sending starts from it: 03.
  empty: { bid: KMRC, number: NUMBER },
  reading: {
    bid: KMRC,
    number: NUMBER,
    files: [RFP, ANNEXURE_A, { ...RATES, status: "parsing" }],
  },
  // 04 in the look.
  badFile: {
    bid: KMRC,
    number: NUMBER,
    files: [
      {
        name: "Annexure_B_drawings.pdf",
        status: "failed",
        failure: {
          code: "FILE_PROTECTED",
          message: "The file is password-protected. Upload a copy without a password.",
        },
      },
      ...THREE_FILES,
    ],
  },
  // 05 in the look.
  ready: { bid: KMRC, number: NUMBER, files: THREE_FILES },
  deadlinePassed: { bid: { ...KMRC, due: [-2, "15:00"] }, number: NUMBER, files: THREE_FILES },
  // 06 and 07 in the look.
  working: working([]),
  slow: working([{ retryAt: "14:33", provider: true }]),
  // 08 in the look, and the same review for a person who cannot decide it.
  spendMine: spendCap([ASHA, MEERA, DEV]),
  spendTheirs: spendCap([MEERA, DEV]),
  // 09 in the look.
  failed: {
    bid: {
      ...KMRC,
      run: { status: "failed", step: "extracting_requirements" },
      outcome: { kind: "failed", code: "TIMED_OUT" },
    },
    number: NUMBER,
    files: THREE_FILES,
    startedAt: "01:44",
    endedAt: "02:14",
  },
  cancelled: {
    bid: {
      ...KMRC,
      phase: 2,
      run: { status: "cancelled", step: "running_specialists" },
      outcome: { kind: "cancelled" },
    },
    number: NUMBER,
    files: SIX_FILES,
    reviews: [decided("requirement_review", REQUIREMENTS, 4)],
    endedAt: "11:40",
  },
  // A reviewer stopped the bid at the pricing review.
  stopped: {
    bid: {
      ...KMRC,
      phase: 2,
      run: { status: "failed", step: "awaiting_commercial_approval" },
      outcome: { kind: "stopped" },
    },
    number: NUMBER,
    files: SIX_FILES,
    reviews: [
      decided("requirement_review", REQUIREMENTS, 12),
      decided("compliance_review", COMPLIANCE, 8),
      decided("resource_selection", TEAM, 4),
      {
        type: "commercial_approval",
        status: "rejected",
        summary: PRICING,
        by: VIKRAM,
        when: [2, "16:05"],
        notes:
          "The rate schedule prices the telecom works below our floor. Not one to bid on as it stands.",
      },
    ],
  },
  // An older run that ended when its compliance review asked for changes.
  sentBack: {
    bid: {
      ...KMRC,
      phase: 2,
      run: { status: "changes_requested", step: "awaiting_compliance_review" },
      outcome: { kind: "changes_requested" },
    },
    number: NUMBER,
    files: SIX_FILES,
    reviews: [
      decided("requirement_review", REQUIREMENTS, 8),
      {
        type: "compliance_review",
        status: "changes_requested",
        summary: COMPLIANCE,
        by: VIKRAM,
        when: [3, "12:10"],
        notes: "Three answers cite the 2024 certificate, which has lapsed. Add the renewal first.",
      },
    ],
  },
  // The sign-off sent back to compliance, which TenderOS is doing again.
  redo: {
    bid: {
      ...KMRC,
      due: [3, "15:00"],
      phase: 2,
      run: { status: "running", step: "running_specialists" },
    },
    today: JAN_5,
    number: NUMBER,
    files: SIX_FILES,
    reviews: [
      ...upToTheSignOff(3),
      {
        type: "final_readiness",
        status: "changes_requested",
        summary: SIGN_OFF,
        by: MEERA,
        when: [1, "16:20"],
        notes: "REQ-014 still names no subcontractor. Settle that before I sign.",
        sendBackTo: "compliance",
      },
    ],
  },
  // 12 in the look.
  signedOff: {
    bid: {
      ...KMRC,
      due: [2, "15:00"],
      phase: 3,
      run: { status: "completed", step: "awaiting_final_approval" },
      outcome: { kind: "signed_off", by: "Meera Iyer", daysAgo: 1 },
    },
    today: JAN_6,
    number: NUMBER,
    files: SIX_FILES,
    reviews: [...upToTheSignOff(4), signedOff(1)],
  },
  // 13 in the look.
  closed: {
    bid: {
      ...KMRC,
      due: [2, "15:00"],
      status: "submitted",
      phase: 3,
      run: { status: "completed", step: "awaiting_final_approval" },
      outcome: { kind: "signed_off", by: "Meera Iyer", daysAgo: 1 },
    },
    today: JAN_6,
    number: NUMBER,
    files: SIX_FILES,
    reviews: [...upToTheSignOff(4), signedOff(1)],
  },
} satisfies Record<string, MadeUpBidPage>;

type Me = {
  user: { id: string };
  memberships: { organization_id: string; role: Role; actions: string[] }[];
};

// readsPrices: the role shown may read pricing, from the api's own table.
type Seen = { me: { id: string }; organisation: string; today: Date; readsPrices: boolean };

const personId = (person: Person, seen: Seen) =>
  person.me ? seen.me.id : `made-up-${person.name.toLowerCase().replaceAll(" ", "-")}`;

function gateOf(review: MadeUpReview, n: number, seen: Seen) {
  const pending = review.status === "pending";
  const deciders = (review.deciders ?? []).map((one) => ({
    user_id: personId(one, seen),
    display_name: one.name,
    role: one.role ?? "approver",
  }));
  const [sinceDays, sinceTime] = review.since ?? [review.when?.[0] ?? 0, "09:00"];
  // As the api leaves out the note of a decision about the prices.
  const aboutPrices = review.type === "commercial_approval" || review.sendBackTo === "pricing";
  const withheld = aboutPrices && review.notes !== undefined && !seen.readsPrices;
  const payload: Record<string, unknown> = { notes: withheld ? null : (review.notes ?? null) };
  if (review.sendBackTo) payload.send_back_to = review.sendBackTo;
  return {
    gate_id: `${BID_ID}-gate-${n}`,
    workflow_run_id: RUN_ID,
    gate_type: review.type,
    status: review.status,
    targets: [],
    allowed_decisions: !pending
      ? []
      : review.type === "cost_budget"
        ? ["approve", "reject"]
        : ["approve", "reject", "request_changes"],
    decision_payload: pending ? null : payload,
    note_restricted_to: withheld ? "pricing" : null,
    decided_by: review.by ? personId(review.by, seen) : null,
    decided_by_name: review.by?.name ?? null,
    decided_by_role: review.by ? (review.by.role ?? "bid_manager") : null,
    deciders,
    can_decide: pending && (review.deciders ?? []).some((one) => one.me),
    requested_at: istAt(seen.today, -sinceDays, sinceTime),
    decided_at: pending || !review.when ? null : istAt(seen.today, -review.when[0], review.when[1]),
    reopened_from_gate_id: null,
    send_back_number: null,
    summary: review.summary,
    live_summary:
      pending && review.type !== "final_readiness" ? (review.live ?? review.summary) : null,
  };
}

type Gate = ReturnType<typeof gateOf>;

// The bid read's open review: the pending one, with the sign-off's summary
// cut down to its counts, as the api serves it there.
function openGateOf(gates: Gate[]) {
  const gate = gates.find((one) => one.status === "pending");
  if (gate === undefined) return null;
  const summary =
    gate.gate_type === "final_readiness"
      ? {
          ready: gate.summary.ready,
          blocker_count: (gate.summary.blockers as unknown[]).length,
          counts: gate.summary.counts,
        }
      : gate.summary;
  return {
    gate_id: gate.gate_id,
    gate_type: gate.gate_type,
    requested_at: gate.requested_at,
    deciders: gate.deciders,
    can_decide: gate.can_decide,
    summary,
  };
}

// The review an ended run's outcome is about.
const DECIDING: Record<string, Gate["status"]> = {
  signed_off: "approved",
  changes_requested: "changes_requested",
  stopped: "rejected",
};

function documentOf(file: MadeUpFile, n: number, seen: Seen) {
  const failed = file.status === "failed";
  const parsed = file.status === undefined;
  return {
    id: `${BID_ID}-file-${n}`,
    tender_id: BID_ID,
    organization_id: seen.organisation,
    side: "client",
    doc_type: file.kind ?? (file.sheets === undefined ? "rfp" : "pricing_workbook"),
    filename: file.name,
    sha256: "made-up",
    mime_type: "application/pdf",
    file_size_bytes: 4096,
    page_count: file.pages ?? null,
    parse_status: failed ? "failed" : parsed ? "parsed" : "parsing",
    version: 1,
    created_at: istAt(seen.today, 0, "09:10"),
    sheet_count: file.sheets ?? null,
    uploaded_by: seen.me.id,
    uploaded_by_name: "Asha Rao",
    kind_set_by: null,
    kind_set_by_name: null,
    kind_set_at: null,
    extraction_state: parsed ? "not_read" : "not_parsed",
    parts_total: null,
    parts_unread: null,
    being_read: file.beingRead ?? false,
    failure_code: failed ? (file.failure?.code ?? "FILE_UNREADABLE") : null,
    failure_message: failed ? (file.failure?.message ?? "The file could not be opened.") : null,
    is_current: true,
    superseded_at: null,
    supersedes_document_id: null,
    superseded_by_document_id: null,
  };
}

function bidOf(made: MadeUpBidPage, gates: Gate[], seen: Seen) {
  const files = made.files ?? [];
  const documents = {
    total: files.length,
    parsed: files.filter((file) => file.status === undefined).length,
    failed: files.filter((file) => file.status === "failed").length,
  };
  const base = bidItem({ ...made.bid, documents }, 0, seen.me, seen.today);
  const kind = base.outcome?.kind;
  const deciding =
    kind === undefined ? undefined : gates.findLast((gate) => gate.status === DECIDING[kind]);
  return {
    ...base,
    organization_id: seen.organisation,
    tender_number: made.number ?? null,
    run: base.run && {
      ...base.run,
      id: RUN_ID,
      revision_count: made.revisions ?? 0,
      started_at: istAt(seen.today, 0, made.startedAt ?? "09:30"),
      // Ended at a time today, or when the review that ended it was decided.
      completed_at: made.endedAt
        ? istAt(seen.today, 0, made.endedAt)
        : (deciding?.decided_at ?? null),
    },
    open_gate: openGateOf(gates),
    outcome:
      base.outcome && deciding
        ? {
            ...base.outcome,
            gate_type: deciding.gate_type,
            decided_by: deciding.decided_by,
            decided_by_name: deciding.decided_by_name,
            decided_at: deciding.decided_at,
          }
        : base.outcome,
  };
}

function taskOf(task: MadeUpTask, n: number, seen: Seen) {
  return {
    id: `${BID_ID}-task-${n}`,
    workflow_run_id: RUN_ID,
    task_key: `made-up-${n}`,
    task_type: "requirement_extraction",
    assigned_agent: "requirement_extraction",
    status: "failed",
    priority: 0,
    attempt_count: 1,
    max_attempts: 3,
    error_code: null,
    created_at: istAt(seen.today, 0, "09:30"),
    started_at: istAt(seen.today, 0, "09:30"),
    completed_at: null,
    retry_due_at: task.retryAt ? istAt(seen.today, 0, task.retryAt) : null,
    retrying: true,
    waiting_on_provider: task.provider ?? false,
    progress_done: null,
    progress_total: null,
  };
}

const requirementId = (code: string) => `${BID_ID}-${code}`;

function requirementOf(answer: MadeUpAnswer, seen: Seen) {
  return {
    id: requirementId(answer.code),
    tender_id: BID_ID,
    display_code: answer.code,
    requirement_text: `Requirement ${answer.code}`,
    category: "technical",
    mandatory: answer.mandatory,
    source_chunk_id: `${BID_ID}-chunk`,
    citations: [],
    confidence: 0.9,
    verified: !answer.checkFailed,
    verification_checked_at: istAt(seen.today, -5, "09:00"),
    human_reviewed: true,
    rejected_at: null,
    compliance_checked: true,
    source_marked_at: null,
    source_mark_reason: null,
    created_at: istAt(seen.today, -5, "09:00"),
    updated_at: istAt(seen.today, -5, "09:00"),
  };
}

function complianceOf(answer: MadeUpAnswer, seen: Seen) {
  return {
    id: `${requirementId(answer.code)}-answer`,
    requirement_id: requirementId(answer.code),
    status: answer.status,
    reasoning_summary: answer.why ?? null,
    automated_status: answer.status,
    automated_reasoning_summary: answer.why ?? null,
    decided_by: "analysis",
    confidence: 0.9,
    human_approved: false,
    requirement_changed_at: null,
    analysis_for_current_wording: true,
    last_evaluated_at: istAt(seen.today, 0, "10:00"),
    updated_at: istAt(seen.today, 0, "10:00"),
  };
}

function findingOf(finding: MadeUpFinding, n: number, seen: Seen) {
  return {
    id: `${BID_ID}-finding-${n}`,
    tender_id: BID_ID,
    pricing_document_id: null,
    finding_type: "wrong_total",
    item_a_ref: null,
    item_b_ref: null,
    delta: null,
    severity: finding.severity,
    note: finding.note,
    resolved: false,
    created_at: istAt(seen.today, 0, "10:00"),
  };
}

function claimOf(status: "running" | "failed", seen: Seen) {
  const failed = status === "failed";
  return {
    id: `${BID_ID}-claim`,
    knowledge_item_id: `${BID_ID}-item`,
    item_title: "ISO 27001 certificate",
    state_version: 2,
    attempt: 1,
    status,
    started_at: istAt(seen.today, 0, "13:50"),
    completed_at: null,
    failed_at: failed ? istAt(seen.today, 0, "13:52") : null,
    failure_code: failed ? "INTERNAL_ERROR" : null,
    failure_message: failed ? "The change could not be applied." : null,
    blocks_readiness: failed,
    can_rerun: failed,
    rerun_operation_id: null,
  };
}

const under = (rest: string) => (url: URL) => url.pathname === `/api/tenders/${BID_ID}${rest}`;
const ofRun = (rest: string) => (url: URL) =>
  url.pathname === `/api/workflow-runs/${RUN_ID}${rest}`;

// Opens the page again on this bid.
//
// `role` changes Asha's role in the organisation shown; what that role may do
// is the api's own table's answer, not a list kept here.
// `reads` says what a read comes to: the bid's "never" leaves the page
// loading and "fails" is the first read failing; "documents" or "reviews"
// names the one part that fails while the rest loads.
// `sends`: this tab's first file arrives, and the others go to the api at the
// speed the state set (madeUpUploads.ts, slowUploads).
// `decide`: a decision on a made-up review is answered here. It changes
// `made` to the bid as it is after the decision, and the answer is that
// review as it then reads.
//
// Every read is answered from `made` as it is at that moment, so a test that
// changes it afterwards is a bid that moved.
export async function showBid(
  page: Page,
  made: MadeUpBidPage,
  {
    role,
    reads = "all",
    sends,
    decide,
  }: {
    role?: Role;
    reads?: "all" | "never" | "fails" | "documents fail" | "reviews fail";
    sends?: "first arrives";
    decide?: () => void;
  } = {},
): Promise<void> {
  const today = made.today ?? LOOK_DAY;
  const seen: Seen = {
    me: { id: "made-up-me" },
    organisation: "made-up",
    today,
    readsPrices: true,
  };
  const gates = () => (made.reviews ?? []).map((review, n) => gateOf(review, n, seen));

  await page.route("**/api/auth/me", async (route) => {
    const response = await route.fetch();
    const json = (await response.json()) as Me;
    const [here, ...more] = json.memberships;
    seen.me = json.user;
    seen.organisation = here.organization_id;
    if (role === undefined) return route.fulfill({ response, json });
    const table = await page.request.get("/api/auth/role-permissions", {
      headers: { Authorization: (await route.request().allHeaders()).authorization },
    });
    const rows = (await table.json()) as { role: Role; actions: string[] }[];
    const actions = rows.find((row) => row.role === role)?.actions ?? [];
    seen.readsPrices = actions.includes("view_pricing");
    await route.fulfill({
      response,
      json: { ...json, memberships: [{ ...here, role, actions }, ...more] },
    });
  });

  await page.route(under(""), async (route: Route) => {
    if (route.request().method() !== "GET") return route.fallback();
    if (reads === "never") return;
    if (reads === "fails") return route.fulfill({ status: 500, json: {} });
    await route.fulfill({ json: bidOf(made, gates(), seen) });
  });

  let sent = 0;
  await page.route(under("/documents"), async (route: Route) => {
    const files = (made.files ?? []).map((file, n) => documentOf(file, n, seen));
    if (route.request().method() === "GET") {
      if (reads === "documents fail") return route.fulfill({ status: 500, json: {} });
      return route.fulfill({ json: files });
    }
    if (sends !== "first arrives") return route.fallback();
    sent += 1;
    if (sent > 1) return route.continue();
    await route.fulfill({
      status: 201,
      json: documentOf({ name: "made-up.pdf", status: "parsing" }, 99, seen),
    });
  });

  await page.route(ofRun("/gates"), (route) =>
    reads === "reviews fail"
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: gates() }),
  );
  await page.route(ofRun("/tasks"), (route) =>
    route.fulfill({ json: (made.tasks ?? []).map((task, n) => taskOf(task, n, seen)) }),
  );
  await page.route(ofRun("/events/ticket"), (route) =>
    route.fulfill({ json: { ticket: "made-up", expires_in_seconds: 60 } }),
  );
  // Never answered: the stream stays connecting.
  await page.route(ofRun("/events/stream"), () => {});
  await page.route(
    (url) => url.pathname.startsWith(`/api/gates/${BID_ID}-gate-`),
    async (route) => {
      if (decide === undefined) return route.fallback();
      const id = new URL(route.request().url()).pathname.split("/")[3];
      decide();
      await route.fulfill({ json: gates().find((gate) => gate.gate_id === id) });
    },
  );

  await page.route(under("/reanalysis-claims"), (route) =>
    route.fulfill({
      json: { claims: made.check ? [claimOf(made.check, seen)] : [], next_cursor: null },
    }),
  );

  const answers = made.answers ?? [];
  await page.route(under("/requirements"), (route) =>
    route.fulfill({ json: answers.map((answer) => requirementOf(answer, seen)) }),
  );
  await page.route(under("/compliance"), (route) =>
    route.fulfill({ json: answers.map((answer) => complianceOf(answer, seen)) }),
  );
  await page.route(under("/pricing-findings"), (route) =>
    route.fulfill({ json: (made.findings ?? []).map((one, n) => findingOf(one, n, seen)) }),
  );
  await page.route(
    (url) => url.pathname.startsWith(`/api/requirements/${BID_ID}-`),
    async (route) => {
      const code = new URL(route.request().url()).pathname.split(`${BID_ID}-`)[1];
      const answer = answers.find((one) => one.code === code);
      if (answer === undefined) return route.fulfill({ status: 404, json: {} });
      const { sentence } = made;
      const citations = sentence
        ? [
            {
              chunk_id: `${BID_ID}-chunk`,
              document_id: `${BID_ID}-file-0`,
              document_filename: sentence.file,
              document_kind: "rfp",
              page_num: sentence.page,
              page_count: sentence.of,
              sheet_name: null,
              heading_path: [],
              text_withheld: false,
              text_restricted_to: null,
              contact_details_masked: false,
              text: sentence.text,
            },
          ]
        : [];
      await route.fulfill({ json: { ...requirementOf(answer, seen), citations } });
    },
  );

  await page.clock.setFixedTime(today);
  await page.reload();
}
