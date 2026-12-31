import { Pill } from "../components/ui/Pill";
import type { Run } from "../requirementList/find";
import { FoundWords } from "../requirementList/FoundWords";
import { ListRow } from "../requirementList/ListRow";
import type { ListRowProps } from "../requirementList/ListRow";
import type { AnswerState, RowSentence } from "./rowWords";
import { shortSay } from "./shortSay";

// One requirement with its answer: a button with what they ask, how it stands,
// why, and where it is from, and under it, while it is open, AnswerOpen.tsx. It
// draws what rowWords.ts says, and decides only how much of a long reason a
// closed row shows.

interface AnswerRowProps extends Omit<ListRowProps, "looks" | "head"> {
  words: string;
  state: AnswerState;
  sentence: RowSentence;
  meta: string;
  // Not met: its sentence is the news of the row, and large.
  isNews: boolean;
  // TenderOS is checking it now.
  isChecking: boolean;
  // Something was typed here and is not saved.
  unsaved: boolean;
  // What a search found, in the requirement and in the reason.
  found?: { words: readonly Run[]; reason: readonly Run[] };
}

const NOTHING_FOUND = { words: [], reason: [] };

export function AnswerRow({
  words,
  state,
  sentence,
  meta,
  isNews,
  isChecking,
  unsaved,
  found = NOTHING_FOUND,
  open,
  children,
  ...row
}: AnswerRowProps) {
  const { before } = sentence;
  const reason = reasonOf(sentence.reason, found.reason, open);
  return (
    <ListRow
      {...row}
      open={open}
      looks={["answer", isNews && "answer--news", isNews && "requirement--strong"]}
      head={
        <>
          <span className="answer__head">
            <span className="requirement__text">
              <FoundWords words={words} found={found.words} />
            </span>{" "}
            <span className="requirement__state">
              {unsaved ? (
                <Pill tone="slate">Not saved</Pill>
              ) : isChecking ? (
                <Pill tone="slate" working>
                  Checking
                </Pill>
              ) : state.tone === null ? (
                state.words
              ) : (
                <Pill tone={state.tone}>{state.words}</Pill>
              )}
            </span>
          </span>{" "}
          {(before !== "" || reason !== null) && (
            <span className="answer__says">
              {before}
              {before !== "" && reason !== null && " "}
              {reason !== null && <FoundWords words={reason.words} found={reason.found} />}
            </span>
          )}{" "}
          <span className="requirement__meta">{meta}</span>
        </>
      }
    >
      {children}
    </ListRow>
  );
}

// A closed row has the start of a long reason (shortSay.ts). A word the search
// found in it is never what is left out: the whole reason is there then.
function reasonOf(reason: string | null, found: readonly Run[], open: boolean) {
  if (reason === null) return null;
  const whole = { words: reason, found };
  if (open) return whole;
  const words = shortSay(reason);
  if (found.length === 0) return { words, found };
  const start = words.replace(/\.{3}$/, "");
  const isAllThere = reason.startsWith(start) && found.every(({ end }) => end <= start.length);
  return isAllThere ? { words, found } : whole;
}
