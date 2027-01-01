import { describe, expect, it } from "vitest";

import type {
  BidListItemResponse,
  BidOpenGate,
  ComplianceReviewSummary,
  DocumentResponse,
  GateDecider,
  GateResponse,
  GateType,
  LiveComplianceReviewSummary,
  PermissionAction,
  ReadinessBlocker,
  RolePermissionsResponse,
  RunFailureReason,
  RunStep,
  TenderStatus,
  WorkflowTaskResponse,
} from "../api/client";
import type { DateView } from "../format/date";
import type { Actions } from "../home/bidState";
import { bid, DECIDER, outcome, run } from "../home/testBids";
import type { Batch, FileStep, UploadFile } from "../uploads/uploadStore";
import { bidMoment } from "./bidMoment";
import {
  CHECK_AGAIN,
  CHECK_FAILED,
  CHECK_RUNNING,
  KNOWLEDGE_LINK,
  LOADING_FAILED,
  NOT_HERE,
  PART_FAILED,
  PRIVATE_PRICING,
  REVIEWS_FAILED,
  SPEND_TITLE,
  STALE,
  START_BID_CLOSED,
  START_NEEDS_FILES,
  TRAIL_TITLE,
  cancelRefused,
  failedDocs,
  fileLines,
  firstFailed,
  headWords,
  linksUp,
  notRemovedFor,
  nowWords,
  plain,
  recordWords,
  removeQuestion,
  restrictedBy,
  said,
  spendRows,
  standingRows,
  stillSending,
  uploadsTitle,
  whoMay,
} from "./bidWords";
import type { WordFacts } from "./bidWords";
import type { SignOffNow } from "./signOffNow";
import { NO_COUNTS, blockers, unchanged } from "./testSignOff";
import { trail } from "./trail";

// Every word of the Bid page's second part, state by state, for a person
// whose move it is and for one whose move it is not: the large line, the
// sentence, the buttons and the panel. Then the panels' rows and the top.

// Noon in India on Friday 18 Dec 2026, read by a person in India.
const NOW = new Date("2026-12-18T06:30:00Z");
const VIEW: DateView = { now: NOW, viewerZone: "Asia/Kolkata" };
// 10:12 that morning, in India.
const AT_1012 = "2026-12-18T04:42:00Z";
// Friday, 8 Jan 2027, 15:00 in India: 21 days on.
const DUE = "2027-01-08T15:00:00+05:30";
// A due date given without a time is stored as the last second of its day.
const dueOn = (day: number) => `2026-12-${day}T23:59:59+05:30`;

// The api's role table, with only the actions these words read.
const TABLE = {
  bid_manager: [
    "build_submission_pack",
    "cancel_workflow_run",
    "create_bid",
    "review_requirements",
    "upload_client_docs",
    "view_personal_details",
    "view_pricing",
    "view_submission_pack",
  ],
  solution_architect: ["upload_client_docs", "review_requirements", "view_personal_details"],
  proposal_writer: ["upload_client_docs", "review_requirements"],
  talent_reviewer: ["view_personal_details"],
  commercial_reviewer: ["upload_client_docs", "view_pricing"],
  approver: ["cancel_workflow_run", "view_pricing"],
  admin: [
    "build_submission_pack",
    "cancel_workflow_run",
    "create_bid",
    "review_requirements",
    "upload_client_docs",
    "view_personal_details",
    "view_pricing",
    "view_submission_pack",
  ],
} satisfies Record<string, PermissionAction[]>;

const ROLES: RolePermissionsResponse[] = Object.entries(TABLE).map(([role, actions]) => ({
  role,
  actions,
}));

const acts = (...list: PermissionAction[]): Actions => new Set(list);
const as = (role: keyof typeof TABLE): Actions => new Set<PermissionAction>(TABLE[role]);

const MANAGER = as("bid_manager");
const WRITER = as("proposal_writer");
const APPROVER = as("approver");
const TALENT = as("talent_reviewer");

// The person reading is Asha Rao, "u1".
const ME: GateDecider = { user_id: "u1", display_name: "Asha Rao", role: "bid_manager" };
const MEERA = DECIDER;
const DEV: GateDecider = { user_id: "u3", display_name: "Dev Kapoor", role: "approver" };
const VIKRAM: GateDecider = { user_id: "u4", display_name: "Vikram Menon", role: "admin" };
const KIRAN: GateDecider = { user_id: "u5", display_name: "Kiran Rao", role: "bid_manager" };

interface Given {
  actions?: Actions;
  name?: string | null;
  myId?: string | null;
  docs?: readonly DocumentResponse[] | null;
  gates?: readonly GateResponse[] | null;
  pack?: WordFacts["pack"];
  history?: WordFacts["history"];
  signOff?: SignOffNow | null;
  batch?: Batch | null;
  roles?: readonly RolePermissionsResponse[] | null;
  // This tab has files on their way.
  sending?: boolean;
  tasks?: readonly WorkflowTaskResponse[] | null;
}

// The facts as the page gathers them: the moment is bidMoment's own.
function factsOf(
  item: BidListItemResponse,
  { actions = MANAGER, sending = false, tasks = null, ...rest }: Given = {},
): WordFacts {
  const { moment, holder } = bidMoment(item, actions, { sending, tasks });
  return {
    bid: item,
    moment,
    holder,
    actions,
    name: "Asha",
    myId: "u1",
    docs: null,
    gates: null,
    gatesFailed: false,
    pack: { pack: undefined, failed: false, making: false },
    history: { waiting: false, entries: null },
    // An open sign-off on a bid that has not changed since it opened.
    signOff: unchanged(item, rest.gates),
    batch: null,
    roles: ROLES,
    view: VIEW,
    ...rest,
  };
}

const words = (item: BidListItemResponse, given: Given = {}) => nowWords(factsOf(item, given));
const lineOf = (item: BidListItemResponse, given: Given = {}) => said(words(item, given).line);
const sentenceOf = (item: BidListItemResponse, given: Given = {}) =>
  plain(words(item, given).sentence);

const to = (item: BidListItemResponse, path: string) => `/tenders/${item.id}/${path}`;
const link = (label: string, href: string, primary = false) => ({
  kind: "link",
  words: label,
  primary,
  to: href,
});
const act = (label: string, what: string, primary = false) => ({
  kind: "act",
  words: label,
  primary,
  act: what,
});

const ON_BID = { kind: "files", title: "What is on the bid", reading: false };
const STANDS = { kind: "standing", title: "Where the bid stands" };

// ------------------------------------------------------------ made-up documents

let nextDoc = 0;

function doc(overrides: Partial<DocumentResponse> = {}): DocumentResponse {
  nextDoc += 1;
  return {
    id: `doc-${nextDoc}`,
    tender_id: "bid-1",
    organization_id: "org-1",
    side: "client",
    doc_type: "rfp",
    filename: `File_${nextDoc}.pdf`,
    sha256: "made-up",
    mime_type: "application/pdf",
    file_size_bytes: 1024,
    page_count: 240,
    parse_status: "parsed",
    version: 1,
    created_at: "2026-12-01T04:30:00Z",
    ...overrides,
  };
}

const PROTECTED_MESSAGE = "The file is password-protected. Upload a copy without a password.";
const UNREADABLE_MESSAGE =
  "The file could not be opened. It may be damaged. Upload a different copy.";

const failedDoc = (overrides: Partial<DocumentResponse> = {}) =>
  doc({
    filename: "Annexure_B_drawings.pdf",
    page_count: null,
    parse_status: "failed",
    failure_code: "FILE_PROTECTED",
    failure_message: PROTECTED_MESSAGE,
    ...overrides,
  });

// ------------------------------------------------------------ made-up uploads

function file(name: string, at: FileStep, overrides: Partial<UploadFile> = {}): UploadFile {
  return { id: name, name, size: 2048, refusedHere: false, at, run: 1, ...overrides };
}

const batchOf = (...files: UploadFile[]): Batch => ({
  tenderId: "bid-1",
  bidName: "Kaveri Metro",
  organizationId: "org-1",
  run: 1,
  files,
});

const ADDED: FileStep = { step: "added" };
const GOING: FileStep = { step: "sending", sent: 640, total: 1000 };
const WAITING: FileStep = { step: "waiting" };
const NOT_ADDED: FileStep = { step: "failed", reason: "It was not added.", again: true };

// ------------------------------------------------------------ made-up reviews

type OpenOf<T extends GateType> = Extract<BidOpenGate, { gate_type: T }>;
type GateOf<T extends GateType> = Extract<GateResponse, { gate_type: T }>;

// A review open on the bid, as the bid read serves it. Mine unless said.
function open<T extends GateType>(
  gate_type: T,
  summary: OpenOf<T>["summary"],
  overrides: Partial<OpenOf<T>> = {},
): BidOpenGate {
  return {
    gate_id: `gate-${gate_type}`,
    requested_at: AT_1012,
    deciders: [ME],
    can_decide: true,
    gate_type,
    summary,
    ...overrides,
  } as BidOpenGate;
}

// A review as the reviews read serves it. Pending unless said.
function review<T extends GateType>(
  gate_type: T,
  summary: GateOf<T>["summary"],
  overrides: Partial<GateOf<T>> = {},
): GateResponse {
  return {
    gate_id: `gate-${gate_type}`,
    workflow_run_id: "run-1",
    status: "pending",
    targets: [],
    allowed_decisions: ["approve", "request_changes", "reject"],
    decision_payload: null,
    decided_by: null,
    decided_by_name: null,
    decided_by_role: null,
    requested_at: "2026-12-12T05:00:00Z",
    decided_at: null,
    gate_type,
    summary,
    ...overrides,
  } as GateResponse;
}

const approvedBy = (who: GateDecider, when: string) => ({
  status: "approved",
  decided_by: who.user_id,
  decided_by_name: who.display_name,
  decided_by_role: who.role,
  decided_at: when,
});

const REQUIREMENTS = {
  requirement_count: 38,
  mandatory_count: 24,
  unverified_mandatory_count: 0,
  submission_item_count: 6,
  clarification_count: 0,
};

// 38 answers: 34 met, three partly and one not. `left` is the api's live
// count of those that still need a person; undefined leaves it out, as a
// snapshot stored before the count existed does.
const compliance = (
  left?: number,
  status_counts: Record<string, number> | null = {
    fully_compliant: 34,
    partially_compliant: 3,
    non_compliant: 1,
  },
): ComplianceReviewSummary => ({
  compliance_entry_count: 38,
  pending_count: 0,
  high_risk_count: 0,
  status_counts,
  ...(left === undefined ? {} : { needs_judgement_count: left }),
});

// The same as they are now: `closed` of them are closed to whoever reads the page.
const live = (summary: ComplianceReviewSummary, closed = 0): LiveComplianceReviewSummary => ({
  ...summary,
  closed_needs_judgement_count: closed,
});

const TEAM = { role_count: 9, candidate_count: 27, unselected_count: 12, unselected_role_count: 2 };
const PRICING = { finding_count: 2, pending_count: 2, critical_count: 1 };
const FINAL_CHECK = { open_finding_count: 3, critical_count: 1 };
const SPEND = { accumulated_cost_usd: 25.62, budget_usd: 25, overage_usd: 0.62 };
const READY = { ready: true, blocker_count: 0, counts: null };

const blocker = (message: string): ReadinessBlocker => ({
  category: "made_up",
  target_type: "requirement",
  target_id: null,
  message,
});

const signOff = (
  blockers: ReadinessBlocker[] = [],
  counts: Record<string, number> | null = null,
) => ({
  ready: blockers.length === 0,
  blockers,
  counts,
  degraded_stages: [],
});

const STEP_AT: Readonly<Record<GateType, RunStep>> = {
  requirement_review: "awaiting_requirement_review",
  cost_budget: "awaiting_cost_budget_review",
  compliance_review: "awaiting_compliance_review",
  resource_selection: "awaiting_resource_selection",
  commercial_approval: "awaiting_commercial_approval",
  finding_resolution: "awaiting_finding_resolution",
  final_readiness: "awaiting_final_approval",
};

const READ = { total: 3, parsed: 3, failed: 0 };

// A bid waiting at this review.
const atReview = (gate: BidOpenGate, overrides: Partial<BidListItemResponse> = {}) =>
  bid({
    documents: READ,
    run: run({ status: "waiting_for_human", step: STEP_AT[gate.gate_type] }),
    open_gate: gate,
    ...overrides,
  });

// One of each review, open, with the people given able to decide it.
const everyReview = (overrides: { can_decide?: boolean; deciders?: GateDecider[] } = {}) =>
  [
    open("requirement_review", REQUIREMENTS, overrides),
    open("compliance_review", compliance(4), overrides),
    open("resource_selection", TEAM, overrides),
    open("commercial_approval", PRICING, overrides),
    open("finding_resolution", FINAL_CHECK, overrides),
    open("final_readiness", READY, overrides),
    open("cost_budget", SPEND, overrides),
  ] as const;

// One review of them, by its type.
function reviewOf(
  gate_type: GateType,
  overrides: { can_decide?: boolean; deciders?: GateDecider[] } = {},
): BidOpenGate {
  const gate = everyReview(overrides).find((one) => one.gate_type === gate_type);
  if (gate === undefined) throw new Error(`no review of type ${gate_type}`);
  return gate;
}

const working = (step: RunStep | null, overrides: Partial<BidListItemResponse> = {}) =>
  bid({ documents: READ, run: run({ step }), ...overrides });

const SUBMISSION = { number: 3, label: "Submission" } as const;
const RESPONSE = { number: 2, label: "Our response" } as const;

// ------------------------------------------------------------ no run yet

describe("no documents yet", () => {
  it("asks a person who may add files for them, by name, with the need marked", () => {
    const item = bid();
    const now = words(item);
    expect(now.line).toEqual({
      before: "Asha, this bid ",
      marked: "needs its documents",
      after: ".",
    });
    expect(plain(now.sentence)).toBe(
      "Add the tender and everything that came with it: annexures, corrigenda, the pricing workbook. TenderOS reads each file as it arrives.",
    );
    expect(now.buttons).toEqual([act("Choose the documents", "choose", true)]);
    expect(now.panel).toEqual({ kind: "drop" });
    expect(now.held).toBeNull();
  });

  it("starts with a capital when the person has no first name", () => {
    const now = words(bid(), { name: null });
    expect(now.line).toEqual({ before: "This bid ", marked: "needs its documents", after: "." });
    expect(said(now.line)).toBe("This bid needs its documents.");
  });

  it("tells a person who cannot add files that nothing is theirs to do", () => {
    const item = bid();
    const now = words(item, { actions: APPROVER });
    expect(now.line).toEqual({
      before: "This bid is waiting for its documents.",
      marked: null,
      after: "",
    });
    expect(plain(now.sentence)).toBe(
      "Nothing for you to do now, Asha. Home will say when there is.",
    );
    expect(now.buttons).toEqual([]);
    expect(now.panel).toEqual(ON_BID);
    expect(sentenceOf(item, { actions: APPROVER, name: null })).toBe(
      "Nothing for you to do now. Home will say when there is.",
    );
  });
});

