import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { currentUserId } from "../api/client";
import type { GateResponse } from "../api/client";
import { AuthContext } from "../auth/authContextValue";
import { checkDecision, hasGone, settleDecision } from "./settleDecision";
import type { DecisionBody, DecisionEnd, Sender } from "./settleDecision";

// The decisions being saved, and those whose ending nobody has seen yet, by
// review. The shell holds one (GateDecisions.tsx), so a decision outlives the
// page it was made on.
//
// A panel that has gone does not mean a person who has left: five screens show
// a review's panel in one place while it is open and in another once it is
// decided, and React builds it again there. So panels say which review they
// show, and only a review that no panel shows has an ending to tell elsewhere.
//
// All of it is one person's. When their session ends, what is still being sent
// stops and the rest is forgotten.

export interface Held {
  gate: GateResponse;
  tenderId: string | undefined;
  body: DecisionBody;
  sender: Sender;
  // The idempotency key. The same body is sent again under the same one.
  key: string;
  // Null while it is being saved.
  end: DecisionEnd | null;
  // "Check again" is reading the review.
  checking: boolean;
  // A panel has shown the ending.
  seen: boolean;
}

export interface DecisionStore {
  held: ReadonlyMap<string, Held>;
  // The reviews on the page.
  showing: readonly string[];
  myId: string | null;
  decide: (gate: GateResponse, tenderId: string | undefined, body: DecisionBody) => void;
  checkAgain: (gateId: string) => void;
  forget: (gateId: string) => void;
  // A panel shows this review until the function it gets back is called.
  show: (gateId: string) => () => void;
  // True once for each ending, for the one screen that puts it on the page.
  takeEnd: (end: DecisionEnd) => boolean;
  // A note not sent yet. It is kept for the panel that takes a panel's place.
  draftOf: (gateId: string) => string;
  keepDraft: (gateId: string, note: string) => void;
}

export function useDecisionStore(): DecisionStore {
  const myId = useContext(AuthContext)?.meResponse?.user.id ?? null;
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(() => new Map());
  const [showing, setShowing] = useState<readonly string[]>([]);
  // What `held` is now, for a press between two renders.
  const now = useRef(held);
  const taken = useRef(new WeakSet<DecisionEnd>());
  const drafts = useRef(new Map<string, string>());

  const put = useCallback((gateId: string, one: Held | null) => {
    const next = new Map(now.current);
    if (one === null) next.delete(gateId);
    else next.set(gateId, one);
    now.current = next;
    setHeld(next);
  }, []);

  const forget = useCallback(
    (gateId: string) => {
      drafts.current.delete(gateId);
      if (now.current.has(gateId)) put(gateId, null);
    },
    [put],
  );

  // Stops what one person's decisions still have to do, and forgets them. A
  // layout effect, so the next person never sees them, not even for a moment.
  const work = useRef(new AbortController());
  useLayoutEffect(() => {
    const theirs = new AbortController();
    work.current = theirs;
    const notes = drafts.current;
    return () => {
      theirs.abort();
      notes.clear();
      now.current = new Map();
      setHeld(now.current);
    };
  }, [myId]);

  // The ending of this sending, unless it has been forgotten or sent again.
  const settle = useCallback(
    async (gateId: string, sent: Held, ending: Promise<DecisionEnd | null>) => {
      const end = await ending;
      if (now.current.get(gateId) !== sent) return;
      if (end === null || hasGone(sent.sender)) forget(gateId);
      else put(gateId, { ...sent, end, checking: false, seen: false });
    },
    [put, forget],
  );

  const decide = useCallback<DecisionStore["decide"]>(
    (gate, tenderId, body) => {
      const last = now.current.get(gate.gate_id);
      if (last && (last.end === null || last.checking)) return;
      // It goes out as the person on the screen, or not at all. The token is not
      // theirs only when there is none: they are signing out.
      if (myId === null || currentUserId() !== myId) return;
      const sender = { userId: myId, stop: work.current.signal };
      const again = last && JSON.stringify(last.body) === JSON.stringify(body);
      const key = again ? last.key : crypto.randomUUID();
      const rest = { end: null, checking: false, seen: false };
      const sent: Held = { gate, tenderId, body, sender, key, ...rest };
      put(gate.gate_id, sent);
      void settle(gate.gate_id, sent, settleDecision(gate.gate_id, body, key, sender));
    },
    [myId, put, settle],
  );

  const checkAgain = useCallback(
    (gateId: string) => {
      const last = now.current.get(gateId);
      if (!last || last.end === null || last.checking) return;
      const sent = { ...last, checking: true };
      put(gateId, sent);
      void settle(gateId, sent, checkDecision(gateId, last.body, last.sender));
    },
    [put, settle],
  );

  const show = useCallback((gateId: string) => {
    setShowing((last) => [...last, gateId]);
    return () =>
      setShowing((last) => {
        const at = last.indexOf(gateId);
        return last.filter((_, i) => i !== at);
      });
  }, []);

  // After a commit: an ending on a panel has been seen, and goes with the last
  // panel that showed it. So does a note that was never sent.
  useEffect(() => {
    for (const [gateId, one] of now.current) {
      if (one.end === null || one.checking) continue;
      if (showing.includes(gateId)) {
        if (!one.seen) put(gateId, { ...one, seen: true });
      } else if (one.seen) {
        forget(gateId);
      }
    }
    for (const gateId of [...drafts.current.keys()]) {
      if (!showing.includes(gateId) && !now.current.has(gateId)) drafts.current.delete(gateId);
    }
  }, [held, showing, put, forget]);

  const takeEnd = useCallback((end: DecisionEnd) => {
    if (taken.current.has(end)) return false;
    taken.current.add(end);
    return true;
  }, []);
  const draftOf = useCallback((gateId: string) => drafts.current.get(gateId) ?? "", []);
  const keepDraft = useCallback((gateId: string, note: string) => {
    drafts.current.set(gateId, note);
  }, []);

  return useMemo(
    () => ({ held, showing, myId, decide, checkAgain, forget, show, takeEnd, draftOf, keepDraft }),
    [held, showing, myId, decide, checkAgain, forget, show, takeEnd, draftOf, keepDraft],
  );
}

// Null outside the shell (a screen's own test); a panel then keeps its own.
export const DecisionStoreContext = createContext<DecisionStore | null>(null);
