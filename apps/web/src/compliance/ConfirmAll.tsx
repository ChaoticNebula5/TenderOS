import { Button } from "../components/ui/Button";
import { Question } from "../documents/page/Question";
import { RowSays } from "../requirementList/RowSays";
import type { AnswerRow } from "./answers";
import { confirmable } from "./confirmMany";
import { allWords, askWords, besideThem } from "./confirmWords";
import { CONFIRM_ALL_ID } from "./useConfirmAll";
import type { ConfirmAllWork } from "./useConfirmAll";
import "./ConfirmAll.css";

// Under the heading of the met answers: the button that confirms all that nobody
// has confirmed and this person can, its question in the button's place, and what
// was left out. One press opens the question, and only its answer sends
// (useConfirmAll.ts).

interface ConfirmAllProps {
  bidId: string;
  work: ConfirmAllWork;
  // Every row, those a chip has taken off the page too.
  every: readonly AnswerRow[];
  // Another change is on its way.
  held: boolean;
}

export function ConfirmAll({ bidId, work, every, held }: ConfirmAllProps) {
  const { asked, sending, left } = work;
  const count = confirmable(every).length;
  const beside = besideThem(every);
  if (asked !== null) {
    const words = askWords(asked, beside);
    return (
      <div className="confirm-all__question">
        <Question
          title={words.question}
          says={words.says}
          busy={sending !== null}
          onLeave={work.leave}
          buttons={
            <>
              <Button data-first="" disabled={sending !== null} onClick={work.leave}>
                Not yet
              </Button>
              <Button
                variant="primary"
                busy={sending !== null}
                busyLabel={`Confirming ${sending}...`}
                disabled={held}
                onClick={work.confirm}
              >
                {words.yes}
              </Button>
            </>
          }
        />
      </div>
    );
  }
  // One alone is confirmed in its own row.
  const isThere = count > 1;
  if (!isThere && left === null) return null;
  return (
    <div className="confirm-all">
      {/* That one was left out is what came of it, and no failure. */}
      {left !== null &&
        (left.failed ? (
          <RowSays trouble={left} bidId={bidId} />
        ) : (
          <p className="requirement__says">{left.words}</p>
        ))}
      {isThere && (
        <Button id={CONFIRM_ALL_ID} disabled={held || sending !== null} onClick={work.ask}>
          {allWords(count, beside)}
        </Button>
      )}
    </div>
  );
}
