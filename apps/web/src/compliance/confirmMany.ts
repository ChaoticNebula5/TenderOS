import { ApiError, CONFIRM_MAX_ANSWERS, confirmCompliance, listCompliance } from "../api/client";
import type { ComplianceLeftOutBecause, ComplianceResponse } from "../api/client";
import { capital, countWord } from "../home/homeWords";
import { BUSY } from "../requirementList/checkWords";
import { NOT_ALLOWED } from "./actWords";
import type { AnswerRow } from "./answers";
import { isMetIn } from "./answers";
import { named } from "./answerWords";
import { mayDo } from "./closedAnswers";

// Confirming all the met answers at once: which they are, how they are sent, and
// what came of each, in words. useConfirmAll.ts asks and shows, for the button in
// the list and for the box in the review's question.
//
// It confirms what the person saw. So the answers and their times are fixed as the
// question opens, and one that a read brings later is never added. More than the
// api takes at once go in parts, one after another, and the first that is not
// answered ends it: nothing is sent twice by itself.

export interface Asked {
  id: string;
  code: string;
  updated_at: string;
}

// Met, with proof that counts, needing nobody, and nobody has confirmed them.
const isUnconfirmed = (row: AnswerRow) => isMetIn(row, "change") && !row.entry!.human_approved;

// Those that are closed to this person wait for a colleague. They are left out
// before anything is sent, and every place that counts the others says so.
export const isConfirmable = (row: AnswerRow) => isUnconfirmed(row) && mayDo("keep", row.entry!);
export const closedMet = (rows: readonly AnswerRow[]) =>
  rows.filter((row) => isUnconfirmed(row) && !isConfirmable(row));

export const confirmable = (rows: readonly AnswerRow[]): Asked[] =>
  rows.filter(isConfirmable).map(({ entry, display_code }) => ({
    id: entry!.id,
    code: display_code,
    updated_at: entry!.updated_at,
  }));

// Others beside those are confirmed already: "Confirm the other 12".
export const hasConfirmed = (rows: readonly AnswerRow[]): boolean =>
  rows.some((row) => isMetIn(row, "change") && row.entry!.human_approved);

// Those of the question that are still as they were asked about.
export function stillAsked(asked: readonly Asked[], rows: readonly AnswerRow[]): Asked[] {
  const now = new Map(confirmable(rows).map((one) => [one.id, one.updated_at]));
  return asked.filter(({ id, updated_at }) => now.get(id) === updated_at);
}

export interface LeftOut {
  code: string;
  because: Exclude<ComplianceLeftOutBecause, "already_confirmed">;
}

export interface ManyEnd {
  asked: number;
  // Confirmed now, by this or by somebody before it.
  confirmed: number;
  leftOut: LeftOut[];
  // Why it ended before the last. Null: every one was answered.
  ended: "no_answer" | "unknown" | "busy" | "not_allowed" | "refused" | null;
  // The part that nobody can say of whether it was saved. Empty otherwise.
  lost: readonly Asked[];
  // How many were never sent, because one before them was not answered.
  unsent: number;
  // What the answers are now, as far as this has read them.
  entries: ComplianceResponse[];
}

// Of one part.
type PartEnd = Pick<ManyEnd, "confirmed" | "leftOut" | "ended" | "entries">;

export async function confirmMany(
  tenderId: string,
  asked: readonly Asked[],
  myId: string | null,
): Promise<ManyEnd> {
  let end: ManyEnd = {
    asked: asked.length,
    confirmed: 0,
    leftOut: [],
    ended: null,
    lost: [],
    unsent: asked.length,
    entries: [],
  };
  while (end.unsent > 0 && end.ended === null) {
    const from = asked.length - end.unsent;
    const part = asked.slice(from, from + CONFIRM_MAX_ANSWERS);
    const came = await sendPart(tenderId, part, myId);
    end = added({ ...end, unsent: end.unsent - part.length }, part, came);
  }
  return end;
}

const added = (before: ManyEnd, part: readonly Asked[], came: PartEnd): ManyEnd => ({
  ...before,
  confirmed: before.confirmed + came.confirmed,
  leftOut: [...before.leftOut, ...came.leftOut],
  ended: came.ended,
  lost: came.ended === "unknown" ? part : [],
  entries: [...before.entries, ...came.entries],
});

// "Check again", after a part nobody could say anything of. It reads, and sends
// nothing: what was never sent stays so, and is said.
export async function lookAgain(
  tenderId: string,
  end: ManyEnd,
  myId: string | null,
): Promise<ManyEnd> {
  const now = added(end, end.lost, await whatCameOfMany(tenderId, end.lost, myId));
  return now.ended === null && now.unsent > 0 ? { ...now, ended: "no_answer" } : now;
}

async function sendPart(
  tenderId: string,
  part: readonly Asked[],
  myId: string | null,
): Promise<PartEnd> {
  try {
    const { confirmed, left_out } = await confirmCompliance(
      tenderId,
      part.map(({ id, updated_at }) => ({ id, updated_at })),
    );
    const codeOf = new Map(part.map(({ id, code }) => [id, code]));
    const leftOut = left_out.flatMap(({ id, reason }) =>
      // Somebody has said yes to it: that is what was asked for.
      reason === "already_confirmed" ? [] : [{ code: codeOf.get(id)!, because: reason }],
    );
    return {
      confirmed: part.length - leftOut.length,
      leftOut,
      ended: null,
      entries: confirmed,
    };
  } catch (err) {
    if (!(err instanceof ApiError)) return whatCameOfMany(tenderId, part, myId);
    const ended = err.status === 429 ? "busy" : err.status === 403 ? "not_allowed" : "refused";
    return { confirmed: 0, leftOut: [], ended, entries: [] };
  }
}

