import type { Page, Route } from "@playwright/test";

import { bidItem, istAt, MOST_SEND_BACKS } from "./madeUpBids.js";
import type { MadeUpBid } from "./madeUpBids.js";
import { historyPage } from "./madeUpHistory.js";
import type { BidStatus, MadeUpEntry, MadeUpMark } from "./madeUpHistory.js";
import type { Role } from "./people.js";

// One bid's pages, made up in this browser, so that a state of the Bid page,
// of Edit details or of the full history does not need a run and its reviews
// on the server. madeUpBids.ts answers the list of bids; this answers every
// read those pages make of one bid: the bid, its documents, its run's reviews
// and tasks, the background checks, its pack, its history (madeUpHistory.ts),
// the report of what blocks an open sign-off, and what "Start with this one"
// reads. It also answers what they send about
// it: its details and its status, the cancel of its run, and a pack to be
// made. Who is signed in and the table of roles are the real api's.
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
  // A pending compliance review: how many of the answers that need a person
  // TenderOS read a money paper for. Left out: none.
  closed?: number;
  // Pending: who can decide, and since when: [days ago, "HH:MM" IST].
  deciders?: Person[];
  since?: [number, string];
  // Decided: who, when, and what they wrote.
  by?: Person;
  when?: [number, string];
  notes?: string;
  // The sign-off sent back: the step it went back to.
  sendBackTo?: "requirements" | "compliance" | "team" | "pricing" | "proposal";
  // The run was cancelled while it was open: "rejected", and nobody decided it.
  closedByCancel?: true;
  // Opened again: by which review's send-back, as its place in the list, and
  // which send-back of the run that was.
  reopens?: { from: number; number: number };
};

