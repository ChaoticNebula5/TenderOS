import { ApiError, currentUserId, decideGate, getGate } from "../api/client";
import type { GateDecider, GateDecisionRequest, GateResponse } from "../api/client";
import { formatErrorDetail, readEnvelopeCode, readEnvelopeDetail } from "../api/formatErrorDetail";
import { retryTransient } from "../api/retryTransient";
import { privateNote } from "./privateNote";

// Sends a review's decision and finds out how it ended. No React here: the
// store (useDecisionStore.ts) calls this and keeps the answer, whatever page
// the person is on by then.
//
// The API records a decision once, however often it is sent. What can go wrong
// is knowing that it did. So after any answer but a success, the review is read
// again, and what it says now is the result.
//
// Every attempt and every read takes the token this tab has at that moment, and
// somebody else may have signed in on it since. So each is made only while the
// sender is the one signed in. If not, the work ends with null, and there is
// nothing to tell anybody. The client keeps the same rule inside one request,
// when it sends it a second time after a refresh.

// Who pressed the button. stop: what kept their decisions has gone.
export interface Sender {
  userId: string;
  stop: AbortSignal;
}
export const hasGone = ({ userId, stop }: Sender) => stop.aborted || currentUserId() !== userId;

export type Decision = GateDecisionRequest["decision"];

// Everything a decision sends. Two presses with the same body are the same
// decision, and may share an idempotency key.
export type DecisionBody = Required<Pick<GateDecisionRequest, "decision">> &
  Pick<GateDecisionRequest, "send_back_to"> & { notes: string | null; waive: boolean };

// How it ended. `decided` is the review as the server now has it, when it is
// no longer open; a screen showing the review puts it on the page.
export type DecisionEnd = { decided: GateResponse | null } & (
  | // Recorded. noteLeftOut: it already was, with another note, which stays.
    { kind: "saved"; noteLeftOut: boolean }
    // The same person had decided something else, in another tab for one.
  | { kind: "mine"; decision: string | null; at: string | null }
  // Somebody else decided first.
  | { kind: "theirs"; name: string | null; decision: string | null; at: string | null }
  // The run was cancelled, which closes its open review.
  | { kind: "closed"; at: string | null }
  // This role may not decide it. These people may.
  | { kind: "not-allowed"; deciders: GateDecider[] }
  // A rule refused it, and the server says which.
  | { kind: "refused"; message: string }
  // No answer came, and the review is still open.
  | { kind: "not-saved" }
  // Nobody can say. reached: the server did answer something.
  | { kind: "unknown"; reached: boolean }
);

// A first attempt whose answer was lost may still be running when the second
// arrives: 409, with a wait of one second. It is asked about again after 1, 2,
// 3, 4 and 5 seconds, then no more, so a person waits 15 seconds at most before
// they are told it is not known. The server's own wait counts when it is
// longer, up to the last of these.
const ASK_AGAIN_AFTER_S = [1, 2, 3, 4, 5];
const LONGEST_WAIT_S = Math.max(...ASK_AGAIN_AFTER_S);

const codeOf = (err: unknown) => (err instanceof ApiError ? readEnvelopeCode(err.body) : null);

// Waits, or less when it is told to stop.
function seconds(s: number, stop: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, s * 1000);
    stop.addEventListener("abort", done);
  });
}

// Null: the sender has gone, and nothing more was sent.
async function send(
  gateId: string,
  body: DecisionBody,
  key: string,
  sender: Sender,
): Promise<GateResponse | null> {
  for (let asked = 0; ; asked++) {
    try {
      // Asked inside, so before each of retryTransient's own attempts. Null is
      // an answer to it; an error of ours would be tried again.
      return await retryTransient(async () =>
        hasGone(sender) ? null : decideGate(gateId, body, key),
      );
    } catch (err) {
      const running = codeOf(err) === "IDEMPOTENCY_IN_PROGRESS";
      if (!running || asked === ASK_AGAIN_AFTER_S.length) throw err;
      const told = (err as ApiError).retryAfterSeconds ?? 0;
      const wait = Math.min(Math.max(told, ASK_AGAIN_AFTER_S[asked]), LONGEST_WAIT_S);
      await seconds(wait, sender.stop);
    }
  }
}