describe("this tab is sending the documents", () => {
  const three = batchOf(
    file("KMRC_RFP.pdf", ADDED),
    file("Annexure_A.pdf", GOING),
    file("Rates.xlsx", WAITING),
  );
  const two = batchOf(file("KMRC_RFP.pdf", GOING), file("Annexure_A.pdf", WAITING));
  const one = batchOf(file("KMRC_RFP.pdf", GOING));

  it("says the documents are going in, with the name and no mark", () => {
    const now = words(bid(), { sending: true, batch: three });
    expect(now.line).toEqual({
      before: "Your bid is open, Asha. Its documents are going in.",
      marked: null,
      after: "",
    });
    expect(lineOf(bid(), { sending: true, batch: three, name: null })).toBe(
      "Your bid is open. Its documents are going in.",
    );
    expect(now.panel).toEqual({ kind: "uploads" });
    expect(uploadsTitle(three)).toBe("Adding 3 documents");
  });

  // One file "goes" and "is in": the sentence does not mix one and many.
  it.each([
    ["they go", "all three are in", "all three have been read", three],
    ["they go", "both are in", "both have been read", two],
    ["it goes", "it is in", "it has been read", one],
  ])("counts the files of this run: while %s, until %s", (go, until, read, batch) => {
    const now = words(bid(), { sending: true, batch });
    expect(plain(now.sentence)).toBe(
      `You can move around TenderOS while ${go}. Just keep this tab open until ${until}.`,
    );
    expect(now.buttons).toEqual([act("Start the run", "start", true)]);
    expect(now.held).toEqual({ words: `You can start once ${read}.`, to: null });
  });

  it("offers no start to a person who cannot start a run", () => {
    const now = words(bid(), { sending: true, batch: three, actions: WRITER });
    expect(now.buttons).toEqual([]);
    expect(now.held).toBeNull();
    expect(plain(now.sentence)).toBe(
      "You can move around TenderOS while they go. Just keep this tab open until all three are in.",
    );
  });

  it("says a replacement alone is going in, with no start", () => {
    const item = bid({ documents: { total: 3, parsed: 2, failed: 1 } });
    const replacing = batchOf(
      file("Annexure_B_open.pdf", GOING, {
        replaces: { documentId: "doc-9", name: "Annexure_B_drawings.pdf" },
      }),
    );
    const now = words(item, { sending: true, batch: replacing });
    expect(now.line).toEqual({ before: "The replacement is going in.", marked: null, after: "" });
    expect(plain(now.sentence)).toBe(
      "You can move around TenderOS while it goes. Just keep this tab open until it is in.",
    );
    expect(now.buttons).toEqual([]);
    expect(now.held).toBeNull();
    expect(now.panel).toEqual({ kind: "uploads" });
  });
});

describe("the documents are being read", () => {
  const reading = (parsed: number, total = 3) => bid({ documents: { total, parsed, failed: 0 } });

  it("is TenderOS's move, for a person who may start the run too", () => {
    const now = words(reading(2));
    expect(now.line).toEqual({
      before: "TenderOS is reading the documents. Nothing for you to do now.",
      marked: null,
      after: "",
    });
    expect(plain(now.sentence)).toBe("Two of three read so far.");
    expect(now.buttons).toEqual([
      act("Start the run", "start", true),
      act("Add another document", "add"),
    ]);
    // Why the start does nothing yet is beside the button, not in the sentence.
    expect(now.held).toEqual({ words: "You can start the run once all three are read.", to: null });
    expect(now.panel).toEqual(ON_BID);
  });

  it.each([
    ["One of two read so far.", "You can start the run once both are read.", 1, 2],
    ["None of the three read so far.", "You can start the run once all three are read.", 0, 3],
    ["Neither of the two read so far.", "You can start the run once both are read.", 0, 2],
    ["The document is still being read.", "You can start the run once it is read.", 0, 1],
    ["11 of 12 read so far.", "You can start the run once all 12 are read.", 11, 12],
  ])("counts one, two and many files: %s", (sentence, held, parsed, total) => {
    const now = words(reading(parsed, total));
    expect(plain(now.sentence)).toBe(sentence);
    expect(now.held).toEqual({ words: held, to: null });
  });

  it("tells a person who cannot start who does, from the role table", () => {
    const now = words(reading(2), { actions: WRITER });
    expect(plain(now.sentence)).toBe(
      "Two of three read so far. A bid manager or an admin starts the run.",
    );
    expect(now.buttons).toEqual([act("Add another document", "add")]);
    expect(now.held).toBeNull();
    expect(sentenceOf(reading(2), { actions: WRITER, roles: null })).toBe(
      "Two of three read so far.",
    );
  });

  it("has no button for a person who can neither start nor add", () => {
    expect(words(reading(2), { actions: APPROVER }).buttons).toEqual([]);
  });

  it("lists a file of this tab's that was not added, beside the start", () => {
    const batch = batchOf(file("KMRC_RFP.pdf", ADDED), file("RateSchedule_2026.xlsx", NOT_ADDED));
    expect(words(reading(2), { batch }).notAdded).toBe(
      "RateSchedule_2026.xlsx was not added to this bid. A run started now will not read it.",
    );
    expect(words(reading(2), { batch, actions: WRITER }).notAdded).toBeNull();
    expect(words(reading(2)).notAdded).toBeNull();
  });
});

describe("a file could not be read", () => {
  const withOneFailed = bid({ documents: { total: 4, parsed: 3, failed: 1 } });
  const fourDocs = [doc(), failedDoc(), doc(), doc()];

  it("asks a person who may add files to replace or remove it, by name", () => {
    const now = words(withOneFailed, { docs: fourDocs });
    expect(now.line).toEqual({
      before: "Asha, ",
      marked: "one file could not be read",
      after: ".",
    });
    expect(now.sentence[0]).toEqual({ b: "Annexure_B_drawings.pdf" });
    expect(plain(now.sentence)).toBe(
      "Annexure_B_drawings.pdf is protected with a password. Replace it with a copy that opens without one, or remove it. The other three are ready.",
    );
    expect(now.buttons).toEqual([
      act("Replace the file", "replace", true),
      act("Remove it", "remove"),
    ]);
    expect(now.panel).toEqual(ON_BID);
  });

  it("starts with a capital when the person has no first name", () => {
    const now = words(withOneFailed, { docs: fourDocs, name: null });
    expect(now.line).toEqual({ before: "", marked: "One file could not be read", after: "." });
  });

  it("counts the failed files, and is about the first of them", () => {
    const item = bid({ documents: { total: 4, parsed: 2, failed: 2 } });
    const docs = [doc(), failedDoc(), failedDoc({ filename: "Annexure_C.pdf" }), doc()];
    const now = words(item, { docs });
    expect(said(now.line)).toBe("Asha, two files could not be read.");
    expect(now.line.marked).toBe("two files could not be read");
    // The others are not all read, so nothing is said of them.
    expect(plain(now.sentence)).toBe(
      "Annexure_B_drawings.pdf is protected with a password. Replace it with a copy that opens without one, or remove it.",
    );
    expect(failedDocs(docs).map((one) => one.filename)).toEqual([
      "Annexure_B_drawings.pdf",
      "Annexure_C.pdf",
    ]);
    expect(firstFailed(docs)?.filename).toBe("Annexure_B_drawings.pdf");
    expect(firstFailed([doc()])).toBeNull();
    expect(firstFailed(null)).toBeNull();
  });

  it("says the other one is ready, and nothing of others when it is the only file", () => {
    const two = bid({ documents: { total: 2, parsed: 1, failed: 1 } });
    expect(sentenceOf(two, { docs: [failedDoc(), doc()] })).toBe(
      "Annexure_B_drawings.pdf is protected with a password. Replace it with a copy that opens without one, or remove it. The other one is ready.",
    );
    const alone = bid({ documents: { total: 1, parsed: 0, failed: 1 } });
    expect(sentenceOf(alone, { docs: [failedDoc()] })).toBe(
      "Annexure_B_drawings.pdf is protected with a password. Replace it with a copy that opens without one, or remove it.",
    );
  });

  it("uses the api's own sentence for any other failure", () => {
    const docs = [
      failedDoc({
        filename: "Scan.pdf",
        failure_code: "FILE_UNREADABLE",
        failure_message: UNREADABLE_MESSAGE,
      }),
      doc(),
    ];
    const item = bid({ documents: { total: 2, parsed: 1, failed: 1 } });
    const now = words(item, { docs });
    expect(now.sentence[0]).toEqual({ b: "Scan.pdf" });
    expect(plain(now.sentence)).toBe(
      `Scan.pdf could not be read. ${UNREADABLE_MESSAGE} The other one is ready.`,
    );
    expect(now.buttons).toEqual([
      act("Replace the file", "replace", true),
      act("Remove it", "remove"),
    ]);
  });

  it("adds the documents page for scanned pages, which may read on a second try", () => {
    const item = bid({ documents: { total: 1, parsed: 0, failed: 1 } });
    const docs = [
      failedDoc({
        failure_code: "TEXT_RECOGNITION_FAILED",
        failure_message: "The scanned pages could not be read.",
      }),
    ];
    expect(words(item, { docs }).buttons).toEqual([
      act("Replace the file", "replace", true),
      act("Remove it", "remove"),
      link("Check the documents", to(item, "documents")),
    ]);
  });

  it.each(["INTERNAL_ERROR", "STORAGE_UNAVAILABLE", "BEING_READ"] as const)(
    "sends a failure that is TenderOS's own to the documents page only: %s",
    (failure_code) => {
      const item = bid({ documents: { total: 1, parsed: 0, failed: 1 } });
      const docs = [failedDoc({ failure_code, failure_message: "Process the document again." })];
      const now = words(item, { docs });
      expect(now.buttons).toEqual([link("Check the documents", to(item, "documents"), true)]);
      expect(now.line.marked).toBe("one file could not be read");
      expect(plain(now.sentence)).toBe(
        "Annexure_B_drawings.pdf could not be read. Process the document again.",
      );
    },
  );

  it("is not the move of a person who cannot add files", () => {
    const now = words(withOneFailed, { docs: fourDocs, actions: APPROVER });
    expect(now.line).toEqual({ before: "One file could not be read.", marked: null, after: "" });
    expect(now.sentence[0]).toEqual({ b: "Annexure_B_drawings.pdf" });
    // The reason, and no advice: this person cannot replace or remove it.
    expect(plain(now.sentence)).toBe(
      "Annexure_B_drawings.pdf is protected with a password. Nothing for you to do now, Asha.",
    );
    expect(now.buttons).toEqual([link("See the documents", to(withOneFailed, "documents"))]);
    expect(now.panel).toEqual(ON_BID);
    expect(sentenceOf(withOneFailed, { docs: fourDocs, actions: APPROVER, name: null })).toBe(
      "Annexure_B_drawings.pdf is protected with a password. Nothing for you to do now.",
    );
  });

  it("gives that person the api's reason for any other failure, without its advice", () => {
    const docs = [
      failedDoc({
        filename: "Scan.pdf",
        failure_code: "FILE_UNREADABLE",
        failure_message: UNREADABLE_MESSAGE,
      }),
      doc(),
    ];
    const item = bid({ documents: { total: 2, parsed: 1, failed: 1 } });
    const sentence = sentenceOf(item, { docs, actions: APPROVER });
    expect(sentence).toBe(
      "Scan.pdf could not be read. The file could not be opened. Nothing for you to do now, Asha.",
    );
    expect(sentence).not.toMatch(/Upload|Replace|remove/);
    // A message of one sentence is the reason, whole.
    const short = [
      failedDoc({ failure_code: "UNSUPPORTED_TYPE", failure_message: "It is empty." }),
    ];
    expect(sentenceOf(item, { docs: short, actions: APPROVER })).toBe(
      "Annexure_B_drawings.pdf could not be read. It is empty. Nothing for you to do now, Asha.",
    );
    const none = [failedDoc({ failure_code: "UNSUPPORTED_TYPE", failure_message: null })];
    expect(sentenceOf(item, { docs: none, actions: APPROVER })).toBe(
      "Annexure_B_drawings.pdf could not be read. Nothing for you to do now, Asha.",
    );
  });

  it("keeps the line and names no file until the documents are read", () => {
    const mine = words(withOneFailed);
    expect(said(mine.line)).toBe("Asha, one file could not be read.");
    expect(plain(mine.sentence)).toBe("The documents page says which, and why.");
    expect(mine.buttons).toEqual([link("Check the documents", to(withOneFailed, "documents"))]);
    const theirs = words(withOneFailed, { actions: APPROVER });
    expect(said(theirs.line)).toBe("One file could not be read.");
    expect(plain(theirs.sentence)).toBe("Nothing for you to do now, Asha.");
    expect(theirs.buttons).toEqual([link("See the documents", to(withOneFailed, "documents"))]);
  });
});

describe("a failed file of a kind this role is refused", () => {
  const item = bid({ documents: { total: 2, parsed: 1, failed: 1 } });
  const workbook = failedDoc({ filename: "Rates.xlsx", doc_type: "pricing_workbook" });
  // The roles that may add files. Whether a role that may see pricing and may
  // not add files belongs in the sentence is not held here.
  const uploaders = ROLES.filter((one) => one.actions.includes("upload_client_docs"));

  it("says which action the person lacks, by the file's kind", () => {
    expect(restrictedBy(workbook, WRITER)).toBe("view_pricing");
    expect(restrictedBy(workbook, as("commercial_reviewer"))).toBeNull();
    expect(restrictedBy(doc({ doc_type: "resume" }), as("commercial_reviewer"))).toBe(
      "view_personal_details",
    );
    expect(restrictedBy(doc({ doc_type: "employee_master" }), WRITER)).toBe(
      "view_personal_details",
    );
    expect(restrictedBy(doc({ doc_type: "resume" }), as("solution_architect"))).toBeNull();
    expect(restrictedBy(doc({ doc_type: "rfp" }), acts())).toBeNull();
  });

  it("gives no Replace and no Remove for a pricing workbook without view_pricing", () => {
    const now = words(item, { docs: [workbook, doc()], actions: WRITER, roles: uploaders });
    expect(now.line).toEqual({ before: "One file could not be read.", marked: null, after: "" });
    expect(now.sentence[0]).toEqual({ b: "Rates.xlsx" });
    // Why it could not be read, then who can deal with it.
    expect(plain(now.sentence)).toBe(
      "Rates.xlsx is protected with a password. A bid manager, a commercial reviewer or an admin can replace or remove it.",
    );
    expect(now.buttons).toEqual([link("See the documents", to(item, "documents"))]);
    expect(now.buttons.some((one) => one.kind === "act")).toBe(false);
  });

  it("gives the api's reason for another failure, and not its advice", () => {
    const damaged = failedDoc({
      filename: "Rates.xlsx",
      doc_type: "pricing_workbook",
      failure_code: "FILE_UNREADABLE",
      failure_message: UNREADABLE_MESSAGE,
    });
    expect(sentenceOf(item, { docs: [damaged, doc()], actions: WRITER, roles: uploaders })).toBe(
      "Rates.xlsx could not be read. The file could not be opened. A bid manager, a commercial reviewer or an admin can replace or remove it.",
    );
  });

  it.each(["resume", "employee_master"])(
    "gives no Replace and no Remove for a failed %s without view_personal_details",
    (doc_type) => {
      const people = failedDoc({ filename: "People.pdf", doc_type });
      const now = words(item, {
        docs: [people, doc()],
        actions: as("commercial_reviewer"),
        roles: uploaders,
      });
      expect(now.line.marked).toBeNull();
      expect(said(now.line)).toBe("One file could not be read.");
      expect(plain(now.sentence)).toBe(
        "People.pdf is protected with a password. A bid manager, a solution architect or an admin can replace or remove it.",
      );
      expect(now.buttons).toEqual([link("See the documents", to(item, "documents"))]);
    },
  );

  it("says only that the role cannot, when the role table is not to hand", () => {
    expect(sentenceOf(item, { docs: [workbook, doc()], actions: WRITER, roles: null })).toBe(
      "Rates.xlsx is protected with a password. Your role cannot replace or remove this kind of file.",
    );
  });

  it("gives both buttons to a person who holds the action", () => {
    const now = words(item, { docs: [workbook, doc()], actions: as("commercial_reviewer") });
    expect(now.line.marked).toBe("one file could not be read");
    expect(now.buttons).toEqual([
      act("Replace the file", "replace", true),
      act("Remove it", "remove"),
    ]);
  });
});

