import type { GateResponse, GateType } from "../api/client";
import { formatDate } from "../format/date";
import { privateNote } from "./privateNote";
import { signOffStepLabel } from "./signOffSteps";

// What a decided review says for itself (components/ui/Outcome.tsx shows it):
// its heading, who decided it when that was somebody else, and the note that
// sent it back. Why a person's own decision did not count is endWords'.

export interface OutcomeWords {
  // One whole sentence. It is drawn in one colour, so it says the result itself.
  title: string;
  by: string | null;
  // No label: what is said in place of a note this person may not read.
  note: { label: string | null; text: string } | null;
}

const FINISHED: Readonly<Record<GateType, string>> = {
  requirement_review: "The requirements are confirmed.",
  // Finishing it confirms no answer: a person can have left some as they are.
  compliance_review: "The compliance review is finished.",
  resource_selection: "The team is confirmed.",
  commercial_approval: "The pricing is approved.",
  cost_budget: "The cost is approved and the run carries on.",
  finding_resolution: "The bid has gone to sign-off.",
  final_readiness: "The bid is signed off.",
};

const DID: Readonly<Record<string, string>> = {
  approved: "finished this review",
  rejected: "stopped the bid",
  changes_requested: "sent this review back",
};

function titleOf(gate: GateResponse): string {
  if (gate.status === "approved") return FINISHED[gate.gate_type];
  if (gate.status === "rejected") return "This bid is stopped.";
  const step = signOffStepLabel(gate.decision_payload?.send_back_to);
  return `This review was sent back to ${step ?? "TenderOS"}.`;
}

// Null while the review is open.
export function outcomeWords(gate: GateResponse, myId: string | null): OutcomeWords | null {
  if (gate.status === "pending") return null;
  const at = gate.decided_at === null ? "" : `, ${formatDate(gate.decided_at)}`;

  // Nobody stopped the bid: its run was cancelled, and that closes the review.
  if (gate.decision_payload?.closed_by === "run_cancelled") {
    return {
      title: "This review is closed.",
      by: `Its run was cancelled${at}.`,
      note: null,
    };
  }

  const mine = myId !== null && gate.decided_by === myId;
  const name = gate.decided_by_name ?? null;
  const written = gate.decision_payload?.notes;
  const withheld = privateNote(gate);
  const noteOf = (): OutcomeWords["note"] => {
    if (gate.status !== "changes_requested") return null;
    if (withheld !== null) return { label: null, text: withheld };
    if (typeof written !== "string" || written.trim() === "") return null;
    return {
      label: mine ? "Your note:" : name === null ? "The note:" : `${name}'s note:`,
      text: written,
    };
  };
  return {
    title: titleOf(gate),
    by: mine
      ? null
      : `${name ?? "Somebody else"} ${DID[gate.status] ?? "decided this review"}${at}.`,
    note: noteOf(),
  };
}
