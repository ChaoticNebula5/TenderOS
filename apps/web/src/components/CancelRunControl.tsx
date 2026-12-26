import { useState } from "react";
import { ApiError, cancelWorkflowRun } from "../api/client";
import { CANCEL_QUESTION, cancelRefused } from "../bid/bidWords";
import { Button } from "./ui/Button";
import { Confirm } from "./ui/Confirm";

// "Cancel this run", on the Bid page while TenderOS works, and on a closed bid
// whose run is still going: a quiet alarm button, and the kit's question
// before anything is cancelled (DESIGN.md,
// "Confirm"). The page shows it only to a role that may cancel a run; the api
// stays the judge, and a refusal is said in the question.
//
// Keyed by the run: each run gets its own question, which starts closed, and
// "Cancel the run" cancels the run it was opened for. A question can never
// outlive the run it was about.
//
// The button stays on the page while the question is open, so focus has it
// to go back to on "Keep it running".

interface CancelRunControlProps {
  runId: string;
  // "Started at 14:19 today.", beside the button; null when the run has no
  // start time yet.
  started: string | null;
  // The run is cancelled, or had ended already: the page reads again, and
  // says when it has.
  onCancelled: () => Promise<void>;
}

export function CancelRunControl(props: CancelRunControlProps) {
  return <CancelRunQuestion key={props.runId} {...props} />;
}

function CancelRunQuestion({ runId, started, onCancelled }: CancelRunControlProps) {
  const [asking, setAsking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);

  async function cancel() {
    setRefused(null);
    setCancelling(true);
    try {
      // This question's own run: the key gives every run its own instance.
      await cancelWorkflowRun(runId);
    } catch (err) {
      setRefused(cancelRefused(err instanceof ApiError ? err.status : null));
      setCancelling(false);
      return;
    }
    // The page's read takes this control away with the run. If that read
    // could not be made the run still shows, and the question closes.
    await onCancelled();
    setCancelling(false);
    setAsking(false);
  }

  return (
    <>
      <p className="bid-now__cancel">
        <Button variant="text-alarm" onClick={() => setAsking(true)}>
          Cancel this run
        </Button>
        {started !== null && <span>{started}</span>}
      </p>
      {asking && (
        <Confirm
          question={CANCEL_QUESTION.question}
          confirmLabel={CANCEL_QUESTION.confirm}
          busyLabel={CANCEL_QUESTION.busy}
          keepLabel={CANCEL_QUESTION.keep}
          busy={cancelling}
          error={refused}
          onConfirm={cancel}
          onKeep={() => {
            setAsking(false);
            setRefused(null);
          }}
        >
          {CANCEL_QUESTION.consequence}
        </Confirm>
      )}
    </>
  );
}