describe("every document is read", () => {
  const ready = (total = 3) => bid({ documents: { total, parsed: total, failed: 0 } });

  it("is the move of a person who may start the run", () => {
    const now = words(ready());
    expect(now.line).toEqual({ before: "", marked: "Ready when you are", after: ", Asha." });
    expect(plain(now.sentence)).toBe(
      "TenderOS has read all three documents. Start, and it takes out every requirement with the page it came from. Then it stops and waits for you to confirm them.",
    );
    expect(now.buttons).toEqual([
      act("Start the run", "start", true),
      act("Add another document", "add"),
    ]);
    expect(now.under).toBe("Missing an annexure? Add it before you start.");
    expect(now.held).toBeNull();
    expect(now.panel).toEqual(ON_BID);
  });

  it("ends at the mark when the person has no first name", () => {
    expect(words(ready(), { name: null }).line).toEqual({
      before: "",
      marked: "Ready when you are",
      after: ".",
    });
  });

  it.each([
    [1, "TenderOS has read the document."],
    [2, "TenderOS has read both documents."],
    [12, "TenderOS has read all 12 documents."],
  ])("counts %i documents", (total, first) => {
    expect(sentenceOf(ready(total))).toBe(
      `${first} Start, and it takes out every requirement with the page it came from. Then it stops and waits for you to confirm them.`,
    );
  });

  it("does not promise the confirming to a person who cannot confirm requirements", () => {
    const now = words(ready(), { actions: acts("create_bid", "upload_client_docs") });
    expect(plain(now.sentence)).toBe(
      "TenderOS has read all three documents. Start, and it takes out every requirement with the page it came from. Then it stops for the requirements to be confirmed.",
    );
  });

  it("offers no more documents to a person who can start and cannot add", () => {
    const now = words(ready(), { actions: acts("create_bid") });
    expect(now.buttons).toEqual([act("Start the run", "start", true)]);
    expect(now.under).toBeNull();
  });

  it("lists a file of this tab's that was not added", () => {
    const batch = batchOf(
      file("Annexure_A.pdf", NOT_ADDED),
      file("Rates.xlsx", NOT_ADDED),
      file("KMRC_RFP.pdf", ADDED),
    );
    expect(words(ready(), { batch }).notAdded).toBe(
      "Annexure_A.pdf and Rates.xlsx were not added to this bid. A run started now will not read them.",
    );
  });

  it("tells a person who cannot start who does", () => {
    const now = words(ready(), { actions: WRITER });
    expect(now.line).toEqual({ before: "This bid is ready to start.", marked: null, after: "" });
    expect(plain(now.sentence)).toBe(
      "Nothing for you to do now, Asha. A bid manager or an admin starts the run.",
    );
    expect(now.buttons).toEqual([act("Add another document", "add")]);
    expect(now.under).toBeNull();
    expect(now.panel).toEqual(ON_BID);
    expect(words(ready(), { actions: APPROVER }).buttons).toEqual([]);
    expect(sentenceOf(ready(), { actions: WRITER, roles: null, name: null })).toBe(
      "Nothing for you to do now.",
    );
  });
});

// ------------------------------------------------------------ TenderOS is working

describe("TenderOS is taking the requirements", () => {
  const reading = (done: number, started_at: string | null = "2026-12-18T04:49:00Z") =>
    bid({
      documents: READ,
      run: run({ started_at, extraction: { done, total: 30 } }),
    });

  it("shows how far it has read, and what comes next for a person who confirms", () => {
    const now = words(reading(12));
    expect(now.line).toEqual({
      before: "TenderOS is reading the tender. Nothing for you to do now.",
      marked: null,
      after: "",
    });
    expect(now.progress).toEqual({
      done: 12,
      total: 30,
      words: [{ b: "12 of 30 parts" }, " read for requirements"],
    });
    expect(plain(now.sentence)).toBe(
      "When it has them all, it stops for you to confirm the requirements. You can close this page. Home will say when it is your move.",
    );
    expect(now.buttons).toEqual([]);
    expect(now.cancel).toEqual({ started: "Started at 10:19 today." });
  });

  it("says what it is reading only once a file is being read", () => {
    const list = (being_read: boolean) => [doc({ being_read }), doc({ being_read: false })];
    expect(words(reading(12), { docs: list(true) }).panel).toEqual({
      kind: "files",
      title: "What it is reading",
      reading: true,
    });
    // Before the run has its list of files, and before the files are read.
    expect(words(reading(0), { docs: list(false) }).panel).toEqual(ON_BID);
    expect(words(reading(0), { docs: null }).panel).toEqual(ON_BID);
  });

  it("says the parts are all read while the mandatory ones are checked", () => {
    const now = words(reading(30));
    expect(now.progress?.done).toBe(30);
    expect(now.progress?.words[0]).toEqual({ b: "All 30 parts" });
    expect(plain(now.progress?.words ?? [])).toBe(
      "All 30 parts read. TenderOS is checking the mandatory requirements.",
    );
    expect(plain(now.sentence)).toBe(
      "Then it stops for you to confirm the requirements. You can close this page. Home will say when it is your move.",
    );
  });

  it("promises no turn to a person who cannot confirm the requirements", () => {
    const now = words(reading(12), { actions: APPROVER });
    expect(plain(now.sentence)).toBe(
      "When it has them all, it stops for the requirements to be confirmed. You can close this page.",
    );
    expect(said(now.line)).toBe("TenderOS is reading the tender. Nothing for you to do now.");
  });

  it("offers Cancel only with the action, and says when the run started", () => {
    expect(words(reading(12), { actions: WRITER }).cancel).toBeNull();
    expect(words(reading(12, "2026-12-10T04:30:00Z")).cancel).toEqual({
      started: "Started on 10 Dec.",
    });
    expect(words(reading(12, null)).cancel).toEqual({ started: null });
  });

  it("has no progress line before the parts are counted", () => {
    const item = bid({ documents: READ, run: run() });
    const now = words(item);
    expect(now.progress).toBeNull();
    expect(said(now.line)).toBe("TenderOS is reading the tender. Nothing for you to do now.");
  });
});

describe("TenderOS is at any other step", () => {
  it.each<[RunStep | null, 1 | 2 | 3, string]>([
    [null, 1, "starting the run"],
    ["planning", 1, "planning the work"],
    ["running_specialists", 2, "checking compliance, the team and pricing"],
    ["drafting", 2, "drafting the proposal"],
    ["projecting_graph", 2, "linking the evidence"],
    ["red_teaming", 3, "running the final check"],
    ["generating_readiness", 3, "preparing the sign-off"],
  ])("says what it is doing at %s", (step, number, doing) => {
    const label = (["The tender", "Our response", "Submission"] as const)[number - 1];
    const item = working(step, { phase: { number, label } });
    const now = words(item);
    expect(now.line).toEqual({
      before: `TenderOS is ${doing}. Nothing for you to do now.`,
      marked: null,
      after: "",
    });
    expect(plain(now.sentence)).toBe(
      "It stops when the next review is ready. You can close this page.",
    );
    expect(now.progress).toBeNull();
    expect(now.buttons).toEqual([]);
    expect(now.cancel).toEqual({ started: "Started on 10 Dec." });
  });

  it("stands on the reviews once one exists, and on the files before that", () => {
    const item = working("running_specialists", { phase: RESPONSE });
    const gates = [review("requirement_review", REQUIREMENTS, approvedBy(KIRAN, AT_1012))];
    expect(words(item, { gates }).panel).toEqual(STANDS);
    expect(words(item, { gates: [] }).panel).toEqual(ON_BID);
    expect(words(working("planning"), { gates: [] }).panel).toEqual(ON_BID);
  });

  it("does not take reviews that are not read for no reviews", () => {
    // The standing panel waits for them, and says so if they cannot be read.
    // The files panel here would swap for it a moment later, or hide a
    // failed read for good.
    const item = working("running_specialists", { phase: RESPONSE });
    expect(words(item, { gates: null }).panel).toEqual(STANDS);
  });

  it("is the same line for a person with no action at all", () => {
    const now = words(working("drafting", { phase: RESPONSE }), { actions: acts() });
    expect(said(now.line)).toBe("TenderOS is drafting the proposal. Nothing for you to do now.");
    expect(now.cancel).toBeNull();
  });
});

describe("TenderOS is waiting to try again", () => {
  const waitingTask = (overrides: Partial<WorkflowTaskResponse>): WorkflowTaskResponse => ({
    id: "task-1",
    workflow_run_id: "run-1",
    task_key: "extract",
    task_type: "extraction",
    assigned_agent: "extractor",
    status: "failed",
    priority: 0,
    attempt_count: 1,
    max_attempts: 3,
    error_code: null,
    created_at: "2026-12-10T04:30:00Z",
    started_at: null,
    completed_at: null,
    retrying: true,
    ...overrides,
  });
  // 12:03 in India.
  const DUE_AT = "2026-12-18T06:33:00Z";
  const item = bid({ documents: READ, run: run() });

  it("says it waits on the AI provider, and when it tries again", () => {
    const tasks = [waitingTask({ waiting_on_provider: true, retry_due_at: DUE_AT })];
    const now = words(item, { tasks });
    expect(now.line).toEqual({
      before: "TenderOS is waiting on the AI provider. Nothing for you to do.",
      marked: null,
      after: "",
    });
    expect(now.sentence).toEqual([
      "The provider did not answer. TenderOS tries again by itself at about ",
      { b: "12:03" },
      ", and carries on from where it was.",
    ]);
    expect(now.cancel).toEqual({ started: "Started on 10 Dec." });
  });

  it("shows the files as they are: while it waits, no file is being read", () => {
    // The api's own answer then: being_read is a running task's files only.
    const tasks = [waitingTask({ waiting_on_provider: true, retry_due_at: DUE_AT })];
    const docs = [
      doc({ filename: "KMRC_RFP.pdf", being_read: false, extraction_state: "not_read" }),
      doc({ filename: "Annexure_A.pdf", page_count: 7, being_read: false }),
    ];
    const { panel } = words(item, { tasks, docs });
    expect(panel).toEqual(ON_BID);
    expect(fileLines(docs, panel.kind === "files" && panel.reading).map((l) => l.status)).toEqual([
      "Read, 240 pages",
      "Read, 7 pages",
    ]);
  });

  it("says it is trying a step again, and when", () => {
    const now = words(item, { tasks: [waitingTask({ retry_due_at: DUE_AT })] });
    expect(said(now.line)).toBe("TenderOS is trying a step again. Nothing for you to do.");
    expect(now.sentence).toEqual([
      "A step did not finish. TenderOS tries it again by itself at about ",
      { b: "12:03" },
      ", and carries on from where it was.",
    ]);
  });

  it("leaves the time out when the api gives none", () => {
    expect(sentenceOf(item, { tasks: [waitingTask({ waiting_on_provider: true })] })).toBe(
      "The provider did not answer. TenderOS tries again by itself, and carries on from where it was.",
    );
    expect(sentenceOf(item, { tasks: [waitingTask({})] })).toBe(
      "A step did not finish. TenderOS tries it again by itself, and carries on from where it was.",
    );
  });
});

describe("a revision after the final check", () => {
  it.each<RunStep>(["running_specialists", "drafting", "projecting_graph"])(
    "belongs to the final check at %s while the phase is 3",
    (step) => {
      const now = words(working(step, { phase: SUBMISSION }));
      expect(now.line).toEqual({
        before: "TenderOS is working on what its final check found. Nothing for you to do now.",
        marked: null,
        after: "",
      });
      expect(plain(now.sentence)).toBe(
        "It is revising the proposal, then checks it again. It stops when the next review is ready. You can close this page.",
      );
    },
  );

  it("leaves a sign-off redo with the same steps as its own step", () => {
    const sentBack = review("final_readiness", signOff(), {
      status: "changes_requested",
      requested_at: "2026-12-15T05:00:00Z",
      decided_at: "2026-12-16T06:00:00Z",
      decided_by_name: "Meera Iyer",
      decision_payload: { send_back_to: "compliance" },
    });
    const item = working("running_specialists", { phase: RESPONSE });
    const now = words(item, { gates: [sentBack] });
    expect(said(now.line)).toBe(
      "TenderOS is checking compliance, the team and pricing. Nothing for you to do now.",
    );
    // The redo's own first sentence.
    expect(plain(now.sentence)).toBe(
      "Meera Iyer sent this bid back from the sign-off to compliance on 16 Dec. It stops when the next review is ready. You can close this page.",
    );
  });
});

describe("after a decision, before the next step starts", () => {
  it.each<RunStep>(["awaiting_requirement_review", "awaiting_commercial_approval"])(
    "says it is moving on at %s with no review open",
    (step) => {
      const now = words(working(step));
      expect(now.line).toEqual({
        before: "TenderOS is moving on to the next step. Nothing for you to do now.",
        marked: null,
        after: "",
      });
      expect(plain(now.sentence)).toBe(
        "It stops when the next review is ready. You can close this page.",
      );
      expect(now.cancel).toEqual({ started: "Started on 10 Dec." });
    },
  );
});

// ------------------------------------------------------------ a review that is mine

