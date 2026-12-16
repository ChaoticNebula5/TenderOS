import { useContext, useEffect, useLayoutEffect, useRef } from "react";
import { useParams } from "react-router-dom";
import type { GateResponse } from "../api/client";
import { DecisionStoreContext, useDecisionStore } from "./useDecisionStore";
import type { Held } from "./useDecisionStore";
import type { DecisionBody } from "./settleDecision";

// What a panel needs to decide one review. The sending itself is the store's,
// so it goes on when the panel does not, and a panel that comes back finds it.
// The caller keys the panel by the review: one panel never changes review.

interface GateDecision {
  // The decision being saved, or how the last one ended. Null: neither.
  held: Held | null;
  myId: string | null;
  decide: (body: DecisionBody) => void;
  checkAgain: () => void;
  // The note as it was last written, by this panel or the one before it.
  draft: string;
  keepDraft: (note: string) => void;
}

export function useGateDecision(
  gate: GateResponse,
  // The review as the server now has it, when it is no longer open.
  onDecided: (updated: GateResponse) => void,
  // It was recorded as sent, so nothing of it is left to show.
  onSaved: () => void,
): GateDecision {
  const own = useDecisionStore();
  const store = useContext(DecisionStoreContext) ?? own;
  const { tenderId } = useParams();
  const gateId = gate.gate_id;
  const held = store.held.get(gateId) ?? null;
  const end = held?.end ?? null;

  // A layout effect, so the panel that takes this one's place says so in the
  // same commit (useDecisionStore.ts).
  const { show, takeEnd, forget } = store;
  useLayoutEffect(() => show(gateId), [show, gateId]);

  const callbacks = useRef({ onDecided, onSaved });
  useLayoutEffect(() => {
    callbacks.current = { onDecided, onSaved };
  });
  useEffect(() => {
    if (end === null || !takeEnd(end)) return;
    if (end.kind === "saved" && !end.noteLeftOut) {
      forget(gateId);
      callbacks.current.onSaved();
    }
    if (end.decided !== null) callbacks.current.onDecided(end.decided);
  }, [end, takeEnd, forget, gateId]);

  return {
    held,
    myId: store.myId,
    decide: (body) => store.decide(gate, tenderId, body),
    checkAgain: () => store.checkAgain(gateId),
    draft: store.draftOf(gateId),
    keepDraft: (note) => store.keepDraft(gateId, note),
  };
}
