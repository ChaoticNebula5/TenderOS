import { ApiError } from "../api/client";
import type { ComplianceReviewGateResponse, GateDecider, GateResponse } from "../api/client";

// Tests only: a compliance review, open or decided, and the API's refusals.
// Every value is made up.

export const GATE_ID = "g-1";
export const ME = "u-pat";
export const DECIDED_AT = "2026-12-16T02:55:00Z";

export function decider(user_id: string, display_name: string): GateDecider {
  return { user_id, display_name, role: "bid_manager" };
}

export function openGate(more: Partial<ComplianceReviewGateResponse> = {}): GateResponse {
  return {
    gate_id: GATE_ID,
    workflow_run_id: "run-1",
    gate_type: "compliance_review",
    status: "pending",
    targets: [],
    allowed_decisions: ["approve", "reject", "request_changes"],
    decision_payload: null,
    decided_by: null,
    requested_at: "2026-12-16T02:00:00Z",
    decided_at: null,
    summary: { compliance_entry_count: 8, pending_count: 3, high_risk_count: 1 },
    ...more,
  };
}

const STATUS: Record<string, string> = {
  approve: "approved",
  reject: "rejected",
  request_changes: "changes_requested",
};

export function decidedGate(
  by: GateDecider,
  decision: "approve" | "reject" | "request_changes" = "approve",
  notes: string | null = null,
  payload: Record<string, unknown> = {},
): GateResponse {
  return openGate({
    status: STATUS[decision],
    decision_payload: { decision, notes, waived: false, ...payload },
    decided_by: by.user_id,
    decided_by_name: by.display_name,
    decided_at: DECIDED_AT,
  });
}

export const closedGate = (): GateResponse =>
  openGate({
    status: "rejected",
    decision_payload: { decision: null, closed_by: "run_cancelled" },
    decided_at: DECIDED_AT,
  });

export function refusal(
  status: number,
  code: string,
  message = "The server's own sentence.",
  details: Record<string, string | null> = {},
  retryAfter: number | null = null,
): ApiError {
  return new ApiError(status, { error: { code, message, details } }, retryAfter);
}

// What fetch throws when nothing answers.
export const noConnection = () => new TypeError("Failed to fetch");
