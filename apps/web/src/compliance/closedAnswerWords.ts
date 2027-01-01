import type { ComplianceResponse, MoneyPaperRead, RolePermissionsResponse } from "../api/client";
import { whoMay } from "../bid/bidWords";
import type { RowAct } from "./answerButtons";
import { isMetIn, needsPerson, standingOf } from "./answers";
import type { AnswerMode, AnswerRow } from "./answers";
import { isForNowWords, isMine, itOrThem, named, whose } from "./answerWords";
import type { Reader } from "./answerWords";
import { howManyPapers, isClosed, papersInEffect, papersOfLatest } from "./closedAnswers";

// What is read in place of an answer's reason when a money paper closes it to
// whoever is reading (closedAnswers.ts), and who can do what they cannot. rowWords.ts
// puts the first under the requirement, and the title, the list and "Confirm all"
// say of several answers what is said here of one.
//
// Three things are kept to:
// - it says what happened, that TenderOS read the papers, and not that the answer
//   is about them: some answers beside them are not about money at all;
// - of a person's reason nobody knows whether it speaks of them, so it may;
// - to read a money paper and to answer are two lists of roles. Both come from the
//   api's own role table, and without it the sentence that names them is left out.

type Roles = readonly RolePermissionsResponse[] | null;
type Entry = ComplianceResponse;

const namesOf = (papers: readonly MoneyPaperRead[]) => named(papers.map(({ name }) => name));

// ------------------------------------------------------------ in place of a reason

// Of the answer in effect.
export function closedReason(entry: Entry, reader: Reader): string {
  const papers = papersInEffect(entry);
  if (entry.decided_by === "reviewer") {
    const reason = `${whose(entry.last_decision, reader)} reason`;
    return `${reason} may mention ${namesOf(papers)}, which your role cannot open.`;
  }
  const cited = papers.filter((paper) => paper.cited);
  return cited.length > 0
    ? `This answer rests on ${namesOf(cited)}, which your role cannot open.`
    : `TenderOS read ${namesOf(papers)} for this answer, and your role cannot open ${itOrThem(papers.length)}.`;
}

// After what TenderOS says beside a person's answer, or says now.
export function closedLatest(entry: Entry): string {
  const papers = papersOfLatest(entry);
  return `It read ${namesOf(papers)} for that, and your role cannot open ${itOrThem(papers.length)}.`;
}

// The same where no sentence of TenderOS's answer stands before it.
export function closedOwn(entry: Entry): string {
  const papers = papersOfLatest(entry);
  return `TenderOS read ${namesOf(papers)} for its own answer, and your role cannot open ${itOrThem(papers.length)}.`;
}

export const CLOSED_QUESTION =
  "There is a question for the client. It is closed for the same reason.";

// The page says in its own words why TenderOS's answer is what it is, because its
// stored reason says something else. Everybody reads the same then, and nothing is
// missing from a closed one.
export const isInOwnWords = (row: AnswerRow): boolean =>
  row.entry?.automated_lowered_because != null ||
  (row.entry?.decided_by === "analysis" && standingOf(row) === "no_valid_proof");

// A reason that others read on this row is not there.
function isReasonMissing(row: AnswerRow): boolean {
  const entry = row.entry!;
  const isOwn = isInOwnWords(row);
  if (entry.decided_by === "analysis") return entry.answer_closed && !isOwn;
  return entry.answer_closed || (entry.latest_closed && !isOwn && isForNowWords(entry));
}

// ------------------------------------------------------------ who can instead

// "A bid manager, an approver or an admin."
export const whoAnswers = (roles: Roles) =>
  whoMay(roles, "approve_compliance", "view_money_papers");

const inside = (who: string) => who.charAt(0).toLowerCase() + who.slice(1);

export interface InsteadFacts {
  roles: Roles;
  reader: Reader;
  // What the row offers them (answerButtons.ts). Of two answers they can read one,
  // and then can still keep that one or take it.
  offered: readonly RowAct[];
}

// Under what stands in place of the reason. Null for an answer they can read.
export function whoInstead(
  row: AnswerRow,
  mode: AnswerMode,
  { roles, reader, offered }: InsteadFacts,
): string | null {
  const { entry } = row;
  if (entry === null || !isClosed(entry)) return null;
  const answers = whoAnswers(roles);
  const can = (words: string) => (answers === null ? words : `${words} ${answers} can.`);

  if (mode === "change" && needsPerson(row)) {
    const both = `Anything else takes somebody who can read both${answers === null ? "" : `: ${inside(answers)}`}.`;
    if (offered.includes("keep")) {
      const which = isMine(entry.last_decision, reader) ? "your" : "this";
      return `You can keep ${which} answer. ${both}`;
    }
    if (offered.includes("take")) return `You can take TenderOS's answer. ${both}`;
    return can("Somebody else has to answer this one.");
  }
  // Met, and nobody has said yes to it.
  if (mode === "change" && isMetIn(row, mode) && !entry.human_approved) {
    return can("Somebody else has to confirm this one.");
  }
  const reads = whoMay(roles, "view_money_papers");
  return reads === null || !isReasonMissing(row) ? null : `${reads} can read why.`;
}

// On the Bid page, of the one answer to start with: "TenderOS read Audited accounts
// 2025-26 for it, and your role cannot open it."
export const closedToStart = ({ money_papers: papers }: Entry): string =>
  `TenderOS read ${namesOf(papers)} for it, and your role cannot open ${itOrThem(papers.length)}.`;

// After it: " A bid manager, an approver or an admin can answer it."
export function whoCan(roles: Roles, what: "answer" | "change"): string {
  const who = whoAnswers(roles);
  return who === null ? "" : ` ${who} can ${what} it.`;
}

// For somebody who can read it: why a colleague who answers others has left it.
export function whoCannot(row: AnswerRow, mode: AnswerMode, roles: Roles): string | null {
  const { entry } = row;
  if (entry === null || mode === "kept" || isClosed(entry) || entry.human_approved) return null;
  const papers = entry.money_papers;
  if (papers.length === 0 || roles === null) return null;
  const who = whoMay(
    roles.filter(
      ({ actions }) =>
        actions.includes("approve_compliance") && !actions.includes("view_money_papers"),
    ),
  );
  if (who === null) return null;
  return `TenderOS read ${namesOf(papers)} for this answer. ${who} cannot open ${itOrThem(papers.length)}, and so cannot confirm this.`;
}

// ------------------------------------------------------------ several answers

// Why they wait, without its full stop: "TenderOS read papers for them that your role
// cannot open".
export function readForThem(rows: readonly AnswerRow[]): string {
  const papers = howManyPapers(rows.flatMap(({ entry }) => (entry === null ? [] : [entry])));
  return `TenderOS read ${papers === 1 ? "a paper" : "papers"} for ${itOrThem(rows.length)} that your role cannot open`;
}
