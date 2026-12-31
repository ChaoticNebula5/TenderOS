import {
  ApiError,
  REQUIREMENT_REJECTED,
  apiErrorCode,
  getRequirement,
  mergeRequirements,
} from "../api/client";
import type { RequirementDetailResponse, RequirementResponse } from "../api/client";
import type { Refusal } from "../requirementList/checkWords";
import { hasMoved } from "./changeRequirement";
import { changeRefused, unreachable } from "./followWords";
import { whyNotJoin } from "./joinWith";
import type { WhyNot } from "./joinWith";
import { needsLook } from "./rowWords";
import { JOIN_LOST, conflictWords } from "./shapeWords";

// One join, step by step. It deletes the other requirement and nothing brings
// that back, and the api compares no words, so:
//
// 1. both are read again, always, and it stops when either moved, was set
//    aside, needs a look or has gone;
// 2. it is sent, the one that stays first;
// 3. with no answer both are read once more: they are joined, or still two.
//    Nothing is ever sent twice without a press.
//
// That they are joined is said only on proof (`isJoined`). A colleague can have
// joined the other one into a third, and the words prove nothing when they are
// the ones the first had before.
//
// An edit that lands between 1 and 2 is lost (KNOWN_LIMITATIONS.md).

export interface Join {
  // Both as this person saw them.
  shown: RequirementResponse;
  other: RequirementResponse;
  // What the one requirement says.
  words: string;
  // Whose join it is.
  myId: string | null;
}

export type JoinEnd =
  | { kind: "saved"; one: RequirementDetailResponse }
  // A colleague changed the open one, or set it aside.
  | { kind: "moved"; one: RequirementDetailResponse }
  // The open one needs a look now.
  | { kind: "look_first"; one: RequirementDetailResponse }
  // Something is so with the other: "changed", or it cannot be joined now. Null
  // when it has gone.
  | { kind: "other"; other: RequirementDetailResponse | null; why: "changed" | "gone" | WhyNot }
  | { kind: "refused"; refusal: Refusal }
  | { kind: "conflict"; words: string; more: string }
  | {
      kind: "not_saved";
      one: RequirementDetailResponse;
      other: RequirementDetailResponse;
      words: string;
    }
  // The other has gone, and the first does not say its old words. Nothing proves
  // that this join did it.
  | { kind: "crossed"; one: RequirementDetailResponse }
  | { kind: "unknown"; words: string };

export interface JoinParts {
  getRequirement: typeof getRequirement;
  mergeRequirements: typeof mergeRequirements;
}

const REAL_PARTS: JoinParts = { getRequirement, mergeRequirements };

type Both = { one: RequirementDetailResponse; other: RequirementDetailResponse | null };

const isGone = (err: unknown) => err instanceof ApiError && err.status === 404;

const refused = (err: unknown): JoinEnd => ({
  kind: "refused",
  refusal: err instanceof ApiError ? changeRefused(err) : unreachable,
});

// Both as they are now. It throws when the open one could not be read, and when
// nothing is known of the other.
async function readBoth({ shown, other }: Join, parts: JoinParts): Promise<Both> {
  const [one, second] = await Promise.all([
    parts.getRequirement(shown.id),
    parts.getRequirement(other.id).catch((err: unknown) => {
      if (isGone(err)) return null;
      throw err;
    }),
  ]);
  return { one, other: second };
}

// This join is on the bid already: an earlier request arrived, and its answer
// was lost. The last thing done to the first is a join, by this person, that the
// page had not seen when it was sent.
function isJoined({ shown, words, myId }: Join, { one, other }: Both): boolean {
  const last = one.last_review;
  return (
    other === null &&
    one.requirement_text === words.trim() &&
    last != null &&
    last.what === "joined" &&
    last.user_id === myId &&
    last.at !== shown.last_review?.at
  );
}

// Why it cannot be sent as things are now, or null.
function stopped(join: Join, now: Both): JoinEnd | null {
  if (isJoined(join, now)) return { kind: "saved", one: now.one };
  if (hasMoved(join.shown, now.one)) return { kind: "moved", one: now.one };
  if (needsLook(now.one)) return { kind: "look_first", one: now.one };
  if (now.other === null) return { kind: "other", other: null, why: "gone" };
  const whyNot = whyNotJoin(now.other, { isBusy: false, isUnsaved: false });
  if (whyNot !== null) return { kind: "other", other: now.other, why: whyNot };
  return hasMoved(join.other, now.other)
    ? { kind: "other", other: now.other, why: "changed" }
    : null;
}

export async function joinRequirements(
  join: Join,
  parts: JoinParts = REAL_PARTS,
): Promise<JoinEnd> {
  let now: Both;
  try {
    now = await readBoth(join, parts);
  } catch (err) {
    return refused(err);
  }
  const stop = stopped(join, now);
  if (stop !== null) return stop;

  try {
    const one = await parts.mergeRequirements({
      // The first is the one that stays.
      requirement_ids: [join.shown.id, join.other.id],
      merged_text: join.words.trim(),
      category: now.one.category,
      mandatory: now.one.mandatory || now.other!.mandatory,
    });
    return { kind: "saved", one };
  } catch (err) {
    if (!(err instanceof ApiError)) return whatCameOfJoin(join, parts);
    const conflict = conflictWords(err);
    if (conflict !== null) return { kind: "conflict", ...conflict };
    if (err.status !== 404 && apiErrorCode(err) !== REQUIREMENT_REJECTED) return refused(err);
    // Since they were read one was set aside, or has gone. They say which.
    try {
      return stopped(join, await readBoth(join, parts)) ?? refused(err);
    } catch (again) {
      return refused(again);
    }
  }
}

// After no answer, and for "Check again". It only reads.
export async function whatCameOfJoin(join: Join, parts: JoinParts = REAL_PARTS): Promise<JoinEnd> {
  let now: Both;
  try {
    now = await readBoth(join, parts);
  } catch (err) {
    return isGone(err) ? refused(err) : { kind: "unknown", words: JOIN_LOST.unknown };
  }
  if (isJoined(join, now)) return { kind: "saved", one: now.one };
  if (now.other !== null) {
    return { kind: "not_saved", one: now.one, other: now.other, words: JOIN_LOST.none };
  }
  return now.one.requirement_text === join.shown.requirement_text
    ? { kind: "other", other: null, why: "gone" }
    : { kind: "crossed", one: now.one };
}
