import type { ReactNode } from "react";
import type { GateResponse } from "../api/client";
import { OutcomeFacts } from "../components/ui/OutcomeFacts";
import { closedWhileWriting, endWords } from "./decisionWords";
import { outcomeWords } from "./outcomeWords";
import { useGateDecision } from "./useGateDecision";

// The facts of a decided review, joined to what this person was doing on it:
// they had pressed and somebody else was first, or they were still writing a
// note. The other half of GateReviewBar.tsx, for a page that stays after its
// review; the page keys it by the review.
//
// `children` is what happens now, in the page's own words.

interface GateOutcomeProps {
  gate: GateResponse;
  // The page says who decided in its own sentence.
  hideBy?: boolean;
  children?: ReactNode;
}

const nothing = () => {};

export function GateOutcome({ gate, hideBy = false, children }: GateOutcomeProps) {
  const { held, myId, draft } = useGateDecision(gate, nothing, nothing);
  const words = outcomeWords(gate, myId);
  if (words === null) return null;
  const end = held?.end ?? null;
  // The note of a decision that was sent, or one that never was. A decision that
  // counted has nothing left unsent, unless it was recorded with another note.
  const counted = held !== null && (end === null || (end.kind === "saved" && !end.noteLeftOut));
  const written = (held?.body.notes ?? draft).trim();
  const unsent = counted || written === "" ? null : written;
  const late =
    end !== null ? endWords(end) : unsent !== null ? closedWhileWriting(gate, myId) : null;
  return (
    <OutcomeFacts
      words={{ by: hideBy ? null : words.by, note: words.note }}
      late={late}
      unsentNote={unsent}
    >
      {children}
    </OutcomeFacts>
  );
}