// The review as it is now, or null when it cannot be read.
async function readGate(gateId: string): Promise<GateResponse | null> {
  try {
    return (await getGate(gateId)) ?? null;
  } catch {
    return null;
  }
}

const recorded = (gate: GateResponse, field: string): string | null => {
  const value = gate.decision_payload?.[field];
  return typeof value === "string" ? value : null;
};

// A note the server does not have, though it has the decision. A note this
// person may not read is there, and cannot be compared: nothing is claimed
// about it. Everybody who may decide such a review may read its note, so that
// is a person whose role changed as they decided.
function leftOut(gate: GateResponse, body: DecisionBody): boolean {
  if (gate.decision_payload === null || privateNote(gate) !== null) return false;
  const mine = body.notes?.trim() ?? "";
  return mine !== "" && mine !== (recorded(gate, "notes")?.trim() ?? "");
}

// What a decided review says about this decision.
function readDecided(gate: GateResponse, body: DecisionBody, myId: string): DecisionEnd {
  const decided = gate;
  const at = gate.decided_at;
  if (gate.decision_payload?.closed_by === "run_cancelled") return { kind: "closed", decided, at };

  const decision = recorded(gate, "decision");
  if (gate.decided_by !== myId) {
    return { kind: "theirs", decided, name: gate.decided_by_name ?? null, decision, at };
  }
  const same =
    decision === body.decision && recorded(gate, "send_back_to") === (body.send_back_to ?? null);
  return same
    ? { kind: "saved", decided, noteLeftOut: leftOut(gate, body) }
    : { kind: "mine", decided, decision, at };
}

// The refusals that say nothing about this decision, only that no answer came.
const noAnswer = (err: unknown) =>
  !(err instanceof ApiError) || err.status >= 500 || err.status === 408;

// Null: the sender has gone.
export async function settleDecision(
  gateId: string,
  body: DecisionBody,
  key: string,
  sender: Sender,
): Promise<DecisionEnd | null> {
  let err: unknown;
  try {
    const decided = await send(gateId, body, key, sender);
    return decided && { kind: "saved", decided, noteLeftOut: leftOut(decided, body) };
  } catch (thrown) {
    err = thrown;
  }

  if (hasGone(sender)) return null;
  const myId = sender.userId;
  const gate = await readGate(gateId);
  if (gate !== null && gate.status !== "pending") return readDecided(gate, body, myId);

  // Still open, or it could not be read: what the refusal itself says.
  const code = codeOf(err);
  const decided = null;
  if (code === "GATE_ALREADY_DECIDED") {
    const said = (field: string) => readEnvelopeDetail((err as ApiError).body, field);
    const at = said("decided_at");
    const by = said("decided_by");
    if (by === null) return { kind: "closed", decided, at };
    if (by === myId) return { kind: "mine", decided, decision: said("decision"), at };
    const name = said("decided_by_name");
    return { kind: "theirs", decided, name, decision: said("decision"), at };
  }
  if (code === "IDEMPOTENCY_IN_PROGRESS") return { kind: "unknown", decided, reached: true };
  if (noAnswer(err)) {
    if (gate !== null) return { kind: "not-saved", decided };
    return { kind: "unknown", decided, reached: err instanceof ApiError };
  }
  if ((err as ApiError).status === 403) {
    return { kind: "not-allowed", decided, deciders: gate?.deciders ?? [] };
  }
  return {
    kind: "refused",
    decided,
    message:
      code === "READINESS_NOT_WAIVED"
        ? "This gate's readiness is stale or unresolved blockers block approval."
        : formatErrorDetail(err),
  };
}

// "Check again", after an ending nobody could say. Null: the sender has gone.
export async function checkDecision(
  gateId: string,
  body: DecisionBody,
  sender: Sender,
): Promise<DecisionEnd | null> {
  if (hasGone(sender)) return null;
  const gate = await readGate(gateId);
  if (gate === null) return { kind: "unknown", decided: null, reached: false };
  if (gate.status === "pending") return { kind: "not-saved", decided: null };
  return readDecided(gate, body, sender.userId);
}
