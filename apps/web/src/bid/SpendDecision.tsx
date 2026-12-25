import { useState } from "react";
import type { GateResponse } from "../api/client";
import { Button } from "../components/ui/Button";
import { Confirm } from "../components/ui/Confirm";
import { Notice } from "../components/ui/Notice";
import { endWords } from "../gates/decisionWords";
import { useGateDecision } from "../gates/useGateDecision";
import { CHECK_AGAIN, STOP_QUESTION } from "./bidWords";

// The spend cap's decision, the one review decided on the Bid page: "Approve
// and carry on", and "Stop the bid", which asks first because it ends the run.
//
// The sending is the shell's (gates/useGateDecision.ts), as for every other
// review: a decision still being saved goes on when the person leaves the
// page, and the line under the header says how it ended. So this file holds
// no request of its own, only whether the question is open.
//
// Both buttons stay on the page while the question is open, so focus has the
// button to go back to when it closes (components/ui/Confirm.tsx).
//
// The caller keys it by the review, so one instance never changes review.

interface SpendDecisionProps {
  // The open spend cap review, from the reviews read.
  gate: GateResponse;
  approveWords: string;
  stopWords: string;
  // The server has an answer for this review: the page reads again.
  onDecided: () => void;
}

export function SpendDecision({ gate, approveWords, stopWords, onDecided }: SpendDecisionProps) {
  const { held, decide, checkAgain } = useGateDecision(gate, onDecided, onDecided);
  const [asking, setAsking] = useState(false);

  const saving = held !== null && held.end === null ? held.body.decision : null;
  const ended = held?.end ?? null;
  const trouble = ended === null ? null : endWords(ended);
  // How the last try ended belongs to the button that made it.
  const stopped = held?.body.decision === "reject";
  // When nobody can say whether it was saved, the person asks, and the answer
  // closes the review or leaves it open to try again.
  const again = ended?.kind === "unknown" && (
    <Button variant="text" onClick={checkAgain} busy={held?.checking} busyLabel="Checking">
      {CHECK_AGAIN}
    </Button>
  );

  return (
    <>
      <div className="bid-now__buttons">
        <Button
          variant="primary"
          busy={saving === "approve"}
          busyLabel="Approving"
          disabled={saving === "reject"}
          onClick={() => {
            setAsking(false);
            decide({ decision: "approve", notes: null, waive: false });
          }}
        >
          {approveWords}
        </Button>
        <Button variant="secondary" disabled={saving === "approve"} onClick={() => setAsking(true)}>
          {stopWords}
        </Button>
      </div>
      {asking && (
        <Confirm
          question={STOP_QUESTION.question}
          confirmLabel={STOP_QUESTION.confirm}
          busyLabel={STOP_QUESTION.busy}
          keepLabel={STOP_QUESTION.keep}
          busy={saving === "reject"}
          error={stopped ? trouble : null}
          onConfirm={() => decide({ decision: "reject", notes: null, waive: false })}
          onKeep={() => setAsking(false)}
        >
          {STOP_QUESTION.consequence}
        </Confirm>
      )}
      {asking && stopped && again}
      {!asking && trouble !== null && (
        <div className="bid-now__trouble">
          <Notice variant="failed" alert>
            {trouble}
          </Notice>
          {again}
        </div>
      )}
    </>
  );
}
