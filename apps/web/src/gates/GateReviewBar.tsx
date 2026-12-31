import { useEffect, useRef, useState } from "react";
import type { ComponentProps } from "react";
import type { GateResponse } from "../api/client";
import { ReviewBar } from "../components/ui/ReviewBar";
import { holdPointer } from "../hooks/holdPointer";
import { endWords } from "./decisionWords";
import type { DecisionBody } from "./settleDecision";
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
  // What the person asked to have done with the finishing, before it. Null: done,
  // or nothing was asked, and the review is finished. Words: it did not go
  // through as asked, so nothing is finished, and these say why.
  beforeFinish?: () => Promise<string | null>;
  // The review as the server now has it, when it is no longer open.
  onDecided: (updated: GateResponse) => void;
  // The server says this person may not decide it: what the page knows of their
  // role is old.
  onRefused: () => void;
}

export function GateReviewBar({
  gate,
  beforeFinish,
  onAsk,
  onDecided,
  onRefused,
  ...bar
}: GateReviewBarProps) {
  const { held, myId, decide, checkAgain, draft, keepDraft } = useGateDecision(
    gate,
    (updated) => {
      // The bar goes, and the page is under the hand.
      holdPointer();
      onDecided(updated);
    },
    // The page shows what came of it, so there is nothing to add here.
    () => {},
  );
  const end = held?.end ?? null;
  const notAllowed = end?.kind === "not-allowed";

  // What comes before the finishing: on its way, or what stopped it. Null: there
  // is none, or it is done.
  const [first, setFirst] = useState<{ stopped: string | null } | null>(null);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  async function send(body: DecisionBody) {
    if (body.decision === "approve" && beforeFinish !== undefined) {
      setFirst({ stopped: null });
      const stopped = await beforeFinish();
      // They have left the page, or somebody else has decided it meanwhile.
      if (!here.current) return;
      if (stopped !== null) {
        setFirst({ stopped });
        return;
      }
    }
    setFirst(null);
    decide(body);
  }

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
      sent={first === null ? (held?.body ?? null) : { decision: "approve" }}
      saving={first === null ? held !== null && end === null : first.stopped === null}
      error={first !== null ? first.stopped : end === null ? null : endWords(end)}
      onCheckAgain={first === null && end?.kind === "unknown" ? checkAgain : undefined}
      checking={held?.checking}
      draft={draft}
      onDraft={keepDraft}
      onAsk={(decision) => {
        // What stopped the last one was said, and the question starts afresh.
        setFirst(null);
        onAsk?.(decision);
      }}
      onDecide={(body) => void send(body)}
    />
  );
}
