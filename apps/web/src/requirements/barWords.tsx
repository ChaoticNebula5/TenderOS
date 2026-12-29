import type { ReactNode } from "react";
import { countWord } from "../home/homeWords";
import { stillNeed } from "./titleWords";
import type { Counts } from "./titleWords";

// What the review's bar says on this page: what is left, and what each of its
// three questions leads to. ReviewBar.tsx asks them.
//
// Every number is counted from the rows on the page, so the bar cannot say
// another one than the title, the chip or the list.

export const REVIEW = "requirements review";

export const barSays = ({ live, look }: Counts): ReactNode => (
  <b>
    {live === 0 ? "The list is empty." : look > 0 ? stillNeed(look) : "Nothing is left to look at."}
  </b>
);

// "What you wrote for EXP-002 is not saved."
const unsavedWords = (codes: readonly string[]): string | null =>
  codes.length === 0
    ? null
    : codes.length === 1
      ? `What you wrote for ${codes[0]} is not saved.`
      : `What you wrote for ${countWord(codes.length)} requirements is not saved.`;

export function finishConsequence(
  { live, look, marked }: Counts,
  // `redo`: the sign-off sent the bid back here. `unsaved`: the codes of the
  // rows with words that were typed and not saved.
  { redo, unsaved }: { redo: boolean; unsaved: readonly string[] },
): ReactNode {
  const these = live === 1 ? "this one" : `these ${countWord(live)}`;
  const then =
    live === 0
      ? "The list is empty, so there is nothing to check compliance against."
      : `TenderOS checks compliance against ${these}${redo ? " and proposes a team again" : ""}. You can still change one later. If you change what it says, its answer is asked again.`;
  const blocks =
    marked === 0
      ? null
      : marked === look
        ? `${marked === 1 ? "It blocks" : "They block"} the sign-off until somebody has looked.`
        : `${stillNeed(marked).split(" ")[0]} of them ${marked === 1 ? "blocks" : "block"} the sign-off until somebody has looked.`;
  return (
    <>
      {look > 0 && (
        <>
          <b>{stillNeed(look)}</b>{" "}
          {look === 1 ? "It is taken as it stands." : "They are taken as they stand."}{" "}
          {blocks !== null && `${blocks} `}
        </>
      )}
      {then}
      {unsaved.length > 0 && (
        <>
          {" "}
          <b>{unsavedWords(unsaved)}</b>
        </>
      )}
    </>
  );
}

export const SEND_BACK = {
  question: "Send it back for another reading?",
  consequence:
    "TenderOS reads the documents this run has read again with your note, and this review opens again. What you changed or set aside stays.",
} as const;