export type MadeUpPack = {
  // Who made it, and when: [days ago, "HH:MM" IST].
  by: Person;
  when: [number, string];
  // The parts that changed after the sign-off, and it was made after that.
  changed?: string[];
  // A pack made now would be another one.
  outOfDate?: true;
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

// A paper of the company's own that not every role may open.
export type MadeUpPaper = { name: string; kind: "audited_accounts" | "turnover_certificate" };
export const ACCOUNTS: MadeUpPaper = { name: "Audited accounts 2025-26", kind: "audited_accounts" };

// One requirement and TenderOS's answer to it.
export type MadeUpAnswer = {
  code: string;
  mandatory: boolean;
  status: string;
  why?: string;
  // The money papers it was written after reading. Left out: none.
  read?: MadeUpPaper[];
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
  // The run's times, "HH:MM" IST today, and its revisions so far. An end on
  // another day: [days ago, "HH:MM"].
  startedAt?: string;
  endedAt?: string | [number, string];
  revisions?: number;
  // How many of the run's three send-backs are used. Left out: none.
  sendBacks?: number;
  // Each time the bid was marked submitted, won, lost or withdrawn, or opened
  // again. How it stands now is `bid.status`.
  marked?: MadeUpMark[];
  // What the history holds beside what this bid says itself.
  history?: MadeUpEntry[];
  // What the bid's own read answers in place of what is worked out here, as
  // the api stored it: somebody's change to its details.
  stored?: Record<string, unknown>;
  // The bid has had a new name or another day since the report of what blocks
  // its sign-off was made. Saving one here does it too.
  changedSinceReport?: true;
  // Left out: no pack has been made.
  pack?: MadeUpPack;
  // A pack is being made as the page opens, and does not finish.
  making?: true;
  // What a press on "Make the pack" ends in. Left out: it does not finish.
  makes?: MadeUpPack | "fails";
  tasks?: MadeUpTask[];
  // A check after a change to the bid's knowledge.
  check?: "running" | "failed";
  answers?: MadeUpAnswer[];
  findings?: MadeUpFinding[];
  // The tender's sentence for the answer to start with.
  sentence?: { file: string; page: number; of: number; text: string };
};

// The look's bid and its people. Asha is whoever is signed in.
export const ASHA: Person = { name: "Asha Rao", me: true, role: "bid_manager" };
export const VIKRAM: Person = { name: "Vikram Menon", role: "commercial_reviewer" };
export const MEERA: Person = { name: "Meera Iyer", role: "approver" };
const DEV: Person = { name: "Dev Kapoor", role: "admin" };
export const KAVYA: Person = { name: "Kavya Nair", role: "bid_manager" };
const RAHUL: Person = { name: "Rahul Sen", role: "proposal_writer" };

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
const JAN_7 = new Date("2027-01-07T14:00:00+05:30");
// The day after the buyer decided.
const FEB_3 = new Date("2027-02-03T14:00:00+05:30");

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

export const REQUIREMENTS = {
  requirement_count: 38,
  mandatory_count: 24,
  unverified_mandatory_count: 0,
  submission_item_count: 6,
  clarification_count: 1,
  mandatory_not_verified_yet_count: 0,
  mandatory_verification_failed_count: 0,
  needs_look_count: 0,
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
  met_needs_judgement_count: 0,
  not_checked_count: 0,
  // REQ-014 and REQ-021.
  blocking_count: 2,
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

// A compliance review that is this person's: 01 in the look.
const YOURS = {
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
} satisfies MadeUpBidPage;
// The same after TenderOS read the company's accounts for these of the four.
const afterAccounts = (...codes: string[]): MadeUpBidPage => ({
  ...YOURS,
  reviews: YOURS.reviews.map((review) =>
    review.type === "compliance_review" ? { ...review, closed: codes.length } : review,
  ),
  answers: ANSWERS.map((one) => (codes.includes(one.code) ? { ...one, read: [ACCOUNTS] } : one)),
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

// Signed off on 5 Jan and open, on the afternoon after it.
const SIGNED: MadeUpBidPage = {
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
};

// A person's press and what TenderOS made of it, a minute later.
const packMade = (day: number, asked: string, built: string): MadeUpEntry[] => [
  { by: "TenderOS", did: { submission_pack_built: 1 }, when: [day, built] },
  { by: ASHA, did: { submission_pack_requested: 1 }, when: [day, asked] },
];
const RAHUL_EDITED: MadeUpEntry = {
  by: RAHUL,
  did: { proposal_section_edited: 2 },
  when: [0, "11:31"],
  labels: {
    proposal_section_edited: [{ name: "Approach" }, { name: "Telecom works" }],
  },
};

// The same bid the afternoon after it was sent in, and what came of it.
const ended = (status: "won" | "lost"): MadeUpBidPage => ({
  ...SIGNED,
  bid: {
    ...SIGNED.bid,
    due: [-26, "15:00"],
    status,
    outcome: { kind: "signed_off", by: "Meera Iyer", daysAgo: 29 },
  },
  today: FEB_3,
  reviews: [...upToTheSignOff(32), signedOff(29)],
  marked: [
    { as: status, by: ASHA, when: [1, "15:40"] },
    { as: "submitted", by: ASHA, when: [28, "11:05"] },
  ],
  history: packMade(28, "10:58", "10:59"),
  pack: { by: ASHA, when: [28, "10:59"] },
});

// What people and TenderOS did on the bid up to 7 Jan, beside its reviews: a
// run that ran past its time limit and the one after it, work over midnight,
// more rows than targets, a removed target, and one line for people who see
// pricing. With what the bid says itself it is more than one page.
const LONG_HISTORY: MadeUpEntry[] = [
  ...packMade(1, "10:58", "10:59"),
  {
    by: RAHUL,
    did: { proposal_section_edited: 7 },
    when: [2, "10:31"],
    from: [2, "10:02"],
    labels: {
      proposal_section_edited: [
        { name: "Approach" },
        { name: "Telecom works" },
        { name: "Programme" },
      ],
    },
  },
  {
    by: KAVYA,
    did: { redteam_finding_resolved: 2 },
    when: [5, "11:12"],
    from: [5, "10:50"],
    labels: {
      redteam_finding_resolved: [{ name: "vague_claim" }, { name: "expired_certification" }],
    },
  },
  {
    by: VIKRAM,
    did: { pricing_finding_resolved: 2 },
    when: [8, "11:21"],
    from: [8, "11:10"],
    labels: {
      pricing_finding_resolved: [
        { name: "missing_cell", detail: "Labour" },
        { name: "currency_mismatch", detail: "Telecom" },
      ],
    },
    pricing: true,
  },
  {
    by: ASHA,
    did: { candidate_selected: 3 },
    when: [10, "10:58"],
    from: [10, "10:41"],
    labels: {
      candidate_selected: [
        { name: "Project manager", detail: "Kavita Joshi" },
        { name: "Signalling lead", detail: "Imran Shaikh" },
        { name: "Safety officer", detail: "Neha Pillai" },
      ],
    },
  },
  {
    by: ASHA,
    did: { compliance_approved: 4 },
    when: [15, "11:24"],
    from: [15, "11:00"],
    labels: {
      compliance_approved: [{ code: "REQ-014" }, { code: "REQ-021" }, { code: "REQ-030" }],
    },
  },
  {
    by: RAHUL,
    did: { document_added: 1 },
    when: [15, "09:35"],
    labels: { document_added: [{ name: "Subcontractor_consent.pdf" }] },
  },
  {
    by: KAVYA,
    did: { compliance_overridden: 5 },
    when: [16, "17:05"],
    from: [16, "16:20"],
    labels: {
      compliance_overridden: [{ code: "REQ-007" }, { code: "REQ-014" }, { code: "REQ-030" }],
    },
  },
  // Worked past midnight; what it set aside has gone since.
  {
    by: KAVYA,
    did: { requirement_edited: 1 },
    when: [17, "00:04"],
    from: [18, "23:55"],
    labels: { requirement_edited: [{}] },
  },
  {
    by: KAVYA,
    did: { knowledge_deselected: 2 },
    when: [18, "12:10"],
    from: [18, "12:08"],
    labels: {
      knowledge_deselected: [
        { name: "ISO 27001 certificate" },
        { name: "Metro line 2 case study" },
      ],
    },
  },
  {
    by: "TenderOS",
    did: { work_finished: 3 },
    when: [19, "11:58"],
    from: [19, "11:52"],
    labels: {
      work_finished: [
        { name: "compliance_analysis" },
        { name: "talent_analysis" },
        { name: "commercial_validation" },
      ],
    },
  },
  {
    by: ASHA,
    did: { requirement_confirmed: 12, requirement_edited: 2 },
    when: [19, "11:05"],
    from: [19, "10:20"],
    labels: {
      requirement_confirmed: [{ code: "REQ-001" }, { code: "REQ-002" }, { code: "REQ-003" }],
      requirement_edited: [{ code: "REQ-009" }, { code: "REQ-011" }],
    },
  },
  {
    by: "TenderOS",
    did: { work_finished: 1 },
    when: [20, "16:10"],
    labels: { work_finished: [{ name: "requirement_extraction" }] },
  },
  { by: DEV, did: { run_started: 1 }, when: [20, "11:36"] },
  { by: "TenderOS", did: { run_stopped_timed_out: 1 }, when: [20, "11:30"] },
  { by: KAVYA, did: { bid_details_edited: 2 }, when: [20, "09:24"], from: [20, "09:20"] },
];

// Sent in the day before, two days before its deadline.
const SENT_IN: MadeUpBidPage = {
  ...SIGNED,
  bid: {
    ...SIGNED.bid,
    due: [1, "15:00"],
    status: "submitted",
    outcome: { kind: "signed_off", by: "Meera Iyer", daysAgo: 2 },
  },
  today: JAN_7,
  reviews: [...upToTheSignOff(5), signedOff(2)],
  marked: [{ as: "submitted", by: ASHA, when: [1, "11:05"] }],
  history: LONG_HISTORY,
};

// One made-up bid for each state of the bid's three pages that screens.ts
// checks. Those the looks show carry their own data, so the built page can be
// set beside them.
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
          needs_look_count: 1,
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
  yours: YOURS,
  // For an architect, who may not open the accounts: both that can stop the
  // sign-off wait for somebody else, and REQ-007 is theirs. Then none of the four is.
  someClosed: {
    ...afterAccounts("REQ-014", "REQ-021"),
    sentence: {
      file: "KMRC_RFP.pdf",
      page: 29,
      of: 240,
      text: "The Bidder shall hold an ISO 27001 certificate for each site it will work from.",
    },
  },
  allClosed: afterAccounts("REQ-007", "REQ-014", "REQ-021", "REQ-030"),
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
  // 12 in the look: signed off, and no pack yet.
  signedOff: SIGNED,
  packMaking: { ...SIGNED, making: true },
  packReady: {
    ...SIGNED,
    pack: { by: ASHA, when: [0, "11:42"] },
    history: packMade(0, "11:41", "11:42"),
  },
  packOld: {
    ...SIGNED,
    pack: { by: ASHA, when: [0, "11:20"], outOfDate: true },
    history: [RAHUL_EDITED, ...packMade(0, "11:19", "11:20")],
  },
  // A colleague edited the proposal and an answer after the sign-off, and the
  // pack was made again.
  packChanged: {
    ...SIGNED,
    pack: {
      by: ASHA,
      when: [0, "11:42"],
      changed: ["proposal.docx", "compliance-statement.xlsx"],
    },
    history: [...packMade(0, "11:41", "11:42"), RAHUL_EDITED],
  },
  // 13 in the look.
  closed: SENT_IN,
  won: ended("won"),
  lost: ended("lost"),
  // Withdrawn while its run waited at the pricing review.
  withdrawn: {
    bid: {
      ...KMRC,
      due: [4, "15:00"],
      status: "withdrawn",
      phase: 2,
      run: { status: "cancelled", step: "awaiting_commercial_approval" },
      outcome: { kind: "cancelled" },
    },
    today: new Date("2027-01-04T14:00:00+05:30"),
    number: NUMBER,
    files: SIX_FILES,
    reviews: [
      decided("requirement_review", REQUIREMENTS, 16),
      decided("compliance_review", COMPLIANCE, 12),
      decided("resource_selection", TEAM, 7),
      {
        type: "commercial_approval",
        status: "rejected",
        summary: PRICING,
        when: [1, "10:05"],
        closedByCancel: true,
      },
    ],
    endedAt: [1, "10:05"],
    marked: [{ as: "withdrawn", by: ASHA, when: [1, "10:05"] }],
  },
  // Marked submitted through the api, which does not stop a run: it waits at
  // the pricing review.
  closedRunGoing: {
    bid: {
      ...KMRC,
      status: "submitted",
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
        deciders: [VIKRAM, MEERA],
        since: [0, "10:12"],
      },
    ],
    marked: [{ as: "submitted", by: KAVYA, when: [0, "11:05"] }],
  },
} satisfies Record<string, MadeUpBidPage>;

type Me = {
  user: { id: string };
  memberships: { organization_id: string; role: Role; actions: string[] }[];
};

// readsPrices, opensMoneyPapers: what the role shown may read, from the api's own
// table. Who is signed in is known once the page has asked, so it is read as each
// answer is given.
export type Seen = {
  me: { id: string };
  organisation: string;
  today: Date;
  readsPrices: boolean;
  opensMoneyPapers: boolean;
};

export const personId = (person: Person, seen: Seen) =>
  person.me ? seen.me.id : `made-up-${person.name.toLowerCase().replaceAll(" ", "-")}`;

// The money papers behind an answer, as the api names them to everybody: those of
// the answer in effect and those of TenderOS's latest, by name. And which of the two
// they close to the role shown (domain/services/closed_answers.py).
type PaperRead = MadeUpPaper & { cited?: boolean };
export function papersBehind(inEffect: PaperRead[], latest: PaperRead[], seen: Seen) {
  const byName = new Map([...inEffect, ...latest].map((one) => [one.name, one]));
  const of = (papers: PaperRead[], name: string) => papers.find((one) => one.name === name);
  return {
    money_papers: [...byName.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map(({ name, kind }) => ({
        document_id: `${BID_ID}-paper-${name}`,
        name,
        kind,
        in_effect: of(inEffect, name) !== undefined,
        read_for_latest: of(latest, name) !== undefined,
        cited: of(inEffect, name)?.cited ?? false,
        cited_by_latest: of(latest, name)?.cited ?? false,
      })),
    answer_closed: inEffect.length > 0 && !seen.opensMoneyPapers,
    latest_closed: latest.length > 0 && !seen.opensMoneyPapers,
  };
}

// atLimit: the run has used its send-backs, so the api does not allow another.
function gateOf(review: MadeUpReview, n: number, seen: Seen, atLimit: boolean) {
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
  if (review.closedByCancel) payload.closed_by = "run_cancelled";
  // How many wait for somebody else is the reader's own, and of this moment only.
  const closed = review.type === "compliance_review" && {
    closed_needs_judgement_count: seen.opensMoneyPapers ? 0 : (review.closed ?? 0),
  };
  return {
    gate_id: `${BID_ID}-gate-${n}`,
    workflow_run_id: RUN_ID,
    gate_type: review.type,
    status: review.status,
    targets: [],
    allowed_decisions: !pending
      ? []
      : review.type === "cost_budget" || atLimit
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
    reopened_from_gate_id: review.reopens ? `${BID_ID}-gate-${review.reopens.from}` : null,
    send_back_number: review.reopens?.number ?? null,
    summary: review.summary,
    live_summary:
      pending && review.type !== "final_readiness"
        ? { ...(review.live ?? review.summary), ...closed }
        : null,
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
    ...(gate.gate_type === "compliance_review" && {
      closed_needs_judgement_count: gate.live_summary!.closed_needs_judgement_count,
    }),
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
      send_back_count: made.sendBacks ?? 0,
      started_at: istAt(seen.today, 0, made.startedAt ?? "09:30"),
      // Ended at the time given, or when the review that ended it was decided.
      completed_at:
        made.endedAt === undefined
          ? (deciding?.decided_at ?? null)
          : typeof made.endedAt === "string"
            ? istAt(seen.today, 0, made.endedAt)
            : istAt(seen.today, -made.endedAt[0], made.endedAt[1]),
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
    state_version: made.changedSinceReport ? REPORT_VERSION + 1 : REPORT_VERSION,
    ...made.stored,
  };
}

// The version of the bid that the report below is about.
const REPORT_VERSION = 1;

// The last report of what blocks the open sign-off: the review's own summary,
// as the run stores both at once. Null when no sign-off is open. The final check
// saw the version the sign-off is about, and no version after it.
function reportOf(gates: Gate[], changedSince: boolean) {
  const gate = gates.find((one) => one.gate_type === "final_readiness" && one.status === "pending");
  if (gate === undefined) return null;
  const { ready, blockers, counts } = gate.summary;
  return {
    id: `${BID_ID}-report`,
    tender_id: BID_ID,
    tender_state_version: REPORT_VERSION,
    ready,
    blockers,
    counts,
    generated_at: gate.requested_at,
    final_check_current: !changedSince,
  };
}

// The parts of a pack that hold bytes, one of them the team's own.
const PACK_FILES = [
  "proposal.docx",
  "compliance-statement.xlsx",
  "team.xlsx",
  "evidence-index.xlsx",
  "submission-documents.xlsx",
  "pricing/RateSchedule_2026.xlsx",
  "internal-about-this-pack.txt",
];

function packOf(pack: MadeUpPack, gates: Gate[], seen: Seen) {
  const signOff = gates.findLast(
    (gate) => gate.gate_type === "final_readiness" && gate.status === "approved",
  );
  return {
    built_at: istAt(seen.today, -pack.when[0], pack.when[1]),
    built_by_name: pack.by.name,
    file_size_bytes: 4096,
    sha256: "made-up",
    state:
      signOff === undefined
        ? "not_signed_off"
        : pack.changed === undefined
          ? "signed_off"
          : "changed_since_sign_off",
    changed_files: pack.changed ?? [],
    sign_off: signOff
      ? {
          gate_id: signOff.gate_id,
          decided_by_name: signOff.decided_by_name,
          decided_at: signOff.decided_at,
          waived: false,
        }
      : null,
    entries: PACK_FILES.map((path) => ({ path, bytes: 512, sha256: "made-up" })),
    up_to_date: pack.outOfDate !== true,
  };
}

const BUILD_ID = `${BID_ID}-build`;

// A pack being made. `ends`: what it comes to, once it has ended.
function buildOf(ends: MadeUpPack | "fails" | undefined, seen: Seen) {
  const at = istAt(seen.today, 0, "13:58");
  return {
    operation_id: BUILD_ID,
    tender_id: BID_ID,
    kind: "submission_pack",
    target_id: null,
    status: ends === undefined ? "running" : ends === "fails" ? "failed" : "succeeded",
    error_code: ends === "fails" ? "TIMED_OUT" : null,
    error_message: ends === "fails" ? "Making the pack took too long, so it was stopped." : null,
    created_at: at,
    started_at: at,
    finished_at: ends === undefined ? null : at,
  };
}

// The bid after a PATCH: what was sent is stored as it was sent, and a status
// is also marked in its history.
function patch(made: MadeUpBidPage, body: Record<string, unknown>, seen: Seen) {
  const { status, ...details } = body;
  const dayBefore = bidOf(made, [], seen).submission_due_date;
  made.stored = { ...made.stored, ...details };
  if ("submission_due_at" in details) {
    const due = details.submission_due_at as string | null;
    made.stored.submission_due_date = due?.slice(0, 10) ?? null;
    made.stored.due_time_set = due !== null && due.length > 10;
    if (made.stored.submission_due_date !== dayBefore) made.changedSinceReport = true;
  }
  if ("name" in details) made.changedSinceReport = true;
  if (status === undefined) return;
  made.bid = { ...made.bid, status: status as BidStatus };
  const me = { ...ASHA, id: seen.me.id };
  made.marked = [{ as: status as BidStatus, by: me, when: [0, "14:00"] }, ...(made.marked ?? [])];
}

// The bid after its run was cancelled: an open review is closed with it.
function cancel(made: MadeUpBidPage) {
  made.bid = {
    ...made.bid,
    run: { ...made.bid.run!, status: "cancelled" },
    outcome: { kind: "cancelled" },
  };
  made.endedAt = "14:00";
  made.reviews = made.reviews?.map((review) =>
    review.status === "pending"
      ? { ...review, status: "rejected", when: [0, "14:00"], closedByCancel: true }
      : review,
  );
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
    // Checked before the two answers were kept, so why it failed is not known.
    supported_by_source: null,
    mandatory_language_supported: null,
    needs_look: answer.checkFailed ? "did_not_match" : null,
    last_review: null,
    human_reviewed: !answer.checkFailed,
    rejected_at: null,
    compliance_checked: true,
    source_marked_at: null,
    source_mark_reason: null,
    created_at: istAt(seen.today, -5, "09:00"),
    updated_at: istAt(seen.today, -5, "09:00"),
  };
}

// What the api says a mandatory requirement's answer blocks the sign-off with,
// when its proof counts. A partly met one blocks nothing.
const BLOCKS: Readonly<Record<string, string>> = {
  not_reviewed: "unresolved_mandatory_requirement",
  clarification_required: "unresolved_mandatory_requirement",
  evidence_unavailable: "unresolved_mandatory_requirement",
  non_compliant: "mandatory_requirement_not_met",
};

// TenderOS's own answer, that nobody has approved.
function complianceOf(answer: MadeUpAnswer, seen: Seen) {
  const block = answer.mandatory ? BLOCKS[answer.status] : undefined;
  const papers = papersBehind(answer.read ?? [], answer.read ?? [], seen);
  const why = papers.answer_closed ? null : (answer.why ?? null);
  return {
    id: `${requirementId(answer.code)}-answer`,
    requirement_id: requirementId(answer.code),
    status: answer.status,
    reasoning_summary: why,
    automated_status: answer.status,
    automated_reasoning_summary: why,
    automated_lowered_because: null,
    question: null,
    ...papers,
    question_closed: false,
    decided_by: "analysis",
    confidence: 0.9,
    human_approved: false,
    needs_look: answer.status === "fully_compliant" ? null : "not_met",
    blocks: block === undefined ? [] : [block],
    last_decision: null,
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
// loading and "fails" is the first read failing; any other names the one part
// that fails while the rest loads.
// `sends`: this tab's first file arrives, and the others go to the api at the
// speed the state set (madeUpUploads.ts, slowUploads).
// `decide`: a decision on a made-up review is answered here. It changes
// `made` to the bid as it is after the decision, and the answer is that
// review as it then reads.
// `status`: whether setting the bid's status works, or answers a 500 and does
// nothing.
// `also`: answers another page needs, put in after these and before the page
// opens again. The browser asks the one put in last first
// (madeUpDocuments.ts).
//
// Every read is answered from `made` as it is at that moment, so a test that
// changes it afterwards is a bid that moved. A press that changes the bid
// changes `made` too: such a test gives a copy of its own.
export async function showBid(
  page: Page,
  made: MadeUpBidPage,
  {
    role,
    reads = "all",
    sends,
    decide,
    status = "works",
    also,
  }: {
    role?: Role;
    reads?:
      | "all"
      | "never"
      | "fails"
      | "documents fail"
      | "reviews fail"
      | "history fails"
      | "report fails";
    sends?: "first arrives";
    decide?: () => void;
    status?: "works" | "fails";
    also?: (seen: Seen) => Promise<void>;
  } = {},
): Promise<void> {
  const today = made.today ?? LOOK_DAY;
  const seen: Seen = {
    me: { id: "made-up-me" },
    organisation: "made-up",
    today,
    readsPrices: true,
    opensMoneyPapers: true,
  };
  const atLimit = (made.sendBacks ?? 0) >= MOST_SEND_BACKS;
  const gates = () => (made.reviews ?? []).map((review, n) => gateOf(review, n, seen, atLimit));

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
    seen.opensMoneyPapers = actions.includes("view_money_papers");
    await route.fulfill({
      response,
      json: { ...json, memberships: [{ ...here, role, actions }, ...more] },
    });
  });

  await page.route(under(""), async (route: Route) => {
    const method = route.request().method();
    if (method === "PATCH") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      if (status === "fails" && "status" in body) return route.fulfill({ status: 500, json: {} });
      patch(made, body, seen);
      return route.fulfill({ json: bidOf(made, gates(), seen) });
    }
    if (method !== "GET") return route.fallback();
    if (reads === "never") return;
    if (reads === "fails") return route.fulfill({ status: 500, json: {} });
    await route.fulfill({ json: bidOf(made, gates(), seen) });
  });

  await page.route(under("/history"), (route) =>
    reads === "history fails"
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({
          json: historyPage(made, new URL(route.request().url()).searchParams.get("cursor"), {
            today,
            me: { ...ASHA, id: seen.me.id },
            seesPrices: seen.readsPrices,
          }),
        }),
  );

  await page.route(under("/readiness"), (route) => {
    const report = reportOf(gates(), made.changedSinceReport === true);
    if (reads === "report fails") return route.fulfill({ status: 500, json: {} });
    return route.fulfill(report === null ? { status: 404, json: {} } : { json: report });
  });

  // The pack, and one being made: started by a press here, or going already.
  // A press's build has ended by the time its own read asks.
  let pressed = false;
  await page.route(under("/submission-pack"), (route) => {
    if (route.request().method() === "GET") {
      return route.fulfill({ json: made.pack ? packOf(made.pack, gates(), seen) : null });
    }
    pressed = true;
    return route.fulfill({ status: 202, json: buildOf(undefined, seen) });
  });
  await page.route(under("/operations/active"), (route) => {
    const kind = new URL(route.request().url()).searchParams.get("kind");
    const going = made.making === true && kind === "submission_pack";
    return route.fulfill({ json: going ? buildOf(undefined, seen) : null });
  });
  await page.route(
    (url) => url.pathname.startsWith(`/api/operations/${BUILD_ID}`),
    (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname.endsWith("/events/ticket")) {
        return route.fulfill({ json: { ticket: "made-up", expires_in_seconds: 60 } });
      }
      // As the run's own, below: the stream stays connecting.
      if (pathname.endsWith("/events/stream")) return;
      const ends = pressed ? made.makes : undefined;
      if (ends !== undefined && ends !== "fails") made.pack = ends;
      return route.fulfill({ json: buildOf(ends, seen) });
    },
  );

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
  await page.route(ofRun("/cancel"), (route) => {
    cancel(made);
    return route.fulfill({ json: { id: RUN_ID, status: "cancelled" } });
  });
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

  await also?.(seen);
  await page.clock.setFixedTime(today);
  await page.reload();
}
