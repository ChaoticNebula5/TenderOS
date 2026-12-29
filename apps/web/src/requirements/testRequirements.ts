import type {
  GateResponse,
  OperationResponse,
  PermissionAction,
  RequirementDetailResponse,
  RequirementLastReview,
  RequirementNeedsLook,
  RolePermissionsResponse,
  SourceCitation,
} from "../api/client";
import type { Actions } from "../home/bidState";
import type { RequirementGate } from "./pageMoment";

// Tests only: a tender's requirements and their reviews, built from a few
// fields. Every value is made up. A requirement is mandatory, was found on its
// page and has not been looked at by anybody, unless a test says otherwise.

// 12:00 IST on Monday 21 December 2026.
export const NOW = "2026-12-21T06:30:00Z";
export const VIEW = { now: new Date(NOW), viewerZone: "Asia/Kolkata" };

export const ASHA = { id: "u-asha", name: "Asha Rao" };
export const VIKRAM = { id: "u-vikram", name: "Vikram Menon" };

const CATEGORY: Readonly<Record<string, string>> = {
  ELIG: "eligibility",
  EXP: "experience",
  TECH: "technical",
  STAFF: "staffing",
  COM: "commercial",
  LEGAL: "legal",
  SEC: "security",
  SUB: "submission",
};

export const place = (overrides: Partial<SourceCitation> = {}): SourceCitation => ({
  chunk_id: "chunk-1",
  document_id: "id-tender.pdf",
  document_filename: "tender.pdf",
  document_kind: "rfp",
  page_num: 17,
  page_count: 212,
  sheet_name: null,
  heading_path: [],
  text_withheld: false,
  text_restricted_to: null,
  no_longer_in_file: false,
  document_superseded: false,
  contact_details_masked: false,
  text: "The bidder shall have completed two similar works in the last seven years.",
  ...overrides,
});

export function requirement(
  code: string,
  overrides: Partial<RequirementDetailResponse> = {},
): RequirementDetailResponse {
  const mandatory = overrides.mandatory ?? true;
  return {
    id: `r-${code}`,
    tender_id: "b1",
    display_code: code,
    requirement_text: `What ${code} asks for.`,
    category: CATEGORY[code.split("-")[0]] ?? "other",
    mandatory,
    source_chunk_id: "chunk-1",
    citations: [place()],
    confidence: null,
    // Only a mandatory one is checked against its page.
    verified: mandatory,
    verification_checked_at: mandatory ? "2026-12-19T04:30:00Z" : null,
    supported_by_source: mandatory ? true : null,
    mandatory_language_supported: mandatory ? true : null,
    needs_look: null,
    last_review: null,
    human_reviewed: false,
    rejected_at: null,
    compliance_checked: false,
    source_marked_at: null,
    source_mark_reason: null,
    created_at: "2026-12-19T04:00:00Z",
    updated_at: "2026-12-19T04:30:00Z",
    check_reasoning: null,
    ...overrides,
  };
}

const LOOKS: Readonly<
  Record<Exclude<RequirementNeedsLook, "source_changed">, Partial<RequirementDetailResponse>>
> = {
  not_on_page: {
    verified: false,
    supported_by_source: false,
    mandatory_language_supported: true,
    check_reasoning: "It asks for two similar works, not three.",
  },
  not_mandatory_on_page: {
    verified: false,
    supported_by_source: true,
    mandatory_language_supported: false,
    check_reasoning: "The page says it is preferred.",
  },
  did_not_match: {
    verified: false,
    supported_by_source: null,
    mandatory_language_supported: null,
  },
  not_checked: {
    verified: false,
    verification_checked_at: null,
    supported_by_source: null,
    mandatory_language_supported: null,
  },
};

export const needing = (
  code: string,
  why: Exclude<RequirementNeedsLook, "source_changed"> = "not_on_page",
  overrides: Partial<RequirementDetailResponse> = {},
) => requirement(code, { ...LOOKS[why], needs_look: why, ...overrides });

// Its file was replaced after the run had read it, unless `reason` says so.
export const marked = (code: string, overrides: Partial<RequirementDetailResponse> = {}) =>
  requirement(code, {
    needs_look: "source_changed",
    source_mark_reason: "replaced",
    source_marked_at: "2026-12-21T05:00:00Z",
    citations: [
      place({
        document_id: "id-annexure.pdf",
        document_filename: "Annexure_A_technical.pdf",
        document_kind: "other",
        page_num: 4,
        document_superseded: true,
      }),
    ],
    ...overrides,
  });

export const review = (
  what: RequirementLastReview["what"],
  by: { id: string; name: string | null } = ASHA,
  at = "2026-12-20T06:00:00Z",
): RequirementLastReview => ({ what, user_id: by.id, display_name: by.name, at });

