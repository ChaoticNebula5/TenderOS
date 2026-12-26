import { ApiError, cancelWorkflowRun, getTender, updateTender } from "../api/client";
import type { BidListItemResponse, GateType, TenderStatus } from "../api/client";
import { isActiveRunStatus } from "../status/runStatuses";
import { isGone } from "./bidReader";

// Marking a bid submitted, won, lost or withdrawn, and opening it again, step
// by step. The Bid page and Edit details both end a bid through here.
//
// 1. Read the bid. Somebody else may have marked it already, or its run may
//    have moved on since the question was asked: then nothing is sent.
// 2. An open bid whose run is going: cancel the run. Setting a status does not
//    stop a run (the api's rule), and the other order could leave a closed bid
//    that keeps spending, where nobody looks.
// 3. Set the status.
//
// A request that had no answer, or a 500 and up, may have worked. The bid is
// then read, and says so itself. The words for each ending are in
// closeWords.ts.

// What a run is doing, as a question about ending the bid says it.
export type RunNow =
  | { kind: "none" }
  | { kind: "working"; runId: string }
  | { kind: "waiting"; runId: string; gateId: string; gateType: GateType };

export function runNow({ run, open_gate }: BidListItemResponse): RunNow {
  if (run === null || !isActiveRunStatus(run.status)) return { kind: "none" };
  return open_gate === null
    ? { kind: "working", runId: run.id }
    : {
        kind: "waiting",
        runId: run.id,
        gateId: open_gate.gate_id,
        gateType: open_gate.gate_type,
      };
}

// Whether a question about ending the bid would still say the same.
export const sameRun = (one: BidListItemResponse, other: BidListItemResponse): boolean =>
  JSON.stringify(runNow(one)) === JSON.stringify(runNow(other));

// Which request ended it, and how. `unknown`: it may have worked, and the bid
// could not be read to say so.
export type CloseTrouble =
  | { at: "read"; status: number | null; retryAfter: number | null }
  | { at: "cancel" | "status"; status: number | null; retryAfter: number | null }
  | { at: "cancel_unknown" }
  | { at: "status_unknown" }
  | { at: "gone" };

export type CloseEnd =
  | { kind: "done" }
  // Somebody else has marked the bid meanwhile. Nothing was sent for its status.
  | { kind: "moved" }
  // The run is not as the question said, so the question is asked again.
  | { kind: "ask_again"; latest: BidListItemResponse }
  // `cancelled`: the run is, and the bid's status is not set.
  | {
      kind: "failed";
      trouble: CloseTrouble;
      cancelled: boolean;
      latest: BidListItemResponse | null;
    };

export interface CloseParts {
  getTender: typeof getTender;
  cancelWorkflowRun: typeof cancelWorkflowRun;
  updateTender: typeof updateTender;
}

const REAL_PARTS: CloseParts = { getTender, cancelWorkflowRun, updateTender };

const statusOf = (err: unknown) => (err instanceof ApiError ? err.status : null);
const waitOf = (err: unknown) => (err instanceof ApiError ? err.retryAfterSeconds : null);

// Whether a request that failed this way may still have been carried out.
const mayHaveWorked = (err: unknown) => {
  const status = statusOf(err);
  return status === null || status >= 500;
};

// `asked` is the bid as the person saw it when they pressed.
export async function closeBid(
  asked: BidListItemResponse,
  to: TenderStatus,
  parts: CloseParts = REAL_PARTS,
): Promise<CloseEnd> {
  const read = () => parts.getTender(asked.id);
  const failed = (
    trouble: CloseTrouble,
    latest: BidListItemResponse | null,
    cancelled = false,
  ): CloseEnd => ({ kind: "failed", trouble, cancelled, latest });
  const notRead = (err: unknown): CloseEnd =>
    failed(
      isGone(err) ? { at: "gone" } : { at: "read", status: statusOf(err), retryAfter: waitOf(err) },
      null,
    );

  let latest: BidListItemResponse;
  try {
    latest = await read();
  } catch (err) {
    return notRead(err);
  }
  if (latest.status !== asked.status) return { kind: "moved" };

  // Only ending an open bid ends its run. A closed bid whose run is still
  // going has "Cancel this run" of its own.
  const run = runNow(latest);
  let cancelled = false;
  if (asked.status === "created" && to !== "created") {
    if (!sameRun(latest, asked)) return { kind: "ask_again", latest };
    if (run.kind !== "none") {
      const end = await cancel(run.runId);
      if (end !== null) return end;
      cancelled = true;
      latest = { ...latest, run: { ...latest.run!, status: "cancelled" }, open_gate: null };
    }
  }

  try {
    await parts.updateTender(asked.id, { status: to });
    return { kind: "done" };
  } catch (err) {
    if (isGone(err)) return failed({ at: "gone" }, latest, cancelled);
    const trouble = { at: "status", status: statusOf(err), retryAfter: waitOf(err) } as const;
    if (!mayHaveWorked(err)) return failed(trouble, latest, cancelled);
    try {
      const now = await read();
      if (now.status === to) return { kind: "done" };
      if (now.status !== asked.status) return { kind: "moved" };
      return failed(trouble, now, cancelled);
    } catch {
      return failed({ at: "status_unknown" }, latest, cancelled);
    }
  }

  // Null once the run is cancelled, and otherwise how all of it ended.
  async function cancel(runId: string): Promise<CloseEnd | null> {
    try {
      const answer = await parts.cancelWorkflowRun(runId);
      if (answer.status === "cancelled") return null;
    } catch (err) {
      const trouble = { at: "cancel", status: statusOf(err), retryAfter: waitOf(err) } as const;
      // The api refused before it did anything: only these two say so.
      if (trouble.status === 403 || trouble.status === 429) return failed(trouble, latest);
      let now: BidListItemResponse;
      try {
        now = await read();
      } catch {
        return failed({ at: "cancel_unknown" }, latest);
      }
      if (now.status !== asked.status) return { kind: "moved" };
      if (now.run?.id === runId && now.run.status === "cancelled") return null;
      if (now.run?.id === runId && isActiveRunStatus(now.run.status)) return failed(trouble, now);
      // It ended by itself, or another run is there now.
      return { kind: "ask_again", latest: now };
    }
    // The run had ended a moment before, and may have been signed off: the
    // person is asked again, about the bid as it is now.
    try {
      const now = await read();
      return now.status === asked.status ? { kind: "ask_again", latest: now } : { kind: "moved" };
    } catch (err) {
      return notRead(err);
    }
  }
}