describe("a review this person can decide", () => {
  it("requirements: how many need a look first, by the api's own count", () => {
    const found =
      "TenderOS found 38 requirements in the tender, 24 of them mandatory. It carries on once they are confirmed.";
    // Three checks failed: a person has looked at some of them since, so the
    // sentence goes by the ones still to look at and never by the three.
    const looking = (count: number | null) =>
      sentenceOf(
        atReview(
          open("requirement_review", {
            ...REQUIREMENTS,
            mandatory_verification_failed_count: 3,
            needs_look_count: count,
          }),
        ),
      );
    expect(looking(0)).toBe(found);
    expect(looking(1)).toBe(`${found} One needs a look first.`);
    expect(looking(2)).toBe(`${found} Two need a look first.`);
    // A review opened before the count existed.
    expect(looking(null)).toBe(
      `${found} Three mandatory ones did not pass its check against the page.`,
    );
  });

  it("requirements: the counts, and what did not pass its check", () => {
    const item = atReview(open("requirement_review", REQUIREMENTS));
    const now = words(item);
    expect(now.line).toEqual({ before: "Asha, ", marked: "the requirements need you", after: "." });
    expect(plain(now.sentence)).toBe(
      "TenderOS found 38 requirements in the tender, 24 of them mandatory. It carries on once they are confirmed.",
    );
    expect(now.buttons).toEqual([link("Review the requirements", to(item, "requirements"), true)]);
    expect(now.under).toBe("Waiting since 10:12 today.");
    expect(now.panel).toEqual({ kind: "start_with", gateType: "requirement_review" });
    expect(now.tally).toBeNull();

    const failed = (count: number) =>
      atReview(
        open("requirement_review", { ...REQUIREMENTS, mandatory_verification_failed_count: count }),
      );
    expect(sentenceOf(failed(2))).toBe(
      "TenderOS found 38 requirements in the tender, 24 of them mandatory. It carries on once they are confirmed. Two mandatory ones did not pass its check against the page.",
    );
    expect(sentenceOf(failed(1))).toBe(
      "TenderOS found 38 requirements in the tender, 24 of them mandatory. It carries on once they are confirmed. One mandatory requirement did not pass its check against the page.",
    );
  });

  it("starts with a capital when the person has no first name", () => {
    const item = atReview(open("requirement_review", REQUIREMENTS));
    expect(words(item, { name: null }).line).toEqual({
      before: "",
      marked: "The requirements need you",
      after: ".",
    });
  });

  it("reads an open review's counts as they are now, not as they were when it opened", () => {
    const item = atReview(open("requirement_review", REQUIREMENTS));
    const gates = [
      review("requirement_review", REQUIREMENTS, {
        live_summary: { ...REQUIREMENTS, requirement_count: 40, mandatory_count: 25 },
      }),
    ];
    expect(sentenceOf(item, { gates })).toBe(
      "TenderOS found 40 requirements in the tender, 25 of them mandatory. It carries on once they are confirmed.",
    );
  });

  it("the team: the roles, and how many have nobody", () => {
    const team = (unselected_role_count?: number) =>
      atReview(open("resource_selection", { ...TEAM, unselected_role_count }));
    const item = team(2);
    const now = words(item);
    expect(now.line).toEqual({ before: "Asha, ", marked: "the team needs you", after: "." });
    expect(plain(now.sentence)).toBe(
      "TenderOS proposed people for nine roles. Two roles have nobody selected yet.",
    );
    expect(now.buttons).toEqual([link("Review the team", to(item, "team"), true)]);
    expect(now.panel).toEqual({ kind: "start_with", gateType: "resource_selection" });
    expect(sentenceOf(team(0))).toBe(
      "TenderOS proposed people for nine roles. Every role has somebody selected.",
    );
    expect(sentenceOf(team(1))).toBe(
      "TenderOS proposed people for nine roles. One role has nobody selected yet.",
    );
    expect(sentenceOf(team(undefined))).toBe("TenderOS proposed people for nine roles.");
  });

  it("pricing: the findings, and how many are critical", () => {
    const pricing = (finding_count: number, critical_count: number) =>
      atReview(open("commercial_approval", { finding_count, pending_count: 0, critical_count }));
    const item = pricing(2, 1);
    const now = words(item);
    expect(now.line).toEqual({ before: "Asha, ", marked: "pricing needs you", after: "." });
    expect(plain(now.sentence)).toBe("The pricing check has two findings, one of them critical.");
    expect(now.buttons).toEqual([link("Review pricing", to(item, "commercial"), true)]);
    expect(now.panel).toEqual({ kind: "start_with", gateType: "commercial_approval" });
    expect(sentenceOf(pricing(2, 0))).toBe(
      "The pricing check has two findings, none of them critical.",
    );
    expect(sentenceOf(pricing(0, 0))).toBe("The pricing check has no findings.");
  });

  it("the final check: the open findings, and the proposal beside it", () => {
    const item = atReview(open("finding_resolution", FINAL_CHECK));
    const now = words(item);
    expect(now.line).toEqual({ before: "Asha, ", marked: "the final check needs you", after: "." });
    expect(plain(now.sentence)).toBe(
      "TenderOS checked its own draft and has three open findings, one of them critical or major.",
    );
    expect(now.buttons).toEqual([
      link("Review the final check", to(item, "redteam"), true),
      link("Read the proposal", to(item, "proposal")),
    ]);
    expect(now.panel).toEqual({ kind: "start_with", gateType: "finding_resolution" });
    const clear = atReview(
      open("finding_resolution", { open_finding_count: 0, critical_count: 0 }),
    );
    expect(sentenceOf(clear)).toBe("TenderOS checked its own draft and has no open findings.");
  });

  it("the sign-off: ready, or what blocks it", () => {
    const item = atReview(open("final_readiness", READY));
    const now = words(item);
    expect(now.line).toEqual({
      before: "Asha, ",
      marked: "the bid is ready to sign off",
      after: ".",
    });
    expect(plain(now.sentence)).toBe("Nothing blocks the sign-off.");
    expect(now.buttons).toEqual([
      link("Open the sign-off", to(item, "readiness"), true),
      link("Read the proposal", to(item, "proposal")),
    ]);
    expect(now.panel).toEqual({ kind: "start_with", gateType: "final_readiness" });

    const blocked = (blocker_count: number) =>
      atReview(open("final_readiness", { ready: false, blocker_count, counts: null }));
    const three = words(blocked(3));
    expect(three.line).toEqual({ before: "Asha, ", marked: "the sign-off needs you", after: "." });
    expect(plain(three.sentence)).toBe(
      "Three things block the sign-off. The sign-off page lists each.",
    );
    expect(sentenceOf(blocked(1))).toBe(
      "One thing blocks the sign-off. The sign-off page says what.",
    );
  });

  // What the page knows of an open sign-off, against a review that said the
  // opposite when it opened.
  describe("the sign-off, as the page knows it now", () => {
    const CHANGED = "The bid has changed since TenderOS last worked out what blocks the sign-off.";
    const SINCE: readonly [boolean, string][] = [
      [
        true,
        `${CHANGED} The final check has run on the bid as it is now. A new readiness report, on the sign-off page, says what blocks it.`,
      ],
      [
        false,
        `${CHANGED} No complete final check has seen the bid as it is now, and that blocks the sign-off.`,
      ],
    ];
    const at = (blocker_count: number, overrides: Parameters<typeof open>[2] = {}) =>
      atReview(
        open(
          "final_readiness",
          { ready: blocker_count === 0, blocker_count, counts: null },
          overrides,
        ),
      );
    const opened = signOff;
    const current = (blocked: number, mayBeOld = false): SignOffNow => ({
      kind: "current",
      blockers: blockers(blocked),
      counts: NO_COUNTS,
      mayBeOld,
    });

    it("the report says it is ready: so does the page, whatever blocked it before", () => {
      const now = words(at(3), { signOff: current(0) });
      expect(said(now.line)).toBe("Asha, the bid is ready to sign off.");
      expect(plain(now.sentence)).toBe("Nothing blocks the sign-off.");
      expect(now.panel).toEqual({ kind: "start_with", gateType: "final_readiness" });
      expect(now.unread).toBeNull();
    });

    it("the report has blockers: the page counts those, not the review's", () => {
      const now = words(at(0), { signOff: current(2) });
      expect(said(now.line)).toBe("Asha, the sign-off needs you.");
      expect(plain(now.sentence)).toBe(
        "Two things block the sign-off. The sign-off page lists each.",
      );
    });

    it.each(SINCE)("the bid has changed, checked since: %s. It says which", (checked, says) => {
      const item = at(0);
      const now = words(item, { signOff: { kind: "changed", checked } });
      expect(now.line).toEqual({ before: "Asha, ", marked: "the sign-off needs you", after: "." });
      expect(plain(now.sentence)).toBe(says);
      expect(now.buttons).toEqual([
        link("Open the sign-off", to(item, "readiness"), true),
        link("See the final check", to(item, "redteam")),
      ]);
      expect(now.panel).toEqual(STANDS);
      expect(now.unread).toBeNull();
    });

    it.each(SINCE)("the same to a person who cannot sign off, checked: %s", (checked, says) => {
      const now = words(at(0, { can_decide: false, deciders: [MEERA] }), {
        actions: TALENT,
        signOff: { kind: "changed", checked },
      });
      expect(said(now.line)).toBe("Meera Iyer has the next move.");
      expect(plain(now.sentence)).toBe(
        `Nothing for you to do now, Asha. It is theirs to sign the bid off, or to send it back with a note. Waiting since 10:12 today. ${says}`,
      );
    });

    it.each([
      [0, "nothing blocked the sign-off."],
      [1, "one thing blocked the sign-off."],
      [3, "three things blocked the sign-off."],
    ])("no report to go by: what blocked it when it opened, %i", (blocked, what) => {
      const none = words(at(blocked), { signOff: { kind: "opened", blocked, failed: false } });
      expect(said(none.line)).toBe("Asha, the sign-off needs you.");
      expect(plain(none.sentence)).toBe(`When it opened, ${what}`);
      expect(none.panel).toEqual(STANDS);
      expect(none.unread).toBeNull();
      const failed = words(at(blocked), { signOff: { kind: "opened", blocked, failed: true } });
      expect(plain(failed.sentence)).toBe(`When it opened, ${what}`);
      expect(failed.unread).toBe("What blocks the sign-off now could not be read.");
    });

    it("a report that could not be read again: it stays, and may be out of date", () => {
      for (const can_decide of [true, false]) {
        const now = words(at(0, { can_decide }), { signOff: current(1, true) });
        expect(now.unread).toBe(
          "This may be out of date. What blocks the sign-off could not be read again just now.",
        );
      }
    });

    it("says nothing before it is read", () => {
      expect(words(at(0), { signOff: { kind: "reading" } }).waiting).toBe(true);
      expect(words(at(0)).waiting).toBe(false);
    });

    it("the rows beside it say the same as its sentence", () => {
      const rows = (signOff: SignOffNow) =>
        Object.fromEntries(
          standingRows(
            factsOf(at(3), {
              signOff,
              gates: [
                review(
                  "final_readiness",
                  opened([blocker("One."), blocker("Two."), blocker("Three.")], {
                    requirements_total: 38,
                    requirements_completed: 30,
                    resource_gaps: 2,
                  }),
                ),
              ],
            }),
          ).map(({ label, value }) => [label, value]),
        );
      const counts = {
        ...NO_COUNTS,
        requirements_total: 40,
        requirements_completed: 40,
        resource_gaps: 1,
      };
      expect(rows({ kind: "current", blockers: blockers(1), counts, mayBeOld: false })).toEqual({
        Answers: "40 requirements, 40 answered",
        "Roles with nobody": "1",
        "Blocking the sign-off": "1 thing",
      });
      expect(rows({ kind: "changed", checked: false })).toEqual({
        "Blocking the sign-off": "Not known since the bid changed",
      });
      expect(rows({ kind: "opened", blocked: 3, failed: true })).toEqual({
        Answers: "38 requirements, 30 answered when it opened",
        "Roles with nobody": "2 when it opened",
        "Blocking the sign-off": "3 things when it opened",
      });
    });
  });

  it("the spend cap: decided here, with what it has spent beside it", () => {
    const item = atReview(open("cost_budget", SPEND));
    const now = words(item);
    expect(now.line).toEqual({
      before: "Asha, this run has ",
      marked: "reached its spend cap",
      after: ".",
    });
    expect(plain(now.sentence)).toBe(
      "TenderOS paused before its next costly step. Everything found so far is saved.",
    );
    expect(now.buttons).toEqual([
      act("Approve and carry on", "approve_spend", true),
      act("Stop the bid", "stop_bid"),
    ]);
    expect(now.panel).toEqual({ kind: "spend" });
    expect(words(item, { name: null }).line).toEqual({
      before: "This run has ",
      marked: "reached its spend cap",
      after: ".",
    });
  });

  it("says who else can decide it, and since when", () => {
    const many = atReview(
      open("compliance_review", compliance(4), { deciders: [ME, VIKRAM, MEERA, DEV] }),
    );
    expect(words(many).under).toBe(
      "Vikram Menon, Meera Iyer or Dev Kapoor can confirm it too. Waiting since 10:12 today.",
    );
    const two = atReview(
      open("compliance_review", compliance(4), {
        deciders: [ME, MEERA],
        requested_at: "2026-12-12T05:00:00Z",
      }),
    );
    expect(words(two).under).toBe("Meera Iyer can confirm it too. Waiting since 12 Dec.");
    const five = atReview(
      open("compliance_review", compliance(4), { deciders: [ME, VIKRAM, MEERA, DEV, KIRAN] }),
    );
    expect(words(five).under).toBe(
      "Vikram Menon, Meera Iyer, Dev Kapoor and 1 other can confirm it too. Waiting since 10:12 today.",
    );
  });

  it.each<[GateType, string]>([
    ["requirement_review", "confirm them"],
    ["compliance_review", "confirm it"],
    ["resource_selection", "confirm it"],
    ["commercial_approval", "approve it"],
    ["finding_resolution", "decide it"],
    ["final_readiness", "sign it off"],
    ["cost_budget", "decide it"],
  ])("says what the others can do at %s", (gateType, doIt) => {
    const gate = reviewOf(gateType, { deciders: [ME, MEERA] });
    expect(words(atReview(gate)).under).toBe(
      `Meera Iyer can ${doIt} too. Waiting since 10:12 today.`,
    );
  });

  it("starts with the sign-off's send-back while that redo is going", () => {
    const sentBack = review("final_readiness", signOff(), {
      status: "changes_requested",
      requested_at: "2026-12-15T05:00:00Z",
      decided_at: "2026-12-16T06:00:00Z",
      decided_by_name: "Meera Iyer",
      decision_payload: { send_back_to: "compliance" },
    });
    const again = review("compliance_review", compliance(4), { requested_at: AT_1012 });
    const item = atReview(open("compliance_review", compliance(4)), { phase: RESPONSE });
    expect(sentenceOf(item, { gates: [sentBack, again] })).toBe(
      "Meera Iyer sent this bid back from the sign-off to compliance on 16 Dec. TenderOS answered 38 requirements from your library. 34 are met. The other four need your judgement.",
    );
  });
});