export const looked = (
  code: string,
  what: RequirementLastReview["what"] = "confirmed",
  by: { id: string; name: string | null } = ASHA,
  overrides: Partial<RequirementDetailResponse> = {},
) => requirement(code, { human_reviewed: true, last_review: review(what, by), ...overrides });

export const setAside = (code: string, overrides: Partial<RequirementDetailResponse> = {}) =>
  requirement(code, {
    rejected_at: "2026-12-20T06:00:00Z",
    last_review: review("set_aside"),
    ...overrides,
  });

export const some = (count: number, prefix = "TECH") =>
  Array.from({ length: count }, (_, at) =>
    requirement(`${prefix}-${String(at + 1).padStart(3, "0")}`),
  );

// ------------------------------------------------------------ the review

export function openReview(overrides: Partial<RequirementGate> = {}): RequirementGate {
  return {
    gate_id: "g-1",
    workflow_run_id: "run-1",
    gate_type: "requirement_review",
    status: "pending",
    targets: [],
    allowed_decisions: ["approve", "reject", "request_changes"],
    can_decide: true,
    deciders: [
      { user_id: ASHA.id, display_name: ASHA.name, role: "bid_manager" },
      { user_id: VIKRAM.id, display_name: VIKRAM.name, role: "solution_architect" },
    ],
    decision_payload: null,
    decided_by: null,
    decided_by_name: null,
    requested_at: "2026-12-19T05:00:00Z",
    decided_at: null,
    summary: {
      requirement_count: 0,
      mandatory_count: 0,
      unverified_mandatory_count: 0,
      submission_item_count: 0,
      clarification_count: 0,
    },
    ...overrides,
  } as RequirementGate;
}

const STATUS = {
  approve: "approved",
  reject: "rejected",
  request_changes: "changes_requested",
} as const;

export function decidedReview(
  decision: keyof typeof STATUS = "approve",
  {
    by = ASHA,
    notes = null,
    at = "2026-12-21T06:00:00Z",
    ...overrides
  }: { by?: typeof ASHA; notes?: string | null; at?: string } & Partial<RequirementGate> = {},
): RequirementGate {
  return openReview({
    status: STATUS[decision],
    can_decide: false,
    decision_payload: { decision, notes, waived: false },
    decided_by: by.id,
    decided_by_name: by.name,
    decided_at: at,
    ...overrides,
  });
}

// Another review of the same run, open unless `overrides` says so.
export const otherReview = (
  gate_type: GateResponse["gate_type"],
  overrides: Partial<GateResponse> = {},
): GateResponse =>
  ({
    ...openReview(),
    gate_id: `g-${gate_type}`,
    gate_type,
    requested_at: "2026-12-21T06:10:00Z",
    ...overrides,
  }) as GateResponse;

// The sign-off, sent back to the requirements.
export const signOffSentBack = (
  notes = "Clause 4.2 is missing.",
  overrides: Partial<GateResponse> = {},
): GateResponse =>
  otherReview("final_readiness", {
    status: "changes_requested",
    can_decide: false,
    decision_payload: { decision: "request_changes", notes, send_back_to: "requirements" },
    decided_by: VIKRAM.id,
    decided_by_name: VIKRAM.name,
    decided_at: "2026-12-21T06:05:00Z",
    ...overrides,
  } as Partial<GateResponse>);

export const operation = (
  requirementId: string,
  overrides: Partial<OperationResponse> = {},
): OperationResponse => ({
  operation_id: `op-${requirementId}`,
  tender_id: "b1",
  kind: "requirement_check",
  target_id: requirementId,
  status: "queued",
  error_code: null,
  error_message: null,
  created_at: NOW,
  started_at: null,
  finished_at: null,
  ...overrides,
});

// ------------------------------------------------------------ people

// The api's role table, as far as this page reads it (domain/policies/rbac.py).
export const ROLES: RolePermissionsResponse[] = [
  { role: "bid_manager", actions: ["create_bid", "review_requirements", "approve_compliance"] },
  { role: "solution_architect", actions: ["review_requirements", "approve_compliance"] },
  { role: "talent_reviewer", actions: [] },
  { role: "commercial_reviewer", actions: [] },
  { role: "proposal_writer", actions: ["review_requirements"] },
  { role: "approver", actions: ["approve_compliance"] },
  { role: "admin", actions: ["create_bid", "review_requirements", "approve_compliance"] },
];

export const actionsOf = (role: string): PermissionAction[] =>
  ROLES.find((one) => one.role === role)!.actions;
export const can = (role: string): Actions => new Set(actionsOf(role));
