import type { ComplianceResponse, MoneyPaperRead } from "../api/client";
import type { RowAct } from "./answerButtons";

// An answer that TenderOS, or a person, wrote after reading a money paper is
// closed to everybody whose role cannot open that paper: they are not shown why it
// is so, and cannot confirm it, change it or take it (domain/services/
// closed_answers.py). Which of an answer's two sides are closed to whoever reads
// it is the api's to say, and nothing here works it out.
//
// This file says what follows from the two flags: what the api would refuse, and
// which papers are behind it. closedAnswerWords.ts says it in words, and
// answers.ts puts such an answer with those that wait for somebody else.

type Closed = Pick<ComplianceResponse, "answer_closed" | "latest_closed">;

// Either side. To choose between two answers takes both, so one that needs a person
// waits for somebody else already when one of them is closed.
export const isClosed = (entry: Closed | null): boolean =>
  entry !== null && (entry.answer_closed || entry.latest_closed);

// As the api refuses: a yes is about the answer in effect, taking TenderOS's is
// about its latest, and a change is about both.
export function mayDo(act: RowAct, entry: Closed): boolean {
  switch (act) {
    case "keep":
      return !entry.answer_closed;
    case "take":
      return !entry.latest_closed;
    case "change":
      return !isClosed(entry);
    case "check":
    case "proof":
      return true;
  }
}

type Papers = Pick<ComplianceResponse, "money_papers">;

export const papersInEffect = ({ money_papers }: Papers): MoneyPaperRead[] =>
  money_papers.filter((paper) => paper.in_effect);

export const papersOfLatest = ({ money_papers }: Papers): MoneyPaperRead[] =>
  money_papers.filter((paper) => paper.read_for_latest);

// How many papers are behind several answers. One can be behind more than one.
export const howManyPapers = (entries: readonly Papers[]): number =>
  new Set(entries.flatMap(({ money_papers }) => money_papers.map((one) => one.document_id))).size;