describe("compliance: answers that still need this person", () => {
  const mine = (summary: ComplianceReviewSummary) => atReview(open("compliance_review", summary));

  it("none approved yet: the other four need your judgement", () => {
    const item = mine(compliance(4));
    const now = words(item);
    expect(now.line).toEqual({ before: "Asha, ", marked: "four answers need you", after: "." });
    expect(plain(now.sentence)).toBe(
      "TenderOS answered 38 requirements from your library. 34 are met. The other four need your judgement.",
    );
    expect(now.buttons).toEqual([link("Review the four", to(item, "compliance"), true)]);
    expect(now.tally).toEqual([
      { label: "met", count: 34, tone: "amber" },
      { label: "partly met", count: 3, tone: "slate" },
      { label: "not met", count: 1, tone: "alarm" },
    ]);
    expect(now.panel).toEqual({ kind: "start_with", gateType: "compliance_review" });
  });

  it("some approved, some left: two more are approved, two still need you", () => {
    const item = mine(compliance(2));
    const now = words(item);
    expect(now.line).toEqual({ before: "Asha, ", marked: "two answers need you", after: "." });
    expect(plain(now.sentence)).toBe(
      "TenderOS answered 38 requirements from your library. 34 are met and two more are approved. Two still need your judgement.",
    );
    expect(now.buttons).toEqual([link("Review the two", to(item, "compliance"), true)]);
  });

  it("none left: compliance is ready to confirm", () => {
    const item = mine(compliance(0));
    const now = words(item);
    expect(now.line).toEqual({
      before: "Asha, ",
      marked: "compliance is ready to confirm",
      after: ".",
    });
    expect(plain(now.sentence)).toBe(
      "TenderOS answered 38 requirements from your library. 34 are met and four more are approved.",
    );
    expect(now.buttons).toEqual([link("Review compliance", to(item, "compliance"), true)]);
  });

  it("none left because every answer is met", () => {
    const now = words(mine(compliance(0, { fully_compliant: 38 })));
    expect(said(now.line)).toBe("Asha, compliance is ready to confirm.");
    expect(plain(now.sentence)).toBe(
      "TenderOS answered 38 requirements from your library. All 38 are met.",
    );
  });

  // Met answers can need a person too: opened again, or given for older words.
  // `again` of the 34 do.
  const withAgain = (left: number, again: number, status_counts?: Record<string, number>) => ({
    ...compliance(left, status_counts),
    met_needs_judgement_count: again,
  });
  const sentenceFor = (summary: ComplianceReviewSummary) => plain(words(mine(summary)).sentence);

  it("some met answers need them too: the parts still add up to all of them", () => {
    const item = mine(withAgain(5, 1));
    const now = words(item);
    expect(now.line).toEqual({ before: "Asha, ", marked: "five answers need you", after: "." });
    expect(plain(now.sentence)).toBe(
      "TenderOS answered 38 requirements from your library. 33 are met and need nothing from you. The other five need your judgement.",
    );
    // The tally counts every met answer, whoever it needs.
    expect(now.tally).toContainEqual({ label: "met", count: 34, tone: "amber" });
    expect(now.buttons).toEqual([link("Review the five", to(item, "compliance"), true)]);
  });

  it("some met answers need them too, and some of the rest are approved", () => {
    expect(sentenceFor(withAgain(3, 1))).toBe(
      "TenderOS answered 38 requirements from your library. 33 are met and need nothing from you, and two more are approved. Three still need your judgement.",
    );
    expect(sentenceFor(withAgain(4, 1))).toBe(
      "TenderOS answered 38 requirements from your library. 33 are met and need nothing from you, and one more is approved. Four still need your judgement.",
    );
  });

  it("the only one left is a met answer", () => {
    expect(sentenceFor(withAgain(1, 1, { fully_compliant: 38 }))).toBe(
      "TenderOS answered 38 requirements from your library. 37 are met and need nothing from you. The other one needs your judgement.",
    );
  });

  it("one met answer that needs nobody", () => {
    expect(sentenceFor(withAgain(37, 1, { fully_compliant: 2, non_compliant: 36 }))).toBe(
      "TenderOS answered 38 requirements from your library. One is met and needs nothing from you. The other 37 need your judgement.",
    );
  });

  it("every met answer needs them: it never says that none are met", () => {
    expect(sentenceFor(withAgain(6, 2, { fully_compliant: 2, non_compliant: 36 }))).toBe(
      "TenderOS answered 38 requirements from your library. Six still need your judgement.",
    );
    // None is met: said as before.
    expect(sentenceFor(compliance(38, { non_compliant: 38 }))).toBe(
      "TenderOS answered 38 requirements from your library. None are met. The other 38 need your judgement.",
    );
  });

  it("nobody is needed, and something still blocks the sign-off", () => {
    const blocked = (count: number | null, status_counts?: Record<string, number>) =>
      mine({ ...compliance(0, status_counts), blocking_count: count });
    const one = words(blocked(1));
    // The review can be confirmed: it is the sign-off that stops.
    expect(said(one.line)).toBe("Asha, compliance is ready to confirm.");
    expect(plain(one.sentence)).toBe(
      "TenderOS answered 38 requirements from your library. 34 are met and four more are approved. One requirement still blocks the sign-off.",
    );
    expect(plain(words(blocked(2, { fully_compliant: 38 })).sentence)).toBe(
      "TenderOS answered 38 requirements from your library. All 38 are met. Two requirements still block the sign-off.",
    );
    // Nothing blocks, and a review stored before the count: not a word of it.
    for (const none of [0, null]) {
      expect(plain(words(blocked(none)).sentence)).toBe(
        "TenderOS answered 38 requirements from your library. 34 are met and four more are approved.",
      );
    }
  });

  it("somebody is needed: what blocks is not said beside it", () => {
    expect(sentenceFor({ ...compliance(4), blocking_count: 3 })).toBe(
      "TenderOS answered 38 requirements from your library. 34 are met. The other four need your judgement.",
    );
  });

  it("no count at all: no number is claimed, in the line or on the button", () => {
    const item = mine(compliance());
    const now = words(item);
    expect(now.line).toEqual({ before: "Asha, ", marked: "compliance needs you", after: "." });
    expect(now.buttons).toEqual([link("Review compliance", to(item, "compliance"), true)]);
    expect(plain(now.sentence)).toBe(
      "TenderOS answered 38 requirements from your library. 34 are met.",
    );
    // A review opened before the counts by status: nothing but the total.
    const bare = words(mine(compliance(undefined, null)));
    expect(said(bare.line)).toBe("Asha, compliance needs you.");
    expect(plain(bare.sentence)).toBe("TenderOS answered 38 requirements from your library.");
    expect(bare.tally).toBeNull();
  });

  it("exactly one left: one answer needs you, and the button is Review the answer", () => {
    const counts = { fully_compliant: 37, non_compliant: 1 };
    const item = mine(compliance(1, counts));
    const now = words(item);
    expect(now.line).toEqual({ before: "Asha, ", marked: "one answer needs you", after: "." });
    expect(now.buttons).toEqual([link("Review the answer", to(item, "compliance"), true)]);
    expect(plain(now.sentence)).toBe(
      "TenderOS answered 38 requirements from your library. 37 are met. The other one needs your judgement.",
    );
    expect(sentenceOf(mine(compliance(1)))).toBe(
      "TenderOS answered 38 requirements from your library. 34 are met and three more are approved. One still needs your judgement.",
    );
  });

  it("goes down as answers are approved: the live count, not the snapshot's", () => {
    // Four needed a person when the review opened; two do now.
    const item = mine(compliance(4));
    const gates = [
      review("compliance_review", compliance(4), { live_summary: live(compliance(2)) }),
    ];
    const now = words(item, { gates });
    expect(said(now.line)).toBe("Asha, two answers need you.");
    expect(now.buttons).toEqual([link("Review the two", to(item, "compliance"), true)]);
    expect(plain(now.sentence)).toBe(
      "TenderOS answered 38 requirements from your library. 34 are met and two more are approved. Two still need your judgement.",
    );
  });

  describe("when some of them are closed to this person", () => {
    const ALL = "TenderOS answered 38 requirements from your library.";
    const now = (left: number, closed: number, status_counts?: Record<string, number>) => {
      const item = mine(compliance(4));
      const live_summary = live(compliance(left, status_counts), closed);
      const all = words(item, {
        gates: [review("compliance_review", compliance(4), { live_summary })],
      });
      return {
        item,
        line: all.line,
        buttons: all.buttons,
        says: said(all.line),
        sentence: plain(all.sentence),
      };
    };

    it("the line and the button count their own, and the sentence says whom the rest wait for", () => {
      const { item, says, sentence, buttons } = now(4, 2);
      expect(says).toBe("Asha, two answers need you.");
      expect(sentence).toBe(
        `${ALL} 34 are met. Two of the other four need your judgement, and two wait for somebody else.`,
      );
      expect(buttons).toEqual([link("Review the two", to(item, "compliance"), true)]);
    });

    it("reads right for one of each", () => {
      const { item, says, sentence, buttons } = now(2, 1, {
        fully_compliant: 36,
        non_compliant: 2,
      });
      expect(says).toBe("Asha, one answer needs you.");
      expect(sentence).toBe(
        `${ALL} 36 are met. One of the other two needs your judgement, and one waits for somebody else.`,
      );
      expect(buttons).toEqual([link("Review the answer", to(item, "compliance"), true)]);
    });

    it("says that they still need it where others beside them are approved", () => {
      expect(now(3, 2).sentence).toBe(
        `${ALL} 34 are met and one more is approved. One still needs your judgement, and two wait for somebody else.`,
      );
      expect(now(3, 1).sentence).toBe(
        `${ALL} 34 are met and one more is approved. Two still need your judgement, and one waits for somebody else.`,
      );
    });

    it("with none of their own left, nothing is marked and the review is still theirs", () => {
      const { item, line, sentence, buttons } = now(4, 4);
      expect(line).toEqual({
        before: "Asha, four answers wait for somebody else.",
        marked: null,
        after: "",
      });
      expect(sentence).toBe(
        `${ALL} 34 are met. Your role cannot open what TenderOS read for the other four. You can still finish the review.`,
      );
      expect(buttons).toEqual([link("Review compliance", to(item, "compliance"), true)]);
    });

    it("the same for one", () => {
      const { says, sentence } = now(1, 1, { fully_compliant: 37, non_compliant: 1 });
      expect(says).toBe("Asha, one answer waits for somebody else.");
      expect(sentence).toBe(
        `${ALL} 37 are met. Your role cannot open what TenderOS read for the other one. You can still finish the review.`,
      );
    });

    it("the same where others beside them are approved: they are not “the other” ones", () => {
      expect(now(2, 2).sentence).toBe(
        `${ALL} 34 are met and two more are approved. Your role cannot open what TenderOS read for the two that wait. You can still finish the review.`,
      );
      expect(now(1, 1).sentence).toBe(
        `${ALL} 34 are met and three more are approved. Your role cannot open what TenderOS read for the one that waits. You can still finish the review.`,
      );
    });

    // Before the reviews are read.
    const atOnce = (summary: ComplianceReviewSummary, closed_needs_judgement_count: number) =>
      atReview(open("compliance_review", summary, { closed_needs_judgement_count }));

    it("the bid's own read has the count too", () => {
      expect(said(words(atOnce(compliance(4), 3)).line)).toBe("Asha, one answer needs you.");
    });

    // It is of this moment, and the other can be from when the review opened.
    it("there are never more of them than are left", () => {
      expect(said(words(atOnce(compliance(2), 5)).line)).toBe(
        "Asha, two answers wait for somebody else.",
      );
    });

    it("with no count of those left, or with none left, it says nothing of them", () => {
      expect(sentenceOf(atOnce(compliance(), 2))).toBe(`${ALL} 34 are met.`);
      expect(sentenceOf(atOnce(compliance(0), 2))).toBe(
        `${ALL} 34 are met and four more are approved.`,
      );
    });

    it("begins with a capital when the person has no first name", () => {
      expect(said(words(atOnce(compliance(2), 2), { name: null }).line)).toBe(
        "Two answers wait for somebody else.",
      );
    });
  });

  it("starts with a capital when the person has no first name", () => {
    expect(words(mine(compliance(4)), { name: null }).line).toEqual({
      before: "",
      marked: "Four answers need you",
      after: ".",
    });
  });
});

// ------------------------------------------------------------ a review that is someone else's

describe("a review that is someone else's", () => {
  const theirs = (gate_type: GateType, deciders: GateDecider[]) =>
    atReview(reviewOf(gate_type, { can_decide: false, deciders }));

  it("names one person who can decide, in the line", () => {
    const now = words(theirs("final_readiness", [MEERA]), { actions: TALENT });
    expect(now.line).toEqual({ before: "Meera Iyer has the next move.", marked: null, after: "" });
    expect(plain(now.sentence)).toBe(
      "Nothing for you to do now, Asha. It is theirs to sign the bid off, or to send it back with a note. Waiting since 10:12 today.",
    );
    expect(now.panel).toEqual({ kind: "standing", title: "What they are deciding on" });
    expect(now.under).toBeNull();
  });

  it("names two people who can decide, in the line", () => {
    const item = theirs("final_readiness", [MEERA, DEV]);
    const now = words(item, { actions: TALENT });
    expect(said(now.line)).toBe("Meera Iyer or Dev Kapoor has the next move.");
    expect(plain(now.sentence)).toBe(
      "Nothing for you to do now, Asha. It is theirs to sign the bid off, or to send it back with a note. Waiting since 10:12 today.",
    );
    expect(now.panel).toEqual({ kind: "standing", title: "What they are deciding on" });
    expect(sentenceOf(item, { actions: TALENT, name: null })).toBe(
      "Nothing for you to do now. It is theirs to sign the bid off, or to send it back with a note. Waiting since 10:12 today.",
    );
  });

  it("names the review with three or more, and the people in the sentence", () => {
    const four = words(theirs("commercial_approval", [KIRAN, VIKRAM, MEERA, DEV]), {
      actions: TALENT,
    });
    expect(four.line).toEqual({
      before: "Pricing is waiting for a decision.",
      marked: null,
      after: "",
    });
    expect(plain(four.sentence)).toBe(
      "Kiran Rao, Vikram Menon, Meera Iyer and 1 other can approve it. Nothing for you to do now, Asha. Home will say when there is.",
    );
    expect(four.panel).toEqual(STANDS);
    const three = theirs("commercial_approval", [KIRAN, VIKRAM, MEERA]);
    expect(lineOf(three, { actions: TALENT })).toBe("Pricing is waiting for a decision.");
    expect(sentenceOf(three, { actions: TALENT, name: null })).toBe(
      "Kiran Rao, Vikram Menon or Meera Iyer can approve it. Nothing for you to do now. Home will say when there is.",
    );
  });

  it("says nobody can decide it yet when nobody can", () => {
    const now = words(theirs("commercial_approval", []), { actions: TALENT });
    expect(said(now.line)).toBe("Pricing is waiting for a decision.");
    expect(now.line.marked).toBeNull();
    expect(plain(now.sentence)).toBe("Nobody here can approve pricing yet.");
    expect(now.panel).toEqual(STANDS);
  });

  it.each<[GateType, string]>([
    ["requirement_review", "The requirements are waiting for a decision."],
    ["compliance_review", "Compliance is waiting for a decision."],
    ["resource_selection", "The team is waiting for a decision."],
    ["commercial_approval", "Pricing is waiting for a decision."],
    ["finding_resolution", "The final check is waiting for a decision."],
    ["final_readiness", "The sign-off is waiting for a decision."],
    ["cost_budget", "The spend cap is waiting for a decision."],
  ])("names the review in the line: %s", (gateType, line) => {
    expect(lineOf(theirs(gateType, [KIRAN, VIKRAM, MEERA]), { actions: TALENT })).toBe(line);
    expect(lineOf(theirs(gateType, []), { actions: TALENT })).toBe(line);
  });

  it.each<[GateType, string]>([
    ["requirement_review", "confirm the requirements, or to send it back with a note"],
    ["compliance_review", "confirm compliance, or to send it back with a note"],
    ["resource_selection", "confirm the team, or to send it back with a note"],
    ["commercial_approval", "approve pricing, or to send it back with a note"],
    ["finding_resolution", "decide the final check, or to send it back with a note"],
    ["final_readiness", "sign the bid off, or to send it back with a note"],
    // The spend cap is approved or stopped, never sent back.
    ["cost_budget", "approve more spend, or to stop the bid"],
  ])("says what is theirs to do at %s", (gateType, theirsTo) => {
    expect(sentenceOf(theirs(gateType, [MEERA]), { actions: TALENT })).toBe(
      `Nothing for you to do now, Asha. It is theirs to ${theirsTo}. Waiting since 10:12 today.`,
    );
  });

  it("leaves the send-back out for a review that cannot be sent back again", () => {
    const item = theirs("compliance_review", [MEERA]);
    const atLimit = review("compliance_review", compliance(4), {
      allowed_decisions: ["approve", "reject"],
    });
    expect(sentenceOf(item, { actions: TALENT, gates: [atLimit] })).toBe(
      "Nothing for you to do now, Asha. It is theirs to confirm compliance. Waiting since 10:12 today.",
    );
  });

  it("gives the pages this person may still open, none of them primary", () => {
    const see = (gateType: GateType, actions: Actions = TALENT) => {
      const item = theirs(gateType, [MEERA]);
      return { item, buttons: words(item, { actions }).buttons };
    };
    const requirements = see("requirement_review");
    expect(requirements.buttons).toEqual([
      link("See the requirements", to(requirements.item, "requirements")),
    ]);
    const answers = see("compliance_review");
    expect(answers.buttons).toEqual([link("See the answers", to(answers.item, "compliance"))]);
    const team = see("resource_selection");
    expect(team.buttons).toEqual([link("See the team", to(team.item, "team"))]);
    const finalCheck = see("finding_resolution");
    expect(finalCheck.buttons).toEqual([
      link("Read the proposal", to(finalCheck.item, "proposal")),
      link("See the final check", to(finalCheck.item, "redteam")),
    ]);
    const last = see("final_readiness");
    expect(last.buttons).toEqual([
      link("Read the proposal", to(last.item, "proposal")),
      link("See the final check", to(last.item, "redteam")),
    ]);
    expect(see("cost_budget").buttons).toEqual([]);
  });

  it("opens pricing only for a role that may see pricing", () => {
    const item = theirs("commercial_approval", [MEERA]);
    expect(words(item, { actions: acts("view_pricing") }).buttons).toEqual([
      link("See pricing", to(item, "commercial")),
    ]);
    const without = words(item, { actions: TALENT });
    expect(without.buttons).toEqual([
      link("See the answers", to(item, "compliance")),
      link("See the team", to(item, "team")),
    ]);
    expect(without.buttons.map((one) => one.words)).not.toContain("See pricing");
    // Nor a pricing number anywhere in the words.
    expect(`${said(without.line)} ${plain(without.sentence)}`).not.toMatch(/finding|critical/);
  });
});

// ------------------------------------------------------------ whose move the line marks

