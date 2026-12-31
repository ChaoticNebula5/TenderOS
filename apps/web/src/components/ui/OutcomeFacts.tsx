import type { ReactNode } from "react";
import type { OutcomeWords } from "../../gates/outcomeWords";
import { Notice } from "./Notice";
import "./Outcome.css";

// What stands under a decided review's sentence, in this order: who decided it,
// or why the person's own decision did not count; what happens now; the note
// that sent it back; the note the person had not sent.
//
// Its own file because the sentence over it has two shapes. Outcome.tsx takes
// the place of a review, and the sentence is its <h2>. A page that stays after
// its review (requirementList/ReqsNow.tsx) has it as its own <h1>.

interface OutcomeFactsProps {
  // From gates/outcomeWords.ts.
  words: Pick<OutcomeWords, "by" | "note">;
  // Why their own decision did not count. It says who decided, so nothing else
  // does.
  late?: string | null;
  // The note they had written for it.
  unsentNote?: string | null;
  // What happens now.
  children?: ReactNode;
}

export function OutcomeFacts({
  words: { by, note },
  late = null,
  unsentNote = null,
  children,
}: OutcomeFactsProps) {
  return (
    <>
      {late !== null ? (
        <Notice variant="warning" alert>
          {late}
        </Notice>
      ) : (
        by !== null && <p className="outcome__by">{by}</p>
      )}
      {children}
      {note !== null && (
        <p className="outcome__note">
          {/* The space is in the label: the line keeps its white space, and a
              page can put the label on a line of its own. */}
          {note.label !== null && <b>{note.label} </b>}
          {note.text}
        </p>
      )}
      {unsentNote !== null && (
        <p className="outcome__note">
          <b>{"Your note was not sent: "}</b>
          {unsentNote}
        </p>
      )}
    </>
  );
}
