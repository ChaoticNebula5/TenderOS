import { useEffect, useRef } from "react";
import type { ComponentProps } from "react";
import type { GateResponse } from "../api/client";
import { ReviewBar } from "../components/ui/ReviewBar";
import { endWords } from "./decisionWords";
import { useGateDecision } from "./useGateDecision";

// A review's bar joined to the decision that is made in it: what was sent, why
// it did not go through, "Check again" when nobody can say, and the note as it
// was last written. ReviewBar.tsx only draws, and the store
// (useDecisionStore.ts) only sends, so each page with a review would otherwise
// write this join again.
//
// The page draws it while the review is open, keyed by the review, and
// GateOutcome.tsx once it is decided.

type Given =
  | "canDecide"
  | "allowed"
  | "deciders"
  | "myId"
  | "sent"
  | "saving"
  | "error"
  | "onCheckAgain"
  | "checking"
  | "draft"
  | "onDraft"
  | "onDecide";

interface GateReviewBarProps extends Omit<ComponentProps<typeof ReviewBar>, Given> {
  gate: GateResponse;
  // The review as the server now has it, when it is no longer open.
  onDecided: (updated: GateResponse) => void;
  // The server says this person may not decide it: what the page knows of their
  // role is old.
  onRefused: () => void;
}

export function GateReviewBar({ gate, onDecided, onRefused, ...bar }: GateReviewBarProps) {
  const { held, myId, decide, checkAgain, draft, keepDraft } = useGateDecision(
    gate,
    onDecided,
    // The page shows what came of it, so there is nothing to add here.
    () => {},
  );
  const end = held?.end ?? null;
  const notAllowed = end?.kind === "not-allowed";

  const told = useRef(onRefused);
  useEffect(() => {
    told.current = onRefused;
  });
  useEffect(() => {
    if (notAllowed) told.current();
  }, [notAllowed]);

  return (
    <ReviewBar
      {...bar}
      canDecide={gate.can_decide === true && !notAllowed}
      allowed={gate.allowed_decisions}
      deciders={notAllowed && end.deciders.length > 0 ? end.deciders : (gate.deciders ?? [])}
      myId={myId}
      sent={held?.body ?? null}
      saving={held !== null && end === null}
      error={end === null ? null : endWords(end)}
      onCheckAgain={end?.kind === "unknown" ? checkAgain : undefined}
      checking={held?.checking}
      draft={draft}
      onDraft={keepDraft}
      onDecide={decide}
    />
  );
}