describe("the mark and the name are in the large line only when the move is this person's", () => {
  const oneFailed = bid({ documents: { total: 2, parsed: 1, failed: 1 } });
  const failedDocsOf = [failedDoc(), doc()];
  const workbook = [failedDoc({ doc_type: "pricing_workbook" }), doc()];
  const ended = (status: string, kind: Parameters<typeof outcome>[0]) =>
    bid({ documents: READ, run: run({ status }), outcome: outcome(kind) });
  const signed = bid({ run: run({ status: "completed" }), outcome: outcome("signed_off") });

  const mine: [string, BidListItemResponse, Given][] = [
    ["no documents", bid(), {}],
    ["a failed file", oneFailed, { docs: failedDocsOf }],
    ["ready to start", bid({ documents: READ }), {}],
    ["signed off", signed, {}],
    ...everyReview().map((gate): [string, BidListItemResponse, Given] => [
      `a review of ${gate.gate_type}`,
      atReview(gate),
      {},
    ]),
  ];

  const notMine: [string, BidListItemResponse, Given][] = [
    ["no documents", bid(), { actions: APPROVER }],
    ["files being read", bid({ documents: { total: 3, parsed: 1, failed: 0 } }), {}],
    ["a failed file", oneFailed, { docs: failedDocsOf, actions: APPROVER }],
    ["a failed file of a refused kind", oneFailed, { docs: workbook, actions: WRITER }],
    ["ready to start", bid({ documents: READ }), { actions: WRITER }],
    ["working", working("extracting_requirements"), {}],
    ["revising", working("drafting", { phase: SUBMISSION }), {}],
    ["moving on", working("awaiting_compliance_review"), {}],
    ["a failed run", ended("failed", "failed"), {}],
    ["a cancelled run", ended("cancelled", "cancelled"), {}],
    ["a stopped run", ended("stopped", "stopped"), {}],
    ["a run sent back", ended("completed", "changes_requested"), {}],
    ["a run with no outcome", bid({ documents: READ, run: run({ status: "completed" }) }), {}],
    ["signed off", signed, { actions: WRITER }],
    ...everyReview({ can_decide: false, deciders: [MEERA] }).map(
      (gate): [string, BidListItemResponse, Given] => [
        `a review of ${gate.gate_type} with one decider`,
        atReview(gate),
        { actions: TALENT },
      ],
    ),
    ...everyReview({ can_decide: false, deciders: [KIRAN, MEERA, DEV] }).map(
      (gate): [string, BidListItemResponse, Given] => [
        `a review of ${gate.gate_type} with three deciders`,
        atReview(gate),
        { actions: TALENT },
      ],
    ),
    ...everyReview({ can_decide: false, deciders: [] }).map(
      (gate): [string, BidListItemResponse, Given] => [
        `a review of ${gate.gate_type} with no decider`,
        atReview(gate),
        { actions: TALENT },
      ],
    ),
  ];

  it.each(mine)("mine: %s", (_, item, given) => {
    const { line } = words(item, given);
    expect(line.marked).not.toBeNull();
    expect(said(line)).toContain("Asha");
    // With no first name the mark stays and the line starts with a capital.
    const nameless = words(item, { ...given, name: null }).line;
    expect(nameless.marked).not.toBeNull();
    expect(said(nameless)).not.toContain("Asha");
    expect(said(nameless).charAt(0)).toBe(said(nameless).charAt(0).toUpperCase());
  });

  it.each(notMine)("not mine: %s", (_, item, given) => {
    const { line } = words(item, given);
    expect(line.marked).toBeNull();
    expect(said(line)).not.toContain("Asha");
  });

  // The one place where the band asks nothing (DESIGN.md, What matters looks
  // it, rule 4).
  it.each<TenderStatus>(["submitted", "won", "lost", "withdrawn"])(
    "closed as %s: only a win is marked, for everybody",
    (status) => {
      for (const actions of [MANAGER, TALENT]) {
        const { marked } = words(bid({ status }), { actions }).line;
        expect(marked).toBe(status === "won" ? "won this one" : null);
      }
    },
  );
});

// ------------------------------------------------------------ the run ended

describe("the run failed", () => {
  // 02:14 on 18 Dec, in India.
  const ENDED = "2026-12-17T20:44:00Z";
  const failed = (
    reason: RunFailureReason | null = { code: "TIMED_OUT", message: "Timed out" },
    overrides: Partial<BidListItemResponse> = {},
    completed_at: string | null = ENDED,
  ) =>
    bid({
      documents: READ,
      run: run({ status: "failed", completed_at }),
      outcome: outcome("failed", { reason }),
      ...overrides,
    });

  it("says where it stopped and why, and offers a new run to a person who may start one", () => {
    const item = failed();
    const now = words(item);
    expect(now.line).toEqual({
      before: "The run stopped while taking the requirements.",
      marked: null,
      after: "",
    });
    expect(now.pill).toEqual({ tone: "alarm", words: "Run failed" });
    expect(plain(now.sentence)).toBe(
      "It ran past its time limit at 02:14 today. All three documents are safe, so there is nothing to upload again. A new run starts from the beginning.",
    );
    expect(now.buttons).toEqual([
      act("Start a new run", "start", true),
      link("Check the documents", to(item, "documents")),
    ]);
    expect(now.under).toBe("A bid manager or an admin can start it.");
    expect(now.held).toBeNull();
    expect(now.panel).toEqual(ON_BID);
  });

  it("tells a person who cannot start a run that nothing is theirs to do", () => {
    const item = failed();
    const now = words(item, { actions: WRITER });
    expect(said(now.line)).toBe("The run stopped while taking the requirements.");
    expect(plain(now.sentence)).toBe(
      "It ran past its time limit at 02:14 today. All three documents are safe, so there is nothing to upload again. A new run starts from the beginning. Nothing for you to do now, Asha.",
    );
    expect(now.buttons).toEqual([link("Check the documents", to(item, "documents"))]);
    expect(now.under).toBe("A bid manager or an admin can start a new run.");
    expect(now.held).toBeNull();
    expect(words(item, { actions: WRITER, roles: null }).under).toBeNull();
  });

  it("says the run stopped before it began when it had no step", () => {
    const item = bid({
      documents: READ,
      run: run({ status: "failed", step: null, completed_at: ENDED }),
      outcome: outcome("failed"),
    });
    expect(lineOf(item)).toBe("The run stopped before it began.");
  });

  it.each<[string, string]>([
    ["TIMED_OUT", "It ran past its time limit at 02:14 today."],
    ["WORKER_LOST", "The machine running it was lost at 02:14 today."],
    ["NEXT_STEP_NOT_STARTED", "Its next step did not start."],
    ["AI_PROVIDER_FAILED", "The AI provider did not answer."],
    ["AI_ANSWER_UNREADABLE", "The AI provider's answer could not be read."],
    ["UNEXPECTED_ERROR", "It met an unexpected error."],
    // A code this version does not know: the api's own message.
    ["SOMETHING_NEW", "The planner gave up."],
  ])("gives the reason for %s", (code, because) => {
    const reason = { code, message: "The planner gave up" } as RunFailureReason;
    expect(sentenceOf(failed(reason))).toBe(
      `${because} All three documents are safe, so there is nothing to upload again. A new run starts from the beginning.`,
    );
  });

  it("gives the day when the run did not end today", () => {
    // 02:14 on 17 Dec, in India.
    const item = failed(undefined, {}, "2026-12-16T20:44:00Z");
    expect(sentenceOf(item)).toBe(
      "It ran past its time limit on 17 Dec. All three documents are safe, so there is nothing to upload again. A new run starts from the beginning.",
    );
  });

  it.each([
    [1, "The document is safe, so there is nothing to upload again."],
    [2, "Both documents are safe, so there is nothing to upload again."],
    [3, "All three documents are safe, so there is nothing to upload again."],
  ])("says the files are safe only when every one of %i is read", (total, safe) => {
    const read = failed(undefined, { documents: { total, parsed: total, failed: 0 } });
    expect(sentenceOf(read)).toBe(
      `It ran past its time limit at 02:14 today. ${safe} A new run starts from the beginning.`,
    );
    const unread = failed(undefined, { documents: { total, parsed: total - 1, failed: 0 } });
    expect(sentenceOf(unread)).toBe(
      "It ran past its time limit at 02:14 today. A new run starts from the beginning.",
    );
    expect(sentenceOf(unread)).not.toMatch(/safe/);
  });

  it("does not say the files are safe when one could not be read", () => {
    const item = failed(undefined, { documents: { total: 3, parsed: 2, failed: 1 } });
    expect(sentenceOf(item)).toBe(
      "It ran past its time limit at 02:14 today. A new run starts from the beginning.",
    );
  });
});

describe("the run ended in another way", () => {
  it("cancelled: when, that the work is kept, and a new run", () => {
    // 09:40 in India.
    const item = bid({
      documents: READ,
      run: run({ status: "cancelled", completed_at: "2026-12-18T04:10:00Z" }),
      outcome: outcome("cancelled"),
    });
    const gates = [review("requirement_review", REQUIREMENTS, approvedBy(KIRAN, AT_1012))];
    const now = words(item, { gates });
    expect(now.line).toEqual({ before: "This run was cancelled.", marked: null, after: "" });
    expect(plain(now.sentence)).toBe(
      "It was cancelled at 09:40 today. Work already done is kept. A new run starts from the beginning.",
    );
    expect(now.pill).toBeNull();
    expect(now.buttons).toEqual([
      act("Start a new run", "start", true),
      link("Check the documents", to(item, "documents")),
    ]);
    expect(now.under).toBe("A bid manager or an admin can start it.");
    expect(now.panel).toEqual(STANDS);
    const cannot = words(item, { gates, actions: WRITER });
    expect(cannot.buttons).toEqual([link("Check the documents", to(item, "documents"))]);
    expect(cannot.under).toBe("A bid manager or an admin can start a new run.");
    // Cancelled before any review: the files. Reviews not read yet: the
    // standing panel, which waits for them.
    expect(words(item, { gates: [] }).panel).toEqual(ON_BID);
    expect(words(item, { gates: null }).panel).toEqual(STANDS);
  });

  it("stopped by a reviewer: who, where and when, and a new run that is not primary", () => {
    const stopped = (decided_by_name: string | null) =>
      bid({
        documents: READ,
        run: run({ status: "stopped", completed_at: "2026-12-15T06:00:00Z" }),
        outcome: outcome("stopped", {
          gate_type: "commercial_approval",
          decided_by_name,
          decided_at: "2026-12-15T06:00:00Z",
        }),
      });
    const item = stopped("Vikram Menon");
    const now = words(item);
    expect(now.line).toEqual({
      before: "Vikram Menon stopped this bid at the pricing review.",
      marked: null,
      after: "",
    });
    expect(plain(now.sentence)).toBe(
      "It was stopped on 15 Dec. A new run starts from the beginning.",
    );
    expect(now.buttons).toEqual([act("Start a new run", "start", false)]);
    expect(now.under).toBe("A bid manager or an admin can start it.");
    expect(now.panel).toEqual({ kind: "record" });
    expect(lineOf(stopped(null))).toBe("This bid was stopped at the pricing review.");
    const cannot = words(item, { actions: WRITER });
    expect(cannot.buttons).toEqual([]);
    expect(cannot.under).toBe("A bid manager or an admin can start a new run.");
  });

  it("sent back on an old run: who asked for changes, where and when", () => {
    const sentBack = (decided_by_name: string | null) =>
      bid({
        documents: READ,
        run: run({ status: "completed", completed_at: "2026-12-02T06:00:00Z" }),
        outcome: outcome("changes_requested", {
          gate_type: "compliance_review",
          decided_by_name,
          decided_at: "2026-12-02T06:00:00Z",
        }),
      });
    const now = words(sentBack("Kiran Rao"));
    expect(now.line).toEqual({
      before: "Kiran Rao asked for changes at the compliance review.",
      marked: null,
      after: "",
    });
    expect(plain(now.sentence)).toBe(
      "That run ended there on 2 Dec. A new run starts from the beginning.",
    );
    expect(now.buttons).toEqual([act("Start a new run", "start", true)]);
    expect(now.panel).toEqual({ kind: "record" });
    expect(lineOf(sentBack(null))).toBe("Changes were asked for at the compliance review.");
    expect(words(sentBack("Kiran Rao"), { actions: WRITER }).buttons).toEqual([]);
  });

  it("a run with no outcome the api knows: only that no run is going", () => {
    const item = bid({ documents: READ, run: run({ status: "completed" }) });
    const now = words(item);
    expect(now.line).toEqual({ before: "This bid has no run going.", marked: null, after: "" });
    expect(plain(now.sentence)).toBe("Its last run has ended.");
    expect(now.buttons).toEqual([act("Start a new run", "start", true)]);
    expect(now.panel).toEqual(ON_BID);
    expect(words(item, { actions: WRITER }).buttons).toEqual([]);
  });
});

describe("a new run is held while a file is unread or could not be read", () => {
  const ENDINGS = [
    ["failed", "failed", "failed"],
    ["cancelled", "cancelled", "cancelled"],
    ["stopped", "stopped", "stopped"],
    ["sent back", "completed", "changes_requested"],
  ] as const;
  const ended = (
    status: string,
    kind: Parameters<typeof outcome>[0],
    documents: BidListItemResponse["documents"],
  ) =>
    bid({
      documents,
      run: run({ status, completed_at: "2026-12-15T06:00:00Z" }),
      outcome: outcome(kind, { gate_type: "compliance_review" }),
    });
  const startOf = (item: BidListItemResponse, given: Given = {}) =>
    words(item, given).buttons.find((one) => one.words === "Start a new run");

  it.each(ENDINGS)("after a %s run, with a file still being read", (_, status, kind) => {
    const item = ended(status, kind, { total: 5, parsed: 3, failed: 0 });
    const now = words(item);
    // The button stays, and the reason is beside it with the way to the documents.
    expect(startOf(item)).toMatchObject({ kind: "act", act: "start" });
    expect(now.held).toEqual({
      words: "Two of five files are still being read. A run can start once they are read.",
      to: to(item, "documents"),
    });
  });

  it.each(ENDINGS)("after a %s run, with a file that could not be read", (_, status, kind) => {
    const item = ended(status, kind, { total: 3, parsed: 2, failed: 1 });
    expect(startOf(item)).toMatchObject({ kind: "act", act: "start" });
    // No page can replace or remove a file after a run, so it is not said.
    expect(words(item).held).toEqual({
      words: "One file could not be read. A run can start once every file is read.",
      to: to(item, "documents"),
    });
  });

  it.each(ENDINGS)("after a %s run, not held once every file is read", (_, status, kind) => {
    const item = ended(status, kind, READ);
    expect(startOf(item)).toMatchObject({ kind: "act", act: "start" });
    expect(words(item).held).toBeNull();
  });

  it.each(ENDINGS)(
    "after a %s run, nothing is held for one who cannot start",
    (_, status, kind) => {
      const item = ended(status, kind, { total: 5, parsed: 3, failed: 0 });
      expect(startOf(item, { actions: WRITER })).toBeUndefined();
      expect(words(item, { actions: WRITER }).held).toBeNull();
    },
  );

  it("is held after a run with no outcome the api knows, too", () => {
    const item = bid({
      documents: { total: 5, parsed: 3, failed: 0 },
      run: run({ status: "completed" }),
    });
    expect(startOf(item)).toMatchObject({ kind: "act", act: "start" });
    expect(words(item).held?.to).toBe(to(item, "documents"));
  });

  it.each([
    [
      { total: 5, parsed: 4, failed: 0 },
      "One of five files is still being read. A run can start once it is read.",
    ],
    [
      { total: 1, parsed: 0, failed: 0 },
      "The file is still being read. A run can start once it is read.",
    ],
    [
      { total: 4, parsed: 2, failed: 2 },
      "Two files could not be read. A run can start once every file is read.",
    ],
    // A file that could not be read is said before one still being read.
    [
      { total: 4, parsed: 2, failed: 1 },
      "One file could not be read. A run can start once every file is read.",
    ],
    [
      { total: 0, parsed: 0, failed: 0 },
      "This bid has no documents. A run can start once they are added and read.",
    ],
  ])("gives the reason for %o", (documents, reason) => {
    expect(words(ended("cancelled", "cancelled", documents)).held?.words).toBe(reason);
  });
});

// ------------------------------------------------------------ signed off, and closed

describe("signed off", () => {
  const signed = (overrides: Partial<BidListItemResponse> = {}) =>
    bid({
      submission_due_at: DUE,
      due_time_set: true,
      phase: SUBMISSION,
      run: run({ status: "completed" }),
      outcome: outcome("signed_off", {
        gate_type: "final_readiness",
        decided_by_name: "Meera Iyer",
        decided_at: "2026-12-16T10:50:00Z",
      }),
      ...overrides,
    });

  // What is said to the person who sends it in is packWords.test.ts's. Here:
  // that this page's words take it, and which panel goes with it.
  it("asks the person who sends it in, beside the sign-off's record", () => {
    const now = words(signed(), { pack: { pack: null, failed: false, making: false } });
    expect(now.waiting).toBe(false);
    expect(now.line).toEqual({
      before: "It is signed off, Asha. ",
      marked: "Now send it in",
      after: ".",
    });
    expect(now.buttons.map((one) => one.words)).toEqual(["Make the pack", "Mark as submitted"]);
    expect(now.panel).toEqual({ kind: "record" });
  });

  it("waits while the pack has not been read, for the person who sends it in and nobody else", () => {
    expect(words(signed()).waiting).toBe(true);
    expect(words(signed(), { actions: WRITER }).waiting).toBe(false);
  });

  it("tells anyone else who makes the pack", () => {
    const item = signed();
    const now = words(item, { actions: WRITER });
    expect(now.line).toEqual({ before: "This bid is signed off.", marked: null, after: "" });
    expect(plain(now.sentence)).toBe(
      "Nothing for you to do now, Asha. A bid manager or an admin makes the pack and sends it in.",
    );
    expect(now.buttons).toEqual([link("Read the proposal", to(item, "proposal"))]);
    expect(now.panel).toEqual({ kind: "record" });
    expect(sentenceOf(item, { actions: WRITER, roles: null, name: null })).toBe(
      "Nothing for you to do now.",
    );
  });
});

