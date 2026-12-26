import type {
  BidListItemResponse,
  GateResponse,
  ReadinessBlocker,
  ReadinessCounts,
  ReadinessReportResponse,
} from "../api/client";
import { signOffNow } from "./signOffNow";
import type { SignOffNow } from "./signOffNow";

// Tests only: the report of what blocks a sign-off, as the api serves it. Every
// value is made up.

export const NO_COUNTS: ReadinessCounts = {
  requirements_total: 0,
  requirements_completed: 0,
  mandatory_requirements_unresolved: 0,
  compliance_decisions_awaiting_approval: 0,
  requirements_lacking_valid_evidence: 0,
  critical_major_redteam_findings: 0,
  missing_submission_artefacts: 0,
  commercial_findings_open: 0,
  resource_gaps: 0,
  proposal_claims_needing_review: 0,
  open_clarifications: 0,
};

// "REQ-001 has no answer yet.", and so on.
export const blockers = (count: number): ReadinessBlocker[] =>
  Array.from({ length: count }, (_, i) => ({
    category: "unresolved_mandatory_requirement",
    target_type: "requirement",
    target_id: `req-${i + 1}`,
    message: `REQ-${String(i + 1).padStart(3, "0")} has no answer yet.`,
  }));

// About version 1 of the bid, which testBids.ts's bids are at.
export function report(
  blocked = 0,
  overrides: Partial<ReadinessReportResponse> = {},
): ReadinessReportResponse {
  return {
    id: "report-1",
    tender_id: "b1",
    tender_state_version: 1,
    counts: NO_COUNTS,
    blockers: blockers(blocked),
    ready: blocked === 0,
    generated_at: "2026-12-18T04:42:00Z",
    final_check_current: true,
    ...overrides,
  };
}

// A bid nobody has changed since its sign-off opened: the report says what the
// review itself says. Null when no sign-off is open.
export function unchanged(
  bid: BidListItemResponse,
  gates: readonly GateResponse[] | null = null,
): SignOffNow | null {
  const gate = bid.open_gate;
  if (gate?.gate_type !== "final_readiness") return null;
  const open = gates?.find(
    (one) => one.gate_type === "final_readiness" && one.status === "pending",
  );
  const own = open?.gate_type === "final_readiness" ? open.summary.counts : null;
  const about = report(gate.summary.ready ? 0 : gate.summary.blocker_count, {
    tender_state_version: bid.state_version,
    counts: { ...NO_COUNTS, ...own },
  });
  return signOffNow(bid, { report: about, failed: false, endedFor: null });
}
