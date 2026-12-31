import type { ReactNode } from "react";
import type { Rich } from "../bid/wordParts";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import type { CheckEnd } from "../requirementList/checkWords";
import { RichWords } from "../requirementList/RichWords";
import { actId } from "../requirementList/rowIds";
import { RowSays } from "../requirementList/RowSays";
import type { RowTrouble } from "../requirementList/RowSays";
import type { AnswerButton, RowAct } from "./answerButtons";
import { AskTheClient } from "./AskTheClient";

// What is under a row while it is open: what else is known of its answer, the
// two sheets on a narrow window, what the answer means for the sign-off, what to
// ask the client where that is the answer, and what can be done with it. It draws
// what the page, compliance/*Words.ts and answerButtons.ts say, and decides
// nothing.

interface AnswerOpenProps {
  id: string;
  bidId: string;
  // Each a paragraph.
  says: readonly Rich[];
  // A check of it that is going, and what came of the last one.
  checking: Rich | null;
  result: CheckEnd | null;
  // Null beside the list on a wide window.
  sheets: ReactNode;
  consequence: Rich | null;
  question: string | null;
  // Another answer was there than the one that was pressed.
  moved: string | null;
  // What this person typed and cannot save now.
  unsent: string | null;
  buttons: readonly AnswerButton[];
  // The one being sent.
  busy: RowAct | null;
  // Another change is being sent.
  held: boolean;
  onAct: (act: RowAct) => void;
  // Why the last press did not go through.
  trouble: RowTrouble | null;
  // In the place of the buttons.
  form: ReactNode;
}

export function AnswerOpen({
  id,
  bidId,
  says,
  checking,
  result,
  sheets,
  consequence,
  question,
  moved,
  unsent,
  buttons,
  busy,
  held,
  onAct,
  trouble,
  form,
}: AnswerOpenProps) {
  return (
    <>
      {says.map((words, at) => (
        // They stand in one order, and none is ever put between two.
        <p key={at} className="requirement__says">
          <RichWords words={words} />
        </p>
      ))}
      {checking !== null && (
        <p className="requirement__says">
          <RichWords words={checking} />
        </p>
      )}
      {result !== null &&
        (result.failed ? (
          <Notice variant="failed">{result.words}</Notice>
        ) : (
          <p className="requirement__says">{result.words}</p>
        ))}
      {sheets}
      {consequence !== null && (
        <p className="requirement__says">
          <RichWords words={consequence} />
        </p>
      )}
      {question !== null && <AskTheClient question={question} />}
      {unsent !== null && (
        <p className="requirement__unsent">
          <b>What you wrote is not saved:</b> {unsent}
        </p>
      )}
      {/* Focus goes to it, and Tab from there to the buttons to press again. */}
      {moved !== null && (
        <p id={actId(id, "moved")} tabIndex={-1} className="answer__moved">
          {moved}
        </p>
      )}
      {form ??
        (buttons.length > 0 && (
          <div className="requirement__buttons">
            {buttons.map(({ act, words, look }) => (
              <Button
                key={act}
                id={actId(id, act)}
                variant={look}
                busy={busy === act}
                busyLabel="Saving..."
                disabled={held || (busy !== null && busy !== act)}
                onClick={() => onAct(act)}
              >
                {words}
              </Button>
            ))}
          </div>
        ))}
      {form === null && trouble !== null && <RowSays trouble={trouble} bidId={bidId} />}
    </>
  );
}