describe("closed", () => {
  // Its line, sentence and buttons are closedWords.test.ts's.
  const CLOSED = ["submitted", "won", "lost", "withdrawn"] as const;

  it.each(CLOSED)("%s: the sign-off's record, when it was signed off first", (status) => {
    const item = bid({
      status,
      phase: SUBMISSION,
      run: run({ status: "completed" }),
      outcome: outcome("signed_off"),
    });
    expect(words(item).panel).toEqual({ kind: "record" });
    expect(words(item, { actions: acts() }).panel).toEqual({ kind: "record" });
  });

  it.each(CLOSED)("%s: where the bid stood, when it was not", (status) => {
    const item = bid({ status, phase: RESPONSE, run: run({ status: "cancelled" }) });
    expect(words(item).panel).toEqual({ kind: "standing", title: "Where the bid stood" });
  });

  it("has nothing of an open bid: no held start, no progress, no pack to read", () => {
    const item = bid({ status: "lost", phase: RESPONSE, run: run() });
    expect(words(item)).toMatchObject({ held: null, progress: null, tally: null, unread: null });
  });
});

// ------------------------------------------------------------ the top of the page

describe("headWords: how long is left", () => {
  const due = (submission_due_at: string | null, due_time_set = false) =>
    bid({ submission_due_at, due_time_set });

  it("counts the days in ink when more than three are left", () => {
    expect(headWords(due(DUE, true), "working", NOW)).toEqual({
      days: "21 days left",
      tone: "figure",
      due: "Due Friday, 8 Jan 2027, 15:00 IST",
    });
    expect(headWords(due(dueOn(22)), "working", NOW)).toEqual({
      days: "4 days left",
      tone: "figure",
      due: "Due Tuesday, 22 Dec 2026, time not set",
    });
  });

  it("is in alarm within three IST days", () => {
    expect(headWords(due(dueOn(21)), "review", NOW)).toEqual({
      days: "3 days left",
      tone: "alarm",
      due: "Due Monday, 21 Dec 2026, time not set",
    });
    expect(headWords(due(dueOn(19)), "files_in", NOW)).toMatchObject({
      days: "1 day left",
      tone: "alarm",
    });
  });

  it("says Due today, in alarm", () => {
    expect(headWords(due(dueOn(18)), "working", NOW)).toEqual({
      days: "Due today",
      tone: "alarm",
      due: "Due Friday, 18 Dec 2026, time not set",
    });
    expect(headWords(due("2026-12-18T18:00:00+05:30", true), "working", NOW)).toEqual({
      days: "Due today",
      tone: "alarm",
      due: "Due Friday, 18 Dec 2026, 18:00 IST",
    });
  });

  it("is never in alarm on a signed-off bid, however close its deadline", () => {
    expect(headWords(due(dueOn(19)), "signed_off", NOW)).toMatchObject({
      days: "1 day left",
      tone: "figure",
    });
    expect(headWords(due(dueOn(18)), "signed_off", NOW)).toMatchObject({
      days: "Due today",
      tone: "figure",
    });
    expect(headWords(due(DUE, true), "signed_off", NOW)).toEqual({
      days: "21 days left",
      tone: "figure",
      due: "Due Friday, 8 Jan 2027, 15:00 IST",
    });
  });

  it("says Deadline passed, never in alarm and never overdue", () => {
    const passed = headWords(due(dueOn(17)), "working", NOW);
    expect(passed).toEqual({
      days: "Deadline passed",
      tone: "passed",
      due: "Was due Thursday, 17 Dec 2026, time not set",
    });
    expect(JSON.stringify(passed)).not.toMatch(/overdue/i);
    // On the day itself, once the time has come.
    expect(headWords(due("2026-12-18T10:00:00+05:30", true), "review", NOW)).toEqual({
      days: "Deadline passed",
      tone: "passed",
      due: "Was due Friday, 18 Dec 2026, 10:00 IST",
    });
    expect(headWords(due(dueOn(17)), "signed_off", NOW).tone).toBe("passed");
  });

  it("says No deadline set, with nothing under it", () => {
    expect(headWords(due(null), "working", NOW)).toEqual({
      days: "No deadline set",
      tone: "none",
      due: null,
    });
  });

  it("says time not set for a date with no time", () => {
    expect(headWords(due("2027-01-08T23:59:59+05:30"), "working", NOW).due).toBe(
      "Due Friday, 8 Jan 2027, time not set",
    );
  });

  it.each<[TenderStatus, string]>([
    ["submitted", "Submitted"],
    ["won", "Won"],
    ["lost", "Lost"],
    ["withdrawn", "Withdrawn"],
  ])("shows how a closed bid closed: %s", (status, word) => {
    // A bid can be sent in early: its deadline is still to come, until it is not.
    const item = bid({ status, submission_due_at: DUE, due_time_set: true });
    const on = "Friday, 8 Jan 2027, 15:00 IST";
    const at = (now: string) => headWords(item, "closed", new Date(now));
    expect(at("2027-01-08T09:29:59Z")).toEqual({ days: word, tone: "figure", due: `Due ${on}` });
    expect(at("2027-01-08T09:30:01Z")).toEqual({
      days: word,
      tone: "figure",
      due: `Was due ${on}`,
    });
    // Never in alarm, however close the date.
    const close = bid({ status, submission_due_at: dueOn(19) });
    expect(headWords(close, "closed", NOW).tone).toBe("figure");
    expect(headWords(bid({ status }), "closed", NOW)).toEqual({
      days: word,
      tone: "figure",
      due: null,
    });
  });
});

// ------------------------------------------------------------ the panels' rows

describe("fileLines: the bid's files, one line each", () => {
  it("puts a file that could not be read first, and says what each is", () => {
    const docs = [
      doc({ id: "doc-a", filename: "KMRC_RFP.pdf", page_count: 240 }),
      doc({
        id: "doc-b",
        filename: "Rates.xlsx",
        doc_type: "pricing_workbook",
        page_count: null,
        sheet_count: 4,
      }),
      doc({ id: "doc-c", filename: "Corrigendum.pdf", page_count: null, parse_status: "pending" }),
      failedDoc({ id: "doc-d" }),
    ];
    expect(fileLines(docs, false)).toEqual([
      { id: "doc-d", name: "Annexure_B_drawings.pdf", status: "Could not be read", tone: "alarm" },
      { id: "doc-a", name: "KMRC_RFP.pdf", status: "Read, 240 pages", tone: "quiet" },
      { id: "doc-b", name: "Rates.xlsx", status: "Read, 4 sheets", tone: "quiet" },
      { id: "doc-c", name: "Corrigendum.pdf", status: "Being read", tone: "quiet" },
    ]);
  });

  it("counts one page and one sheet, and says only Read with neither count", () => {
    const status = (overrides: Partial<DocumentResponse>) =>
      fileLines([doc(overrides)], false)[0].status;
    expect(status({ page_count: 1 })).toBe("Read, 1 page");
    expect(status({ page_count: null, sheet_count: 1 })).toBe("Read, 1 sheet");
    expect(status({ page_count: null })).toBe("Read");
    expect(status({ page_count: null, sheet_count: null })).toBe("Read");
  });

  it("says what the run does with each file while it takes the requirements", () => {
    const docs = [
      doc({
        id: "doc-a",
        filename: "KMRC_RFP.pdf",
        being_read: true,
        extraction_state: "not_read",
      }),
      doc({
        id: "doc-b",
        filename: "Rates.xlsx",
        doc_type: "pricing_workbook",
        page_count: null,
        sheet_count: 4,
      }),
      // Added after the run began: not on its list.
      doc({
        id: "doc-c",
        filename: "Corrigendum.pdf",
        being_read: false,
        extraction_state: "not_read",
      }),
      doc({ id: "doc-e", filename: "Late.pdf", page_count: null, parse_status: "pending" }),
      failedDoc({ id: "doc-d" }),
    ];
    expect(fileLines(docs, true)).toEqual([
      { id: "doc-d", name: "Annexure_B_drawings.pdf", status: "Could not be read", tone: "alarm" },
      { id: "doc-a", name: "KMRC_RFP.pdf", status: "Being read now", tone: "ink" },
      { id: "doc-b", name: "Rates.xlsx", status: "For the pricing check", tone: "quiet" },
      { id: "doc-c", name: "Corrigendum.pdf", status: "Not in this run", tone: "quiet" },
      { id: "doc-e", name: "Late.pdf", status: "Being read", tone: "quiet" },
    ]);
  });

  it("says a kind the requirements are never taken from is not read for them", () => {
    const docs = [doc({ doc_type: "resume", extraction_state: null })];
    expect(fileLines(docs, true)[0].status).toBe("Not read for requirements");
  });
});

describe("spendRows: what the run has spent", () => {
  const item = atReview(open("cost_budget", SPEND));

  it("gives the three amounts, then what approving does", () => {
    const spend = spendRows(factsOf(item));
    expect(spend?.rows).toEqual([
      { label: "This run, so far", value: "$25.62" },
      { label: "The cap for one run", value: "$25.00" },
      { label: "Over by", value: "$0.62" },
    ]);
    // How the cap's amount is written inside the note is not held here.
    expect(spend?.note).toMatch(
      /^Approving lets this run carry on\. The cap stays at \$25(\.00)?, so TenderOS asks again before more work: a revision of the proposal, or a review sent back\. A new run starts from zero\.$/,
    );
    expect(SPEND_TITLE).toBe("What it has spent");
  });

  it("reads the amounts as they are now", () => {
    const gates = [
      review("cost_budget", SPEND, {
        live_summary: { accumulated_cost_usd: 26.1, budget_usd: 25, overage_usd: 1.1 },
      }),
    ];
    expect(spendRows(factsOf(item, { gates }))?.rows).toEqual([
      { label: "This run, so far", value: "$26.10" },
      { label: "The cap for one run", value: "$25.00" },
      { label: "Over by", value: "$1.10" },
    ]);
  });

  it("is null away from the spend cap", () => {
    expect(spendRows(factsOf(atReview(open("compliance_review", compliance(4)))))).toBeNull();
    expect(spendRows(factsOf(bid()))).toBeNull();
  });
});

describe("standingRows: one row for each review so far", () => {
  const confirmed = review("requirement_review", REQUIREMENTS, approvedBy(KIRAN, AT_1012));

  it("names who decided a decided review, and counts the open one as it is now", () => {
    const item = atReview(open("compliance_review", compliance(4), { can_decide: false }));
    const gates = [
      confirmed,
      review("compliance_review", compliance(4), {
        requested_at: AT_1012,
        live_summary: live(compliance(3)),
      }),
    ];
    expect(standingRows(factsOf(item, { gates, actions: TALENT }))).toEqual([
      { label: "Requirements", value: "Confirmed by Kiran Rao" },
      { label: "Compliance", value: "34 met, 3 to judge" },
    ]);
  });

  it("leaves a met answer that needs a person out of the met ones", () => {
    const item = atReview(open("compliance_review", compliance(4), { can_decide: false }));
    const compliant = (now: ComplianceReviewSummary) =>
      standingRows(
        factsOf(item, {
          gates: [review("compliance_review", compliance(4), { live_summary: live(now) })],
          actions: TALENT,
        }),
      );
    const again = { ...compliance(5), met_needs_judgement_count: 1 };
    expect(compliant(again)).toEqual([{ label: "Compliance", value: "33 met, 5 to judge" }]);
    // Every met one needs a person: "0 met" would say that none is.
    const all = { ...compliance(38), met_needs_judgement_count: 34 };
    expect(compliant(all)).toEqual([{ label: "Compliance", value: "38 answered" }]);
  });

  it("says Approved by for pricing", () => {
    const item = working("drafting", { phase: RESPONSE });
    const gates = [
      confirmed,
      review("compliance_review", compliance(0), approvedBy(KIRAN, AT_1012)),
      review("resource_selection", TEAM, approvedBy(MEERA, AT_1012)),
      review("commercial_approval", PRICING, approvedBy(VIKRAM, AT_1012)),
    ];
    expect(standingRows(factsOf(item, { gates, actions: TALENT }))).toEqual([
      { label: "Requirements", value: "Confirmed by Kiran Rao" },
      { label: "Compliance", value: "Confirmed by Kiran Rao" },
      { label: "Team", value: "Confirmed by Meera Iyer" },
      { label: "Pricing", value: "Approved by Vikram Menon" },
    ]);
  });

  it("says that a review its run's cancel closed was never decided", () => {
    const gates = [
      confirmed,
      review("compliance_review", compliance(4), {
        status: "rejected",
        requested_at: AT_1012,
        decision_payload: { closed_by: "run_cancelled" },
      }),
    ];
    for (const status of ["withdrawn", "created"] as const) {
      const item = bid({ status, phase: RESPONSE, run: run({ status: "cancelled" }) });
      expect(standingRows(factsOf(item, { gates }))).toEqual([
        { label: "Requirements", value: "Confirmed by Kiran Rao" },
        { label: "Compliance", value: "Never decided" },
      ]);
    }
  });

  it("gives no pricing number to a role that may not see pricing", () => {
    const item = atReview(open("commercial_approval", PRICING, { can_decide: false }));
    const gates = [confirmed, review("commercial_approval", PRICING, { requested_at: AT_1012 })];
    const rows = standingRows(factsOf(item, { gates, actions: TALENT }));
    expect(rows).toEqual([
      { label: "Requirements", value: "Confirmed by Kiran Rao" },
      { label: "Pricing", value: "Private to the people who decide it" },
    ]);
    expect(PRIVATE_PRICING).toBe("Private to the people who decide it");
    expect(rows[1].value).not.toMatch(/\d/);
    // A role that may see pricing has the counts.
    expect(standingRows(factsOf(item, { gates, actions: APPROVER }))[1]).toEqual({
      label: "Pricing",
      value: "2 findings, 1 critical",
    });
  });

  it("counts the team's roles and the final check's findings while each is open", () => {
    const team = atReview(open("resource_selection", TEAM, { can_decide: false }));
    expect(
      standingRows(factsOf(team, { gates: [review("resource_selection", TEAM)], actions: TALENT })),
    ).toEqual([{ label: "Team", value: "9 roles, 2 with nobody" }]);
    const finalCheck = atReview(open("finding_resolution", FINAL_CHECK, { can_decide: false }));
    expect(
      standingRows(
        factsOf(finalCheck, {
          gates: [review("finding_resolution", FINAL_CHECK)],
          actions: TALENT,
        }),
      ),
    ).toEqual([{ label: "Final check", value: "3 open findings" }]);
  });

  it("at the sign-off, adds the sign-off's own counts", () => {
    const item = atReview(open("final_readiness", READY, { can_decide: false }));
    const gates = [
      review(
        "final_readiness",
        signOff([], { requirements_total: 38, requirements_completed: 38, resource_gaps: 0 }),
        { requested_at: AT_1012 },
      ),
    ];
    const rows = standingRows(factsOf(item, { gates, actions: TALENT }));
    expect(rows).toContainEqual({ label: "Answers", value: "38 requirements, 38 answered" });
    expect(rows).toContainEqual({ label: "Blocking the sign-off", value: "Nothing" });
    expect(rows.map((row) => row.label)).toEqual([
      "Answers",
      "Roles with nobody",
      "Blocking the sign-off",
    ]);
  });

  it("says each label once, with every review behind the sign-off", () => {
    // The panel keys its rows by label: the sign-off's count of requirements
    // must not share one with the confirmed requirements review.
    const item = atReview(open("final_readiness", READY, { can_decide: false }));
    const gates = [
      review("requirement_review", REQUIREMENTS, approvedBy(KIRAN, AT_1012)),
      review(
        "final_readiness",
        signOff([], { requirements_total: 38, requirements_completed: 38, resource_gaps: 0 }),
        { requested_at: AT_1012 },
      ),
    ];
    const labels = standingRows(factsOf(item, { gates, actions: TALENT })).map((row) => row.label);
    expect(labels).toEqual([
      "Requirements",
      "Answers",
      "Roles with nobody",
      "Blocking the sign-off",
    ]);
    expect(new Set(labels).size).toBe(labels.length);
  });

  describe("after the sign-off sent the bid back", () => {
    // Every review approved on 14 Dec, and the sign-off sent back on 16 Dec.
    const before = { requested_at: "2026-12-14T04:00:00Z" };
    const once = (who: GateDecider) => ({ ...approvedBy(who, "2026-12-14T06:00:00Z"), ...before });
    const redoTo = (send_back_to: string) => [
      review("requirement_review", REQUIREMENTS, once(KIRAN)),
      review("compliance_review", compliance(0), once(ME)),
      review("resource_selection", TEAM, once(KIRAN)),
      review("commercial_approval", PRICING, once(VIKRAM)),
      review("finding_resolution", FINAL_CHECK, once(MEERA)),
      review("final_readiness", signOff(), {
        status: "changes_requested",
        requested_at: "2026-12-15T05:00:00Z",
        decided_at: "2026-12-16T06:00:00Z",
        decided_by_name: "Meera Iyer",
        decision_payload: { send_back_to },
      }),
    ];
    const rowsAt = (step: RunStep, gates: GateResponse[], number: 1 | 2 | 3 = 2) => {
      const phase = { 1: { number: 1, label: "The tender" }, 2: RESPONSE, 3: SUBMISSION }[number];
      const facts = factsOf(working(step, { phase: phase as typeof RESPONSE }), { gates });
      const steps = trail({ ...facts, sending: null, signers: null }).flatMap((g) => g.steps);
      return { rows: standingRows(facts), steps };
    };

    it("says which review is being done again, and which are open again", () => {
      const { rows } = rowsAt("running_specialists", redoTo("compliance"));
      expect(rows).toEqual([
        { label: "Requirements", value: "Confirmed by Kiran Rao" },
        { label: "Compliance", value: "Being done again" },
        { label: "Team", value: "Confirmed by Kiran Rao" },
        { label: "Pricing", value: "Approved by Vikram Menon" },
        { label: "Final check", value: "Open again" },
      ]);
    });

    it("names who decided it once it is decided again", () => {
      const gates = [
        ...redoTo("compliance"),
        review("compliance_review", compliance(0), {
          ...approvedBy(KIRAN, "2026-12-17T06:00:00Z"),
          gate_id: "gate-again",
          requested_at: "2026-12-17T04:00:00Z",
        }),
      ];
      const { rows } = rowsAt("drafting", gates);
      expect(rows[1]).toEqual({ label: "Compliance", value: "Confirmed by Kiran Rao" });
      expect(rows.at(-1)).toEqual({ label: "Final check", value: "Open again" });
    });

    it.each<[string, RunStep, 1 | 2 | 3]>([
      ["requirements", "extracting_requirements", 1],
      ["compliance", "running_specialists", 2],
      ["team", "running_specialists", 2],
      ["pricing", "running_specialists", 2],
      ["proposal", "drafting", 2],
    ])("agrees with the start-to-finish line, sent back to the %s", (to, step, number) => {
      const { rows, steps } = rowsAt(step, redoTo(to), number);
      expect(rows).toHaveLength(5);
      for (const row of rows) {
        const { state } = steps.find((one) => one.name === row.label)!;
        const expected = { done: /^(Confirmed|Approved|Reviewed) by /, now: /^Being done again$/ };
        expect(row.value).toMatch(state === "later" ? /^Open again$/ : expected[state]);
      }
    });
  });

  it("has no row before any review exists", () => {
    expect(standingRows(factsOf(working("planning"), { gates: [] }))).toEqual([]);
    expect(standingRows(factsOf(working("planning")))).toEqual([]);
  });
});

