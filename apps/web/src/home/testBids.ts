import type {
  BidListItemResponse,
  BidOpenGate,
  BidOutcome,
  BidRunSummary,
  GateDecider,
  PermissionAction,
} from "../api/client";
import type { Actions } from "./bidState";

// Tests only: bids as the list serves them, built from a few fields. Every
// value is made up. A bid is open, has no documents and no run unless a test
// says otherwise.

let next = 0;

export function bid(overrides: Partial<BidListItemResponse> = {}): BidListItemResponse {
  next += 1;
  return {
    id: `bid-${next}`,
    organization_id: "org-1",
    name: `Bid ${next}`,
    client_name: null,
    tender_number: null,
    estimated_value: null,
    submission_due_at: null,
    submission_due_date: null,
    due_time_set: false,
    status: "created",
    state_version: 1,
    created_by: "u1",
    created_by_name: "Pat Person",
    created_at: "2026-12-01T04:30:00Z",
    updated_at: "2026-12-01T04:30:00Z",
    phase: { number: 1, label: "The tender" },
    documents: { total: 0, parsed: 0, failed: 0 },
    run: null,
    open_gate: null,
    outcome: null,
    ...overrides,
  };
}

export function run(overrides: Partial<BidRunSummary> = {}): BidRunSummary {
  return {
    id: "run-1",
    status: "running",
    step: "extracting_requirements",
    revision_count: 0,
    max_revisions: 2,
    send_back_count: 0,
    max_send_backs: 3,
    started_at: "2026-12-10T04:30:00Z",
    completed_at: null,
    extraction: null,
    ...overrides,
  };
}

export const DECIDER: GateDecider = { user_id: "u2", display_name: "Meera Iyer", role: "approver" };

type GateOf<T extends BidOpenGate["gate_type"]> = Extract<BidOpenGate, { gate_type: T }>;

const BASE = {
  gate_id: "gate-1",
  requested_at: "2026-12-12T05:00:00Z",
  deciders: [DECIDER],
  can_decide: true,
};

export function complianceGate(
  status_counts: Record<string, number> | null = { fully_compliant: 30, partially_compliant: 4 },
  overrides: Partial<GateOf<"compliance_review">> = {},
): GateOf<"compliance_review"> {
  const all = status_counts === null ? 34 : Object.values(status_counts).reduce((a, b) => a + b, 0);
  return {
    ...BASE,
    gate_type: "compliance_review",
    summary: { compliance_entry_count: all, pending_count: 0, high_risk_count: 0, status_counts },
    closed_needs_judgement_count: 0,
    ...overrides,
  };
}

export function requirementGate(
  overrides: Partial<GateOf<"requirement_review">> = {},
): GateOf<"requirement_review"> {
  return {
    ...BASE,
    gate_type: "requirement_review",
    summary: {
      requirement_count: 42,
      mandatory_count: 18,
      unverified_mandatory_count: 0,
      submission_item_count: 6,
      clarification_count: 0,
    },
    ...overrides,
  };
}

export function outcome(kind: BidOutcome["kind"], overrides: Partial<BidOutcome> = {}): BidOutcome {
  return {
    kind,
    gate_type: null,
    decided_by: null,
    decided_by_name: null,
    decided_at: null,
    reason: null,
    ...overrides,
  };
}

// What each role may do on Home and Bids, from the api's role table
// (domain/policies/rbac.py): only the five actions these screens read.
const ROLE_ACTIONS: Readonly<Record<string, readonly PermissionAction[]>> = {
  admin: [
    "create_bid",
    "manage_company_papers",
    "manage_people_records",
    "manage_users_roles",
    "upload_client_docs",
  ],
  bid_manager: [
    "create_bid",
    "manage_company_papers",
    "manage_people_records",
    "upload_client_docs",
  ],
  solution_architect: ["manage_company_papers", "manage_people_records", "upload_client_docs"],
  talent_reviewer: ["manage_people_records"],
  commercial_reviewer: ["upload_client_docs"],
  proposal_writer: ["upload_client_docs"],
  approver: [],
};

export function actionsOf(role: keyof typeof ROLE_ACTIONS): PermissionAction[] {
  return [...ROLE_ACTIONS[role]];
}

export function can(role: keyof typeof ROLE_ACTIONS): Actions {
  return new Set(ROLE_ACTIONS[role]);
}
