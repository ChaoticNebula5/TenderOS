import type { ComplianceResponse, RequirementResponse } from "../api/client";
import type { Findable } from "../requirementList/find";
import { answerReason, isForNowWords, tenderosReason } from "./answerWords";
import { isClosed } from "./closedAnswers";

// The Compliance page's rows: each live requirement beside its answer, or
// beside none. And how each one stands, which its group, its chip and its words
// all go by.
//
// Nothing about an answer is worked out here. Whether it needs a person
// (needs_look) and what it blocks (blocks) are the api's, in one place for
// every screen (domain/compliance_look.py). The one thing it cannot say of an
// answer is that there is none: a mandatory requirement with no answer blocks
// too, and nobody can answer it until TenderOS has checked it.

export interface AnswerRow extends Findable {
  // The requirement's.
  id: string;
  one: RequirementResponse;
  // Null: TenderOS has not checked it.
  entry: ComplianceResponse | null;
  // The sentence of the row that is somebody's own, for the search.
  says: string | null;
}

export function rowsOf(
  all: readonly RequirementResponse[],
  entries: readonly ComplianceResponse[],
  mode: AnswerMode,
): AnswerRow[] {
  const entryOf = new Map(entries.map((entry) => [entry.requirement_id, entry]));
  return all
    .filter((one) => one.rejected_at === null)
    .map((one) => {
      const found = entryOf.get(one.id) ?? null;
      const row = {
        id: one.id,
        display_code: one.display_code,
        requirement_text: one.requirement_text,
        citations: one.citations,
        one,
        entry: found?.status === "not_reviewed" ? null : found,
      };
      return { ...row, says: reasonShown(row, mode) };
    });
}

type Row = Pick<AnswerRow, "one" | "entry">;

// ------------------------------------------------------------ how one stands

// The first of these that is true.
export type Standing =
  | "unchecked"
  // Its words changed after it was answered, and TenderOS has not answered the
  // new ones.
  | "words_unanswered"
  // It has. The answer in effect is its own, or a person's.
  | "words_answered"
  | "words_against_theirs"
  // A person's answer, and TenderOS has answered differently since they gave it.
  | "opened_again"
  // Met or partly met, needing nobody, and no proof that counts behind it.
  | "no_valid_proof"
  | "met"
  | "partly"
  | "not_met"
  | "no_proof"
  | "ask";

const BY_STATUS: Readonly<Record<string, Standing>> = {
  fully_compliant: "met",
  partially_compliant: "partly",
  non_compliant: "not_met",
  evidence_unavailable: "no_proof",
  clarification_required: "ask",
};

export function standingOf({ entry }: Row): Standing {
  if (entry === null) return "unchecked";
  if (entry.needs_look === "wording_changed") {
    if (!isForNowWords(entry)) return "words_unanswered";
    return entry.decided_by === "reviewer" ? "words_against_theirs" : "words_answered";
  }
  if (entry.needs_look === "opened_again") return "opened_again";
  if (entry.needs_look === null && hasNoValidProof({ entry })) return "no_valid_proof";
  // An answer the page does not know: it says so in its own words, and counts
  // as one that is not met.
  return BY_STATUS[entry.status] ?? "not_met";
}

// The sentence under the requirement, without the page's words before it.
// Nothing where the page says how it stands in its own words alone, and nothing
// where the api keeps it from this person.
export function reasonShown(row: Row, mode: AnswerMode): string | null {
  const { entry } = row;
  if (entry === null) return null;
  switch (standingOf(row)) {
    case "no_valid_proof":
      return null;
    case "opened_again":
    case "words_against_theirs":
      // Where nobody can choose between the two any more, the answer's own.
      return mode === "kept" ? answerReason(entry) : tenderosReason(entry);
    default:
      return answerReason(entry);
  }
}

// Its words changed after it was answered, or TenderOS has answered differently
// since a person did.
export const isAgain = ({ entry }: Row) =>
  entry?.needs_look === "wording_changed" || entry?.needs_look === "opened_again";