describe("recordWords: the sign-off's record, or a reviewer's note", () => {
  // 16:20 on 16 Dec, in India.
  const DECIDED = "2026-12-16T10:50:00Z";
  const signed = bid({
    phase: SUBMISSION,
    run: run({ status: "completed" }),
    outcome: outcome("signed_off", {
      gate_type: "final_readiness",
      decided_by_name: "Meera Iyer",
      decided_at: DECIDED,
    }),
  });
  const approved = (notes: string | null, blockers: ReadinessBlocker[] = []) =>
    review("final_readiness", signOff(blockers), {
      ...approvedBy(MEERA, DECIDED),
      decision_payload: notes === null ? {} : { notes },
    });

  it("a sign-off with a note: the note, the name, then role and time", () => {
    const record = recordWords(factsOf(signed, { gates: [approved("Good to go. ")] }));
    expect(record).toMatchObject({
      title: "Approved for submission",
      quote: "Good to go.",
      name: "Meera Iyer",
      more: null,
    });
    // Whether the record's own time ends in "IST" is not held here.
    expect(record?.by).toMatch(/^Approver · 16 Dec 2026, 16:20( IST)?$/);
  });

  it("a sign-off without a note has no quotation", () => {
    expect(recordWords(factsOf(signed, { gates: [approved(null)] }))?.quote).toBeNull();
    expect(recordWords(factsOf(signed, { gates: [approved("   ")] }))?.quote).toBeNull();
  });

  it("says what blocked the sign-off when it was approved over blockers", () => {
    const two = [blocker("One answer has no evidence."), blocker("One role has nobody.")];
    expect(recordWords(factsOf(signed, { gates: [approved(null, two)] }))?.more).toBe(
      "When it opened, two things blocked it.",
    );
    expect(recordWords(factsOf(signed, { gates: [approved(null, [two[0]])] }))?.more).toBe(
      "When it opened, one thing blocked it.",
    );
  });

  it("falls back on the bid's own outcome when the reviews are not to hand", () => {
    const record = recordWords(factsOf(signed));
    expect(record).toMatchObject({
      title: "Approved for submission",
      quote: null,
      name: "Meera Iyer",
      more: null,
    });
    expect(record?.by).toMatch(/^16 Dec 2026, 16:20( IST)?$/);
  });

  it("a stopped bid: the note of the reviewer who stopped it", () => {
    const item = bid({
      run: run({ status: "stopped" }),
      outcome: outcome("stopped", {
        gate_type: "commercial_approval",
        decided_by_name: "Vikram Menon",
        decided_at: DECIDED,
      }),
    });
    const gates = [
      review("commercial_approval", PRICING, {
        status: "rejected",
        decided_by: "u4",
        decided_by_name: "Vikram Menon",
        decided_by_role: "commercial_reviewer",
        decided_at: DECIDED,
        decision_payload: { notes: "The margin is too thin." },
      }),
    ];
    const record = recordWords(factsOf(item, { gates }));
    expect(record).toMatchObject({
      title: "Stopped at the pricing review",
      quote: "The margin is too thin.",
      name: "Vikram Menon",
      more: null,
    });
    expect(record?.by).toMatch(/^Commercial reviewer · 16 Dec 2026, 16:20( IST)?$/);
    expect(record?.withheld).toBeNull();

    // As the api serves it to a role that may not read pricing.
    const forOthers = gates.map(
      (one) =>
        ({
          ...one,
          decision_payload: { notes: null },
          note_restricted_to: "pricing",
        }) as typeof one,
    );
    expect(recordWords(factsOf(item, { gates: forOthers }))).toMatchObject({
      title: "Stopped at the pricing review",
      quote: null,
      withheld: "The reason is private to the people who decide pricing.",
      name: "Vikram Menon",
    });
  });

  it("changes requested on an old run: the note of the reviewer who asked", () => {
    const item = bid({
      run: run({ status: "completed" }),
      outcome: outcome("changes_requested", {
        gate_type: "compliance_review",
        decided_by_name: "Kiran Rao",
        decided_at: DECIDED,
      }),
    });
    const gates = [
      review("compliance_review", compliance(4), {
        status: "changes_requested",
        decided_by: "u5",
        decided_by_name: "Kiran Rao",
        decided_by_role: "bid_manager",
        decided_at: DECIDED,
        decision_payload: { notes: "Answer REQ-014 again." },
      }),
    ];
    expect(recordWords(factsOf(item, { gates }))).toMatchObject({
      title: "Changes asked for at the compliance review",
      quote: "Answer REQ-014 again.",
      name: "Kiran Rao",
      more: null,
    });
    // Without the reviews: the title and the name, and no note.
    expect(recordWords(factsOf(item))).toMatchObject({
      title: "Changes asked for at the compliance review",
      quote: null,
      name: "Kiran Rao",
    });
  });

  it("titles a record with no review named by what happened", () => {
    const stopped = bid({ run: run({ status: "stopped" }), outcome: outcome("stopped") });
    expect(recordWords(factsOf(stopped))?.title).toBe("Stopped by a reviewer");
    const sentBack = bid({
      run: run({ status: "completed" }),
      outcome: outcome("changes_requested"),
    });
    expect(recordWords(factsOf(sentBack))?.title).toBe("Changes asked for");
  });

  it("is null when no person ended the run", () => {
    expect(recordWords(factsOf(bid()))).toBeNull();
    const failed = bid({ run: run({ status: "failed" }), outcome: outcome("failed") });
    expect(recordWords(factsOf(failed))).toBeNull();
    const cancelled = bid({ run: run({ status: "cancelled" }), outcome: outcome("cancelled") });
    expect(recordWords(factsOf(cancelled))).toBeNull();
  });
});

// ------------------------------------------------------------ the page's own lines

describe("whoMay: who holds every one of the actions", () => {
  it("names the roles from the role table, the first with a capital", () => {
    expect(whoMay(ROLES, "create_bid")).toBe("A bid manager or an admin");
    expect(whoMay(ROLES, "build_submission_pack")).toBe("A bid manager or an admin");
    expect(whoMay(ROLES, "cancel_workflow_run")).toBe("A bid manager, an approver or an admin");
    expect(whoMay(ROLES, "cancel_workflow_run", "view_pricing")).toBe(
      "A bid manager, an approver or an admin",
    );
    expect(whoMay(ROLES, "cancel_workflow_run", "create_bid")).toBe("A bid manager or an admin");
  });

  it("names one role alone", () => {
    expect(whoMay([{ role: "approver", actions: ["view_pricing"] }], "view_pricing")).toBe(
      "An approver",
    );
  });

  it("is null when the table is not to hand, and when no role holds the action", () => {
    expect(whoMay(null, "create_bid")).toBeNull();
    expect(whoMay(ROLES, "manage_users_roles")).toBeNull();
    expect(whoMay([], "create_bid")).toBeNull();
  });
});

describe("the uploads panel", () => {
  it("is titled by the files of this run while they go, and by what was added after", () => {
    const going = batchOf(file("KMRC_RFP.pdf", ADDED), file("Rates.xlsx", GOING));
    expect(uploadsTitle(going)).toBe("Adding 2 documents");
    expect(uploadsTitle(batchOf(file("KMRC_RFP.pdf", GOING)))).toBe("Adding 1 document");
    const done = batchOf(file("KMRC_RFP.pdf", ADDED), file("Rates.xlsx", ADDED));
    expect(uploadsTitle(done)).toBe("2 documents added");
  });

  it("is titled as a replacement when that is all that goes", () => {
    const replaces = { documentId: "doc-9", name: "Annexure_B_drawings.pdf" };
    expect(uploadsTitle(batchOf(file("Annexure_B_open.pdf", GOING, { replaces })))).toBe(
      "Replacing a document",
    );
    expect(uploadsTitle(batchOf(file("Annexure_B_open.pdf", ADDED, { replaces })))).toBe(
      "The replacement",
    );
  });

  it("knows whether any file of this tab's is still on its way", () => {
    expect(stillSending(null)).toBe(false);
    expect(stillSending(batchOf(file("KMRC_RFP.pdf", ADDED), file("Rates.xlsx", NOT_ADDED)))).toBe(
      false,
    );
    expect(stillSending(batchOf(file("KMRC_RFP.pdf", ADDED), file("Rates.xlsx", WAITING)))).toBe(
      true,
    );
  });
});

describe("removing a file", () => {
  it("asks first, by the file's name", () => {
    expect(removeQuestion("Annexure_B_drawings.pdf")).toEqual({
      question: "Remove Annexure_B_drawings.pdf?",
      consequence: "It leaves this bid. You can add it again later.",
      confirm: "Remove the file",
      busy: "Removing",
      keep: "Keep it",
    });
  });

  it.each([
    ["DOCUMENT_RESTRICTED", "Your role cannot remove this file."],
    [
      "DOCUMENT_IN_USE",
      "Part of the bid rests on this file, so it cannot be removed. Replace it instead.",
    ],
    [
      "DOCUMENT_SUPERSEDED",
      "This file has changed since the page read it. The page shows it as it is now.",
    ],
    [
      "DOCUMENT_DUPLICATE",
      "This file has changed since the page read it. The page shows it as it is now.",
    ],
    [
      "DOCUMENT_BEING_READ",
      "TenderOS is reading this file for requirements. It can be removed once that ends.",
    ],
    [
      "PRICING_CHECK_RUNNING",
      "TenderOS is checking the pricing. The workbook can be removed once that ends.",
    ],
    [
      "SUBMISSION_PACK_BUILDING",
      "TenderOS is making the submission pack. The file can be removed once that ends.",
    ],
  ])("says why the api refused, by its code: %s", (code, sentence) => {
    expect(notRemovedFor(409, code)).toBe(sentence);
    // The code is read before the status.
    expect(notRemovedFor(403, code)).toBe(sentence);
    expect(notRemovedFor(null, code)).toBe(sentence);
  });

  it("then by its status, for a code it does not know and for none", () => {
    expect(notRemovedFor(403, null)).toBe("Your role cannot remove this file.");
    expect(notRemovedFor(404, null)).toBe("This file is no longer on the bid.");
    expect(notRemovedFor(404, "DOCUMENT_NOT_FOUND")).toBe("This file is no longer on the bid.");
    expect(notRemovedFor(null, null)).toBe(
      "TenderOS could not be reached, so the file was not removed.",
    );
    expect(notRemovedFor(500, null)).toBe("TenderOS could not remove the file (500).");
    expect(notRemovedFor(409, "SOMETHING_NEW")).toBe("TenderOS could not remove the file (409).");
  });
});

describe("the lines that are the same in every state", () => {
  it("says why a cancel was refused", () => {
    expect(cancelRefused(403)).toBe("Your role cannot cancel runs.");
    expect(cancelRefused(409)).toBe("TenderOS could not cancel the run just now. Try again.");
    expect(cancelRefused(null)).toBe("TenderOS could not cancel the run just now. Try again.");
  });

  it("describes the map before and after compliance is checked", () => {
    expect(linksUp(false)).toEqual({
      words: "How it links up",
      more: "A map of each answer and its proof. It fills in once compliance is checked.",
    });
    expect(linksUp(true)).toEqual({
      words: "How it links up",
      more: "Each answer, its proof and the page it rests on, as a map.",
    });
    expect(KNOWLEDGE_LINK).toEqual({
      words: "Knowledge for this bid",
      more: "Your whole library. Leave out anything this bid should not use.",
    });
  });

  it("has the words for loading, failing, not found and a background check", () => {
    expect(LOADING_FAILED).toEqual({
      title: "This bid could not be opened",
      words: "TenderOS could not be reached just now.",
    });
    expect(NOT_HERE).toEqual({
      title: "This bid is not here",
      words: "It may have been removed, or it belongs to an organisation you are not in.",
      link: "See your bids",
    });
    expect(STALE).toBe("This page may be out of date. TenderOS could not be reached just now.");
    expect(PART_FAILED).toBe("This could not be read just now.");
    expect(REVIEWS_FAILED).toBe("The reviews could not be read just now.");
    expect(CHECK_AGAIN).toBe("Check again");
    expect(CHECK_RUNNING).toBe(
      "TenderOS is working out what a change to this bid's knowledge means for its answers.",
    );
    expect(CHECK_FAILED).toBe(
      "A change to this bid's knowledge was not applied. It blocks the sign-off.",
    );
    expect(START_NEEDS_FILES).toBe("Every document has to be read before the run can start.");
    expect(START_BID_CLOSED).toBe("This bid is closed, so a run cannot start.");
    expect(TRAIL_TITLE).toBe("The bid, start to finish");
  });
});
