import { useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router-dom";
import type { BidListItemResponse } from "../api/client";
import { Button } from "../components/ui/Button";
import { Confirm } from "../components/ui/Confirm";
import { Notice } from "../components/ui/Notice";
import { useAnnounce } from "../shell/announce";
import { arriving } from "./arrival";
import { closeBid, runNow, sameRun } from "./closeBid";
import {
  ASKED_AGAIN,
  FINISHED_TITLE,
  FINISHED_WORDS,
  SENT_IT_IN,
  WITHDRAW,
  closeFailed,
  endQuestion,
} from "./closeWords";
import type { Ending } from "./closeWords";
import { tooSoon } from "./tooSoon";

// "Finished with this bid?", the last part of Edit details, on an open bid:
// the bid was sent in outside TenderOS, or the team steps back from it. Both
// end on the Bid page, which says how the bid stands.
//
// Withdrawing always asks first. "We already sent it in" is one press, unless
// it takes something with it: a run that is going, or changes in the form
// above that are not saved. closeBid.ts does it, and stops when the bid is not
// as this page last read it. That is a new question, about the bid as it is
// now: it says why, takes the focus to its safe button, is read out, and the
// second press of a double click does not answer it.

interface FinishBidProps {
  // The bid as last read.
  bid: BidListItemResponse;
  // The form above holds changes that this would lose.
  unsaved: boolean;
  // The form is being saved.
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  // The bid as it is now, read on the way.
  onRead: (bid: BidListItemResponse) => void;
}

export function FinishBid({ bid, unsaved, disabled, onBusy, onRead }: FinishBidProps) {
  const navigate = useNavigate();
  const titleId = useId();
  const announce = useAnnounce();
  const [asking, setAsking] = useState<Ending | null>(null);
  // How often the open question was asked again, and when it last was.
  const [again, setAgain] = useState(0);
  const askedAgainAt = useRef<number | null>(null);
  const [doing, setDoing] = useState<Ending | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // The page was left while it worked: the answer then does nothing here.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  async function end(to: Ending) {
    setFailure(null);
    setDoing(to);
    onBusy(true);
    const how = await closeBid(bid, to);
    if (!open.current) return;
    if (how.kind === "done" || how.kind === "moved") {
      // In place of this page. Somebody else may have marked it: the Bid page
      // then says what they marked it, and who.
      navigate(`/tenders/${bid.id}`, { replace: true, state: arriving(null) });
      return;
    }
    // The buttons above work again before the old question goes, so that the
    // new one finds the button to give the focus back to.
    flushSync(() => {
      setDoing(null);
      onBusy(false);
      if (how.latest !== null) onRead(how.latest);
      if (how.kind === "failed") setFailure(closeFailed(how.trouble, how.cancelled, to));
    });
    // A failed try can find that the run moved on as well: the open question
    // says something else then, whatever stopped it.
    const isNew =
      how.kind === "ask_again" ||
      (asking !== null && !how.cancelled && how.latest !== null && !sameRun(how.latest, bid));
    if (!isNew) return;
    flushSync(() => {
      setAsking(to);
      setAgain((times) => times + 1);
    });
    askedAgainAt.current = performance.now();
    announce(ASKED_AGAIN);
  }

  const run = runNow(bid);
  function press(to: Ending) {
    if (tooSoon(askedAgainAt.current)) return;
    setFailure(null);
    if (to !== "withdrawn" && run.kind === "none" && !unsaved) {
      void end(to);
      return;
    }
    if (to !== asking) setAgain(0);
    setAsking(to);
  }

  const question = asking === null ? null : endQuestion(asking, run, unsaved);
  const held = disabled || doing !== null;
  return (
    <section
      className="bid-edit__finish"
      aria-labelledby={titleId}
      // The focus stays on the new question's safe button.
      onMouseDown={(event) => {
        if (tooSoon(askedAgainAt.current)) event.preventDefault();
      }}
    >
      <h2 id={titleId}>{FINISHED_TITLE}</h2>
      <p className="bid-edit__finish-words">{FINISHED_WORDS}</p>
      <div className="bid-edit__buttons">
        <Button
          busy={doing === "submitted" && asking === null}
          busyLabel={endQuestion("submitted", run, unsaved).busy}
          disabled={held}
          onClick={() => press("submitted")}
        >
          {SENT_IT_IN}
        </Button>
        <Button disabled={held} onClick={() => press("withdrawn")}>
          {WITHDRAW}
        </Button>
      </div>
      {question !== null && asking !== null && (
        <Confirm
          key={`${asking} ${again}`}
          why={again > 0 ? ASKED_AGAIN : undefined}
          question={question.question}
          confirmLabel={question.confirm}
          busyLabel={question.busy}
          keepLabel={question.keep}
          tone={asking === "withdrawn" ? "alarm" : "neutral"}
          busy={doing !== null}
          error={failure}
          onConfirm={() => {
            if (!tooSoon(askedAgainAt.current)) void end(asking);
          }}
          onKeep={() => {
            if (tooSoon(askedAgainAt.current)) return;
            setAsking(null);
            setAgain(0);
            setFailure(null);
          }}
        >
          {question.consequence}
        </Confirm>
      )}
      {failure !== null && asking === null && (
        <Notice variant="failed" alert>
          {failure}
        </Notice>
      )}
    </section>
  );
}
