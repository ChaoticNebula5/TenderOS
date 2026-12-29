import type { BidListItemResponse, GateResponse, RequirementResponse } from "../api/client";
import { isClosed, isSignedOff, runIsGoing } from "../documents/page/titleWords";
import { latestGate } from "../gates/latestGate";
import type { RowMode } from "./rowWords";

// Which moment the Requirements page is in. The first of these that is true is
// the one: titleWords.ts says it, and the list and the bar follow it, so the
// three can never tell a person different things.
//
// A run keeps its last step when it ends (domain/bid_progress.py), so a step is
// asked about only while the run is going.

export type RequirementGate = Extract<GateResponse, { gate_type: "requirement_review" }>;

export type PageMoment =
  // Submitted, won, lost or withdrawn.
  | { is: "closed" }
  // A run is reading the tender. `again`: the review that sent it back, this
  // one or the sign-off.
  | { is: "reading"; again: GateResponse | null }
  // Nothing was ever listed.
  | { is: "nothing"; run: "never" | "ended" }
  | { is: "signed_off" }
  // The run is over, and this review never opened on it.
  | { is: "not_opened" }
  // The run ended with the review still open.
  | { is: "lapsed" }
  // The review waits for somebody.
  | { is: "open"; gate: RequirementGate }
  | { is: "decided"; gate: RequirementGate; runIsGoing: boolean }
  // The run is going, and none of the above. Not known to happen.
  | { is: "between" };

export interface MomentFacts {
  bid: BidListItemResponse;
  // Every requirement, those set aside too.
  all: readonly RequirementResponse[];
  // The latest run's reviews. Empty with no run.
  gates: readonly GateResponse[];
}

const at = (gate: GateResponse) => Date.parse(gate.decided_at ?? gate.requested_at);

// The review that sent the run back to read again: the later of the two, for a
// bid that came back from the sign-off can be sent back here once more.
function sentBackBy(gates: readonly GateResponse[]): GateResponse | null {
  const own = latestGate(gates, "requirement_review");
  const signOff = latestGate(gates, "final_readiness");
  const both: (GateResponse | null)[] = [
    own?.status === "changes_requested" ? own : null,
    signOff?.status === "changes_requested" &&
    signOff.decision_payload?.send_back_to === "requirements" &&
    // The review it opened again has not been decided since.
    (own === null || at(own) <= at(signOff))
      ? signOff
      : null,
  ];
  return both.reduce(
    (last, gate) => (gate !== null && (last === null || at(gate) > at(last)) ? gate : last),
    null,
  );
}

// The step after the reading is this review's, and the review itself opens a
// moment later: until it has, the list is not ready.
function isReading(bid: BidListItemResponse, own: RequirementGate | null): boolean {
  if (!runIsGoing(bid)) return false;
  switch (bid.run!.step) {
    case null:
    case "planning":
    case "extracting_requirements":
      return true;
    case "awaiting_requirement_review":
      return own === null || own.status === "changes_requested";
    default:
      return false;
  }
}

export function pageMoment({ bid, all, gates }: MomentFacts): PageMoment {
  if (isClosed(bid)) return { is: "closed" };
  const own = latestGate(gates, "requirement_review");
  if (isReading(bid, own)) return { is: "reading", again: sentBackBy(gates) };
  // With a review there is something to say of it, though the list is empty.
  if (all.length === 0 && own === null && !runIsGoing(bid)) {
    return { is: "nothing", run: bid.run === null ? "never" : "ended" };
  }
  if (isSignedOff(bid)) return { is: "signed_off" };
  if (!runIsGoing(bid)) {
    if (own === null) return { is: "not_opened" };
    if (own.status === "pending") return { is: "lapsed" };
    return { is: "decided", gate: own, runIsGoing: false };
  }
  if (own === null) return { is: "between" };
  if (own.status === "pending") return { is: "open", gate: own };
  return { is: "decided", gate: own, runIsGoing: true };
}

// The run has checked compliance, and will not check it again by itself. Only
// then has a requirement with no answer been left out, and only then may a
// person ask for its check. While this review is open again, or sent back, the
// compliance review of before is still on the run, but the run checks compliance
// again as soon as this one is finished.
export function complianceIsChecked({ bid, gates }: Pick<MomentFacts, "bid" | "gates">): boolean {
  const compliance = latestGate(gates, "compliance_review");
  if (compliance === null) return false;
  if (!runIsGoing(bid)) return true;
  if (bid.run!.step === "running_specialists") return false;
  const own = latestGate(gates, "requirement_review");
  return (
    own === null || (own.status === "approved" && Date.parse(compliance.requested_at) >= at(own))
  );
}

// What the rows are to this person then (rowWords.ts).
export function rowMode(moment: PageMoment, mayChange: boolean): RowMode {
  switch (moment.is) {
    case "reading":
      return "reading";
    case "closed":
    case "signed_off":
      return "kept";
    default:
      return mayChange ? "change" : "look";
  }
}
