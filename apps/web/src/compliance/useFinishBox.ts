import { useLayoutEffect, useRef, useState } from "react";
import type { FinishBox } from "../components/ui/ReviewBar";
import type { AnswerRow } from "./answers";
import { confirmable, hasConfirmed, leftOverWords, stillAsked } from "./confirmMany";
import type { Asked } from "./confirmMany";
import { boxWords } from "./confirmWords";
import type { ConfirmAllWork } from "./useConfirmAll";

// "Confirm the 34 met ones too." in the question that finishes the review
// (ReviewBar.tsx draws it, and GateReviewBar.tsx waits for it before it finishes).
//
// It is never ticked for the person. Which answers it means is fixed as the
// question opens, as in the list. When one of them is left out nothing is
// finished: the person asked for 34 and got 33, and should know before it is over.

interface FinishBoxFacts {
  every: readonly AnswerRow[];
  // Another change is on its way when it gives nothing back.
  send: ConfirmAllWork["send"];
  isSending: boolean;
}

export interface FinishBoxWork {
  // Null: there is nothing to confirm with it.
  box: FinishBox | null;
  // The question has been opened.
  open: () => void;
  // Null: go on and finish. Words: why it is not finished.
  beforeFinish: () => Promise<string | null>;
}

const NOT_FINISHED = "The review is not finished yet.";
const ANOTHER = "Another change is still being saved.";

export function useFinishBox({ every, send, isSending }: FinishBoxFacts): FinishBoxWork {
  const [set, setSet] = useState<{ asked: readonly Asked[]; ticked: boolean } | null>(null);
  const now = useRef(every);
  useLayoutEffect(() => {
    now.current = every;
  });
  const open = () => setSet({ asked: confirmable(now.current), ticked: false });

  // While they are on their way each one that is written leaves this list.
  const asked = set === null || isSending ? (set?.asked ?? []) : stillAsked(set.asked, every);
  // One alone is confirmed in its own row.
  const isThere = set !== null && set.asked.length > 1 && asked.length > 0;

  return {
    box: isThere
      ? {
          words: boxWords(asked, hasConfirmed(every)),
          ticked: set.ticked,
          onTick: (ticked) => setSet({ ...set, ticked }),
        }
      : null,
    open,
    beforeFinish: async () => {
      if (!isThere || !set.ticked) return null;
      const came = await send(asked);
      if (came === null) return `${ANOTHER} ${NOT_FINISHED}`;
      const left = leftOverWords(came);
      if (left === null) return null;
      // One more press finishes without them.
      open();
      return `${left} ${NOT_FINISHED}`;
    },
  };
}
