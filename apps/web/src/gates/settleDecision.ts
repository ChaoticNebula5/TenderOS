import { ApiError, decideGate, getGate } from "../api/client";
import type { GateDecider, GateDecisionRequest, GateResponse } from "../api/client";
import { formatErrorDetail, readEnvelopeCode, readEnvelopeDetail } from "../api/formatErrorDetail";
import { retryTransient } from "../api/retryTransient";

// Sends a review's decision and finds out how it ended. No React here: the
// store (useDecisionStore.ts) calls this and keeps the answer, whatever page
// the person is on by then.
//
// The API records a decision once, however often it is sent. What can go wrong
// is knowing that it did. So after any answer but a success, the review is read
// again, and what it says now is the result.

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
const seconds = (s: number) => new Promise((resolve) => setTimeout(resolve, s * 1000));

async function send(gateId: string, body: DecisionBody, key: string): Promise<GateResponse> {
  for (let asked = 0; ; asked++) {
    try {
      return await retryTransient(() => decideGate(gateId, body, key));
    } catch (err) {
      const running = codeOf(err) === "IDEMPOTENCY_IN_PROGRESS";
      if (!running || asked === ASK_AGAIN_AFTER_S.length) throw err;
      const told = (err as ApiError).retryAfterSeconds ?? 0;
      await seconds(Math.min(Math.max(told, ASK_AGAIN_AFTER_S[asked]), LONGEST_WAIT_S));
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

// A note the server does not have, though it has the decision.
function leftOut(gate: GateResponse, body: DecisionBody): boolean {
  if (gate.decision_payload === null) return false;
  const mine = body.notes?.trim() ?? "";
  return mine !== "" && mine !== (recorded(gate, "notes")?.trim() ?? "");
}

// What a decided review says about this decision. myId is null where nobody is
// known to be signed in; then only the API's own "somebody else" is believed.
function readDecided(
  gate: GateResponse,
  body: DecisionBody,
  myId: string | null,
  refusedAsDecided: boolean,
): DecisionEnd {
  const decided = gate;
  const at = gate.decided_at;
  if (gate.decision_payload?.closed_by === "run_cancelled") return { kind: "closed", decided, at };

  const decision = recorded(gate, "decision");
  const byMe = myId === null ? !refusedAsDecided : gate.decided_by === myId;
  if (!byMe) {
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

export async function settleDecision(
  gateId: string,
  body: DecisionBody,
  key: string,
  myId: string | null,
): Promise<DecisionEnd> {
  let err: unknown;
  try {
    const decided = await send(gateId, body, key);
    return { kind: "saved", decided, noteLeftOut: leftOut(decided, body) };
  } catch (thrown) {
    err = thrown;
  }

  const code = codeOf(err);
  const refusedAsDecided = code === "GATE_ALREADY_DECIDED";
  const gate = await readGate(gateId);
  if (gate !== null && gate.status !== "pending") {
    return readDecided(gate, body, myId, refusedAsDecided);
  }

  // Still open, or it could not be read: what the refusal itself says.
  const decided = null;
  if (refusedAsDecided) {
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

// "Check again", after an ending nobody could say.
export async function checkDecision(
  gateId: string,
  body: DecisionBody,
  myId: string | null,
): Promise<DecisionEnd> {
  const gate = await readGate(gateId);
  if (gate === null) return { kind: "unknown", decided: null, reached: false };
  if (gate.status === "pending") return { kind: "not-saved", decided: null };
  return readDecided(gate, body, myId, false);
}
