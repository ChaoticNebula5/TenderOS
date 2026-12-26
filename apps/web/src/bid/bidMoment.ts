import type {
  BidListItemResponse,
  BidOpenGate,
  RunStep,
  WorkflowTaskResponse,
} from "../api/client";
import { bidState } from "../home/bidState";
import type { Actions, Holder } from "../home/bidState";

// Which moment the Bid page is in: whose move it is, and what it is. Home's
// bidState decides where the bid is, so the two screens cannot disagree; this
// adds only what Home has no use for: this tab's files on their way, a run
// that is waiting to try again, a revision after the final check, and the
// pause between a decision and the next step.
//
// It decides the case and nothing else. The words are in bidWords.ts, and
// every case has a test (bidMoment.test.ts).

// A run waiting to try a step again: for the AI provider, or for any reason.
export interface Slow {
  why: "provider" | "retry";
  // When the retry is due, when the api says.
  dueAt: string | null;
}

export type EndedHow = "failed" | "cancelled" | "stopped" | "sent_back" | "other";

// `mine` is true when the move is this person's: then the large line has
// their first name and the marked words, and the page has their button.
export type Moment =
  // No documents. Mine: may add them.
  | { kind: "empty"; mine: boolean }
  // This tab is sending files, and no run has started. Never marked.
  | { kind: "sending" }
  // Files are being read. TenderOS's move.
  | { kind: "reading" }
  // A file could not be read. Mine: may add files, so may put it right.
  | { kind: "file_failed"; mine: boolean }
  // Every file is read. Mine: may start the run.
  | { kind: "ready"; mine: boolean }
  // TenderOS has the bid.
  | { kind: "working"; how: "step" | "revising" | "moving_on"; slow: Slow | null }
  // A review is open. Mine: this person can decide it.
  | { kind: "review"; gate: BidOpenGate; mine: boolean }
  // The run ended without a sign-off.
  | { kind: "ended"; how: EndedHow }
  // Signed off, and still open. Mine: may make the pack, and see it.
  | { kind: "signed"; mine: boolean }
  // A person marked it submitted, won, lost or withdrawn.
  | { kind: "closed" };

export interface MomentOf {
  moment: Moment;
  // Home's own word for where the bid is: the top of the page reads the
  // deadline's look from it.
  holder: Holder;
}

// The steps a revision after the final check goes through again. The api
// keeps the bid's phase at 3 for them (bid_progress.py, bid_phase), so they
// belong to the Final check, as on Home. In a sign-off redo the api's phase
// follows the step, and this does not apply.
const REVISION_STEPS: ReadonlySet<RunStep> = new Set([
  "running_specialists",
  "drafting",
  "projecting_graph",
]);

export function isRevising(bid: BidListItemResponse): boolean {
  const step = bid.run?.step ?? null;
  return bid.phase.number === 3 && step !== null && REVISION_STEPS.has(step);
}

// The first waiting retry among the run's tasks, the AI provider's first.
export function slowOf(tasks: readonly WorkflowTaskResponse[] | null): Slow | null {
  const waiting = (tasks ?? []).filter((task) => task.retrying === true);
  const task = waiting.find((one) => one.waiting_on_provider === true) ?? waiting[0];
  if (task === undefined) return null;
  return {
    why: task.waiting_on_provider === true ? "provider" : "retry",
    dueAt: task.retry_due_at ?? null,
  };
}

export interface MomentFacts {
  // This tab has files on their way to this bid (useUploads).
  sending: boolean;
  // The run's tasks, when read.
  tasks: readonly WorkflowTaskResponse[] | null;
}

export function bidMoment(
  bid: BidListItemResponse,
  actions: Actions,
  { sending, tasks }: MomentFacts,
): MomentOf {
  const { holder, card } = bidState(bid, actions);
  return { holder, moment: momentOf(bid, actions, holder, card !== null, sending, tasks) };
}

function momentOf(
  bid: BidListItemResponse,
  actions: Actions,
  holder: Holder,
  hasCard: boolean,
  sending: boolean,
  tasks: readonly WorkflowTaskResponse[] | null,
): Moment {
  if (sending && bid.run === null && bid.status === "created") return { kind: "sending" };
  switch (holder) {
    case "closed":
      return { kind: "closed" };
    case "signed_off":
      return {
        kind: "signed",
        mine: actions.has("build_submission_pack") && actions.has("view_submission_pack"),
      };
    case "review":
      return { kind: "review", gate: bid.open_gate!, mine: hasCard };
    case "working": {
      const step = bid.run?.step ?? null;
      // A decision has been made and the next step has not begun: the step
      // still names the review, and no review is open.
      const how = isRevising(bid)
        ? "revising"
        : step !== null && step.startsWith("awaiting_")
          ? "moving_on"
          : "step";
      return { kind: "working", how, slow: slowOf(tasks) };
    }
    case "failed":
    case "cancelled":
    case "stopped":
    case "sent_back":
    case "other":
      return { kind: "ended", how: holder };
    case "no_documents":
      return { kind: "empty", mine: hasCard };
    case "file_failed":
      return { kind: "file_failed", mine: hasCard };
    case "preparing":
      return { kind: "reading" };
    case "files_in":
      return { kind: "ready", mine: hasCard };
  }
}