// Somebody has to act on it. One that is not checked counts: nobody else will
// have it checked.
export const needsPerson = ({ entry }: Row) => entry === null || entry.needs_look !== null;

// The same, for somebody who answers them: their own, and those that wait for a
// colleague because the answer is closed to them (closedAnswers.ts). Nobody is
// sent to one of the others, and no count that says "you" has one.
export const needsMe = (row: Row) => needsPerson(row) && !isClosed(row.entry);
export const waitsForOthers = (row: Row) => needsPerson(row) && isClosed(row.entry);

export const blocksSignOff = ({ one, entry }: Row) =>
  entry === null ? one.mandatory : entry.blocks.length > 0;

export const hasNoValidProof = ({ entry }: Pick<Row, "entry">) =>
  entry?.blocks.includes("compliant_decision_without_valid_evidence") === true;

// Met, with proof that counts, and nobody has to look at it.
const isMetNow = (row: Row) =>
  row.entry?.status === "fully_compliant" && !needsPerson(row) && !blocksSignOff(row);

// ------------------------------------------------------------ the page's view

// What the page is to this person now. "kept": the bid is closed or signed off,
// or every answer is about to be checked again. Its list can only be read, so
// nothing in it asks for anybody.
export type AnswerMode = "change" | "look" | "kept";

// On a list that is kept, what is left of an answer is whether it is met.
export const isMetIn = (row: Row, mode: AnswerMode) =>
  mode === "kept"
    ? row.entry?.status === "fully_compliant" && !hasNoValidProof(row)
    : isMetNow(row);

// The row that stands open as the page opens: the first that needs somebody, else the
// first that blocks the sign-off, else the first. Somebody who answers them is brought
// to one that is closed to them only when nothing of their own is left.
export function firstToOpen<R extends Row>(rows: readonly R[], mode: AnswerMode): R | undefined {
  if (mode === "kept") return rows[0];
  const own = mode === "change" ? rows.filter(({ entry }) => !isClosed(entry)) : rows;
  const asks = (some: readonly R[]) => some.find(needsPerson) ?? some.find(blocksSignOff);
  return asks(own) ?? asks(rows) ?? own[0] ?? rows[0];
}

// ------------------------------------------------------------ the chips

export type AnswerChip = "all" | "need" | "blocks" | "met";

export function matchesChip(chip: AnswerChip, row: Row, mode: AnswerMode): boolean {
  switch (chip) {
    case "all":
      return true;
    case "need":
      return mode === "change" ? needsMe(row) : mode === "look" && needsPerson(row);
    case "blocks":
      return mode !== "kept" && blocksSignOff(row);
    case "met":
      return isMetIn(row, mode);
  }
}

export type ChipCounts = Readonly<Record<AnswerChip, number>>;

export function chipCounts(rows: readonly AnswerRow[], mode: AnswerMode): ChipCounts {
  const count = (chip: AnswerChip) => rows.filter((row) => matchesChip(chip, row, mode)).length;
  return { all: rows.length, need: count("need"), blocks: count("blocks"), met: count("met") };
}

// While something is typed each chip counts what is found under it, and one with
// nothing found stays: where there is none is an answer too.
export function chipsOf(
  rows: readonly AnswerRow[],
  mode: AnswerMode,
  found: readonly AnswerRow[] = rows,
): { value: AnswerChip; label: string; count: number }[] {
  const own = chipCounts(rows, mode);
  const counts = chipCounts(found, mode);
  const chips: { value: AnswerChip; label: string }[] = [
    { value: "all", label: "All" },
    { value: "need", label: mode === "look" ? "Need a person" : "Need you" },
    { value: "blocks", label: "Block the sign-off" },
    { value: "met", label: "Met" },
  ];
  return chips
    .filter(({ value }) => value === "all" || own[value] !== 0)
    .map((chip) => ({ ...chip, count: counts[chip.value] }));
}
