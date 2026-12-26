import type { BidListItemResponse } from "../api/client";
import type { FormRead } from "../bidform/bidForm";

// The bid as Home's list would serve it the moment it is created, which New
// bid's preview draws with Home's own row: open, no run, and as many documents
// as are held to be sent, none of them read yet. Made from the same reading of
// the fields as the body sent to the api (bidform/bidForm.ts), so the preview
// cannot show a date or a value the body does not carry. A date or a value
// that does not stand is left out, as it would not be sent.
export function draftBid(
  read: FormRead,
  documents: number,
  organizationId: string,
  now: Date = new Date(),
): BidListItemResponse {
  const at = now.toISOString();
  return {
    id: "",
    organization_id: organizationId,
    name: read.name,
    client_name: read.client,
    tender_number: read.tenderNumber,
    estimated_value: read.value.kind === "read" ? read.value.sent : null,
    submission_due_at: read.due.kind === "read" ? read.due.at : null,
    submission_due_date: read.due.kind === "read" ? read.due.at.slice(0, 10) : null,
    due_time_set: read.due.kind === "read" && read.due.timeSet,
    status: "created",
    state_version: 1,
    created_by: null,
    created_at: at,
    updated_at: at,
    phase: { number: 1, label: "The tender" },
    documents: { total: documents, parsed: 0, failed: 0 },
    run: null,
    open_gate: null,
    outcome: null,
  };
}
