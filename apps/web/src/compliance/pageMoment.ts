import type { BidListItemResponse, GateResponse } from "../api/client";
import { isClosed, isSignedOff, runIsGoing } from "../documents/page/titleWords";
import { latestGate } from "../gates/latestGate";
import { sentBackBy } from "../gates/sentBack";
import type { AnswerMode } from "./answers";

// Which moment the Compliance page is in. The first of these that is true is
// the one: titleWords.ts says it, and the list, the sheets and who can finish
// follow it, so they can never tell a person different things.
//
// A run keeps its last step when it ends (domain/bid_progress.py), so a step is
// asked about only while the run is going. And one step covers compliance, the
// team and the pricing: while TenderOS does the team once more the answers here
// stand. So the reviews are asked as well (`due`).

export type ComplianceGate = Extract<GateResponse, { gate_type: "compliance_review" }>;

export type PageMoment =
  // Submitted, won, lost or withdrawn.
  | { is: "closed" }
  // The run waits at its spend cap, before it checks.
  | { is: "held" }
  // TenderOS checks every requirement. `again`: the review that sent it back,
  // this one or the sign-off.
  | { is: "checking"; again: GateResponse | null }
  | { is: "signed_off" }
  // The run has not come to compliance, and nothing is answered.
  | { is: "before" }
  // The same, with the answers of an earlier check: each is about to be asked
  // again.
  | { is: "before_again" }
  // The run is over, and this review never opened on it.
  | { is: "not_opened" }
  // The run ended with the review still open.
  | { is: "lapsed" }
  // The review waits for somebody.
  | { is: "open"; gate: ComplianceGate }
  | { is: "decided"; gate: ComplianceGate; runIsGoing: boolean }
  // The run is going, and none of the above.
  | { is: "between" };

export interface MomentFacts {
  bid: BidListItemResponse;
  // The latest run's reviews. Empty with no run.
  gates: readonly GateResponse[];
  hasAnswers: boolean;
}

export function pageMoment({ bid, gates, hasAnswers }: MomentFacts): PageMoment {
  if (isClosed(bid)) return { is: "closed" };
  const own = latestGate(gates, "compliance_review");
  const again = sentBackBy(gates, "compliance_review");
  const isDue = own === null || again !== null;
  const isGoing = runIsGoing(bid);

  if (isGoing && isDue) {
    switch (bid.run!.step) {
      case "awaiting_cost_budget_review":
        return { is: "held" };
      // The review opens a moment after the checks are done: until it has, the
      // list is not ready.
      case "running_specialists":
      case "awaiting_compliance_review":
        return { is: "checking", again };
      case null:
      case "planning":
      case "extracting_requirements":
      case "awaiting_requirement_review":
        return { is: hasAnswers ? "before_again" : "before" };
    }
  }
  if (isSignedOff(bid)) return { is: "signed_off" };
  if (bid.run === null) return { is: "before" };
  if (own === null) return { is: isGoing ? "between" : "not_opened" };
  if (own.status === "pending") return isGoing ? { is: "open", gate: own } : { is: "lapsed" };
  return { is: "decided", gate: own, runIsGoing: isGoing };
}

// What the page is to this person then (answers.ts). The api still takes an
// answer on a bid that is closed or signed off; this page offers none there,
// and none that is about to be asked again.
export function answerMode(moment: PageMoment, mayAnswer: boolean): AnswerMode {
  switch (moment.is) {
    case "closed":
    case "signed_off":
    case "before_again":
      return "kept";
    default:
      return mayAnswer ? "change" : "look";
  }
}

// While TenderOS checks, and before it has, there is no list to show: each of
// its answers is being written, or none is there.
export const hasList = ({ is }: PageMoment) =>
  is !== "held" && is !== "checking" && is !== "before";
