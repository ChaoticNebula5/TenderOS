import type { GateResponse, GateType } from "../api/client";
import { formatDate } from "../format/date";
import { GATE_SCREENS } from "./gateScreens";
import { nameDeciders } from "./people";
import type { Decision, DecisionEnd } from "./settleDecision";

// How a decision ended, in words: for the review's own panel, and for the line
// under the header that a person gets who has left it. Both say the same.

// "Asha Rao had already ...", by the decision the server recorded.
const DID: Readonly<Record<string, string>> = {
  approve: "approved this review",
  reject: "rejected this review",
  request_changes: "sent this review back",
};
const did = (decision: string | null) => DID[decision ?? ""] ?? "decided this review";
const on = (at: string | null) => (at === null ? "" : `, ${formatDate(at)}`);

// Null when there is nothing to add: the review shows what was decided.
export function endWords(end: DecisionEnd): string | null {
  switch (end.kind) {
    case "saved":
      return end.noteLeftOut ? "Your decision was already saved, with its first note." : null;
    case "mine":
      return `You had already ${did(end.decision)}${on(end.at)}. This decision was not saved.`;
    case "theirs":
      return `${end.name ?? "Somebody else"} had already ${did(end.decision)}${on(end.at)}. Your decision was not saved.`;
    case "closed":
      return `This review was already closed${on(end.at)}. Your decision was not saved.`;
    case "not-allowed": {
      // Not which role: it may have changed since this tab last read it, which
      // is one way to get here.
      const who = nameDeciders(end.deciders, null);
      return `Your role cannot decide this review.${who && ` ${who} can.`}`;
    }
    case "refused":
      return end.message;
    case "not-saved":
      return "Your decision has not been saved. Try again.";
    case "unknown":
      return end.reached
        ? "It is not known yet whether your decision was saved."
        : "Could not reach the server, so it is not known whether your decision was saved.";
  }
}

// A review that closed while a person was still writing a note for it.
export function closedWhileWriting(gate: GateResponse, myId: string | null): string {
  const at = on(gate.decided_at);
  if (gate.decision_payload?.closed_by === "run_cancelled") {
    return `This review was closed while you were writing${at}.`;
  }
  const decision = gate.decision_payload?.decision;
  const done = did(typeof decision === "string" ? decision : null);
  if (myId !== null && gate.decided_by === myId) {
    return `You ${done} in another tab while you were writing${at}.`;
  }
  return `${gate.decided_by_name ?? "Somebody else"} ${done} while you were writing${at}.`;
}

const ENDED: Readonly<Record<Decision, string>> = {
  approve: "approved",
  reject: "rejected",
  request_changes: "sent back",
};

export interface LineWords {
  tone: "done" | "failed";
  text: string;
}

// bid: its name, or null when it could not be read.
export function lineWords(
  type: GateType,
  decision: Decision,
  end: DecisionEnd,
  bid: string | null,
): LineWords {
  const { label } = GATE_SCREENS[type];
  const where = bid === null ? "" : ` on ${bid}`;
  const more = endWords(end);
  if (end.kind === "saved") {
    const text = `${label} ${ENDED[decision]}${where}.${more === null ? "" : ` ${more}`}`;
    return { tone: "done", text };
  }
  return { tone: "failed", text: `${label}${where}: ${more}` };
}