// After no answer: the list says whether it arrived. The api writes a part at once,
// so one of them with this person's yes on it means that all were gone through.
async function whatCameOfMany(
  tenderId: string,
  asked: readonly Asked[],
  myId: string | null,
): Promise<PartEnd> {
  let entries: ComplianceResponse[];
  try {
    entries = await listCompliance(tenderId);
  } catch {
    return { confirmed: 0, leftOut: [], ended: "unknown", entries: [] };
  }
  const now = new Map(entries.map((entry) => [entry.id, entry]));
  const isDone = ({ id }: Asked) => {
    const entry = now.get(id);
    return entry?.human_approved === true && entry.status === "fully_compliant";
  };
  const left = asked.filter((one) => !isDone(one));
  const confirmed = asked.length - left.length;
  const hasArrived = asked.some(
    (one) => isDone(one) && myId !== null && now.get(one.id)!.last_decision?.user_id === myId,
  );
  if (left.length > 0 && !hasArrived) {
    return { confirmed, leftOut: [], ended: "no_answer", entries };
  }
  return {
    confirmed,
    leftOut: left.map(({ id, code, updated_at }) => ({
      code,
      because: whyLeft(now.get(id), updated_at),
    })),
    ended: null,
    entries,
  };
}

// The api's own reason went with its answer. It is still the answer the person saw
// only when its proof is what stopped it: that it does not count, or that it is
// closed to them, which correcting a paper's kind does to an answer as it stands.
function whyLeft(now: ComplianceResponse | undefined, shown: string): LeftOut["because"] {
  if (now === undefined) return "gone";
  if (now.updated_at !== shown) return "changed";
  return now.answer_closed ? "proof_is_closed" : "proof_does_not_count";
}

// ------------------------------------------------------------ in words

// In the order in which they are said.
const WHY: Readonly<Record<LeftOut["because"], (codes: string, one: boolean) => string>> = {
  changed: (codes, one) =>
    `${codes} ${one ? "was" : "were"} checked again or changed while you were looking.`,
  proof_is_closed: (codes, one) =>
    `TenderOS read ${one ? "a paper" : "papers"} for ${codes} that your role cannot open.`,
  wording_changed: (codes, one) =>
    `The words of ${codes} changed, so somebody has to look at ${one ? "it" : "them"}.`,
  opened_again: (codes, one) =>
    `TenderOS says something else about ${codes} now, so somebody has to look at ${one ? "it" : "them"}.`,
  not_met: (codes, one) => `${codes} ${one ? "is" : "are"} not answered met.`,
  proof_does_not_count: (codes) => `There is no proof that counts behind ${codes}.`,
  gone: (codes, one) => `${codes} ${one ? "is" : "are"} not on this bid's list any more.`,
};
const REASONS = Object.keys(WHY) as LeftOut["because"][];

const Word = (count: number) => capital(countWord(count));
const are = (count: number) => (count === 1 ? "is" : "are");
const doneWords = (count: number) => `${Word(count)} ${are(count)} confirmed.`;

const ENDED: Readonly<Record<NonNullable<ManyEnd["ended"]>, (some: boolean) => string>> = {
  no_answer: (some) =>
    some
      ? "TenderOS did not answer for the rest. Try again."
      : "TenderOS did not answer, and none of them is confirmed. Try again.",
  unknown: (some) =>
    some
      ? "It is not known whether the rest were saved."
      : "It is not known whether they were saved.",
  busy: (some) => (some ? BUSY : `${BUSY} Nothing was saved.`),
  not_allowed: () => NOT_ALLOWED,
  refused: (some) =>
    some
      ? "TenderOS could not save the rest. Try again."
      : "TenderOS could not save them. Try again.",
};

// What came of it, while there is something to say beyond the list's own words.
// Null when every one is confirmed.
export function leftOverWords({ asked, confirmed, leftOut, ended }: ManyEnd): string | null {
  if (ended === null && leftOut.length === 0) return null;
  const isSome = confirmed > 0;
  const first =
    ended === null
      ? isSome
        ? doneWords(confirmed)
        : "Nothing was confirmed."
      : isSome
        ? `${Word(confirmed)} of the ${countWord(asked)} ${are(confirmed)} confirmed.`
        : null;
  const reasons = REASONS.flatMap((because) => {
    const codes = leftOut.filter((one) => one.because === because).map(({ code }) => code);
    return codes.length === 0 ? [] : [WHY[because](named(codes), codes.length === 1)];
  });
  return [first, ...reasons, ended === null ? null : ENDED[ended](isSome)]
    .filter(Boolean)
    .join(" ");
}

// Read out once it is done.
export const saidOfMany = (end: ManyEnd): string => leftOverWords(end) ?? doneWords(end.confirmed);
