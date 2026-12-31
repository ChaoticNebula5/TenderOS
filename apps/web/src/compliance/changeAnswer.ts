import {
  ApiError,
  COMPLIANCE_ENTRY_CHANGED,
  apiErrorCode,
  approveCompliance,
  getCompliance,
  patchCompliance,
  takeTenderosAnswer,
} from "../api/client";
import type { ComplianceDecisionKind, ComplianceResponse } from "../api/client";
import { NOT_SAVED, answerRefused } from "./actWords";
import type { AnswerRefusal } from "./actWords";

// One change to one answer, step by step: confirmed as it is, TenderOS's taken in
// its place, or another answer or reason.
//
// Nothing is read before it is sent. The api compares the time of the answer that
// was on the screen, under the answer's own lock, and refuses when another one is
// there. Then, and when no answer came at all, the answer is read once and says
// what became of it:
// - it is what this person sent, and newer than what was on the screen: done, by a
//   press before this one or by this one whose answer was lost;
// - it is another one: it is shown, and nothing is sent again by itself;
// - it is the same one still: nothing was saved.

export type AnswerChange =
  | { act: "keep" }
  | { act: "take" }
  // Without a status: another reason for the same answer.
  | { act: "change"; status?: string; reason: string };

export type ChangeEnd =
  | { kind: "saved"; entry: ComplianceResponse }
  // Another answer is there now, and nothing of this was written.
  | { kind: "moved"; entry: ComplianceResponse }
  | { kind: "refused"; refusal: AnswerRefusal }
  | { kind: "not_saved"; words: string }
  // Nobody can say. "Check again" reads, and only reads (whatCameOf).
  | { kind: "unknown"; words: string };

function send(shown: ComplianceResponse, change: AnswerChange): Promise<ComplianceResponse> {
  switch (change.act) {
    case "keep":
      return approveCompliance(shown.id, shown.updated_at);
    case "take":
      return takeTenderosAnswer(shown.id, shown.updated_at);
    case "change":
      return patchCompliance(shown.id, {
        updated_at: shown.updated_at,
        ...(change.status !== undefined && { status: change.status }),
        reasoning_summary: change.reason,
      });
  }
}

const DID: Readonly<Record<AnswerChange["act"], readonly ComplianceDecisionKind[]>> = {
  keep: ["confirmed", "confirmed_with_others"],
  take: ["took_tenderos_answer"],
  change: ["changed"],
};

function statusOf(shown: ComplianceResponse, change: AnswerChange): string {
  if (change.act === "take") return shown.automated_status;
  return (change.act === "change" ? change.status : undefined) ?? shown.status;
}

// Whether the answer that is there now is the one this person sent. That the last
// decision is theirs is not enough: on an answer that was opened again it was so
// before.
export function isWhatWasSent(
  shown: ComplianceResponse,
  now: ComplianceResponse,
  change: AnswerChange,
  myId: string | null,
): boolean {
  const { last_decision: last } = now;
  if (!now.human_approved || last === null || myId === null || last.user_id !== myId) return false;
  return (
    last.at !== shown.last_decision?.at &&
    DID[change.act].includes(last.what) &&
    now.status === statusOf(shown, change) &&
    (change.act !== "change" || now.reasoning_summary?.trim() === change.reason.trim())
  );
}

export async function changeAnswer(
  shown: ComplianceResponse,
  change: AnswerChange,
  myId: string | null,
): Promise<ChangeEnd> {
  try {
    return { kind: "saved", entry: await send(shown, change) };
  } catch (err) {
    if (err instanceof ApiError && apiErrorCode(err) !== COMPLIANCE_ENTRY_CHANGED) {
      return { kind: "refused", refusal: answerRefused(err, change.act) };
    }
  }
  return whatCameOf(shown, change, myId);
}

export async function whatCameOf(
  shown: ComplianceResponse,
  change: AnswerChange,
  myId: string | null,
): Promise<ChangeEnd> {
  try {
    const entry = await getCompliance(shown.id);
    if (entry.updated_at === shown.updated_at) return { kind: "not_saved", words: NOT_SAVED.none };
    return { kind: isWhatWasSent(shown, entry, change, myId) ? "saved" : "moved", entry };
  } catch (err) {
    return err instanceof ApiError && err.status === 404
      ? { kind: "refused", refusal: answerRefused(err, change.act) }
      : { kind: "unknown", words: NOT_SAVED.unknown };
  }
}
