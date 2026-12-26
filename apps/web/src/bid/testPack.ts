import type { GateResponse, SubmissionPackResponse } from "../api/client";

// Tests only: a submission pack and the sign-off it is compared with, as the
// api serves them. Every value is made up. The bid was signed off on 16 Dec
// 2026 at 16:20 in India, and the pack was made on 18 Dec at 11:42.

export const SIGN_OFF_ID = "gate-final_readiness";
export const SIGNED_AT = "2026-12-16T10:50:00Z";
export const MADE_AT = "2026-12-18T06:12:00Z";

const file = (path: string) => ({ path, bytes: 1024, sha256: "made-up" });

export const PRICED = [file("proposal.docx"), file("pricing/RateSchedule_2026.xlsx")];
export const UNPRICED = [file("proposal.docx")];

export function pack(overrides: Partial<SubmissionPackResponse> = {}): SubmissionPackResponse {
  return {
    built_at: MADE_AT,
    built_by_name: "Asha Rao",
    file_size_bytes: 4096,
    sha256: "made-up",
    state: "signed_off",
    changed_files: [],
    sign_off: {
      gate_id: SIGN_OFF_ID,
      decided_by_name: "Meera Iyer",
      decided_at: SIGNED_AT,
      waived: false,
    },
    entries: PRICED,
    up_to_date: true,
    ...overrides,
  };
}

export function approvedSignOff(overrides: Partial<GateResponse> = {}): GateResponse {
  return {
    gate_id: SIGN_OFF_ID,
    gate_type: "final_readiness",
    workflow_run_id: "run-1",
    status: "approved",
    targets: [],
    summary: { ready: true, blockers: [], counts: null, degraded_stages: [] },
    allowed_decisions: [],
    decision_payload: null,
    decided_by: "u2",
    decided_by_name: "Meera Iyer",
    decided_by_role: "approver",
    requested_at: "2026-12-16T09:00:00Z",
    decided_at: SIGNED_AT,
    ...overrides,
  } as GateResponse;
}
