import type { GateResponse, GateType } from "../api/client";
import { formatDate } from "../format/date";
import { signOffStepLabel } from "./signOffSteps";

// What a decided review says for itself (components/ui/Outcome.tsx shows it):
// its heading, who decided it when that was somebody else, and the note that
// sent it back. Why a person's own decision did not count is endWords'.

// The heading, with the words that are set in italic, or null for none.
export interface OutcomeTitle {
  plain: string;
  italic: string | null;
}

export interface OutcomeWords {
  title: OutcomeTitle;
  by: string | null;
  note: { label: string; text: string } | null;
}

const FINISHED: Readonly<Record<GateType, OutcomeTitle>> = {
  requirement_review: { plain: "Requirements", italic: "confirmed." },
  compliance_review: { plain: "Compliance", italic: "confirmed." },
  resource_selection: { plain: "Team", italic: "confirmed." },
  commercial_approval: { plain: "Pricing", italic: "approved." },
  cost_budget: { plain: "Approved.", italic: "Carrying on." },
  finding_resolution: { plain: "Sent to", italic: "sign-off." },
  final_readiness: { plain: "Signed", italic: "off." },
};

const DID: Readonly<Record<string, string>> = {
  approved: "finished this review",
  rejected: "stopped the bid",
  changes_requested: "sent this review back",
};

function titleOf(gate: GateResponse): OutcomeTitle {
  if (gate.status === "approved") return FINISHED[gate.gate_type];
  if (gate.status === "rejected") return { plain: "This bid is stopped.", italic: null };
  const step = signOffStepLabel(gate.decision_payload?.send_back_to);
  return { plain: "Sent back to", italic: `${step ?? "TenderOS"}.` };
}

// Null while the review is open.
export function outcomeWords(gate: GateResponse, myId: string | null): OutcomeWords | null {
  if (gate.status === "pending") return null;
  const at = gate.decided_at === null ? "" : `, ${formatDate(gate.decided_at)}`;

  // Nobody stopped the bid: its run was cancelled, and that closes the review.
  if (gate.decision_payload?.closed_by === "run_cancelled") {
    return {
      title: { plain: "This review is closed.", italic: null },
      by: `Its run was cancelled${at}.`,
      note: null,
    };
  }

  const mine = myId !== null && gate.decided_by === myId;
  const name = gate.decided_by_name ?? null;
  const written = gate.decision_payload?.notes;
  return {
    title: titleOf(gate),
    by: mine
      ? null
      : `${name ?? "Somebody else"} ${DID[gate.status] ?? "decided this review"}${at}.`,
    note:
      gate.status === "changes_requested" && typeof written === "string" && written.trim() !== ""
        ? {
            label: mine ? "Your note:" : name === null ? "The note:" : `${name}'s note:`,
            text: written,
          }
        : null,
  };
}
