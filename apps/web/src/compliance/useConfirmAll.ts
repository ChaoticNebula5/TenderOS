import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { flushSync } from "react-dom";
import { headingId } from "../requirementList/rowIds";
import { useAnnounce } from "../shell/announce";
import type { AnswerRow } from "./answers";
import {
  confirmMany,
  confirmable,
  leftOverWords,
  lookAgain,
  saidOfMany,
  stillAsked,
} from "./confirmMany";
import type { Asked, ManyEnd } from "./confirmMany";
import { MET } from "./sections";
import type { ComplianceReads } from "./useCompliancePage";

// Confirming all the met answers: the question in the list (ConfirmAll.tsx), what
// is being sent, and what came of it. The box in the review's question sends the
// same way (`send`), and says itself what came of it.
//
// Which answers they are is fixed as a question opens. A read that comes meanwhile
// can only take some out: the person says yes to what they saw.

// The id of the button that opens the question, for the focus as it closes.
export const CONFIRM_ALL_ID = "confirm-all";

interface ConfirmAllFacts {
  tenderId: string;
  // Every row, those a chip or a search has taken off the page too.
  every: readonly AnswerRow[];
  myId: string | null;
  reads: Pick<ComplianceReads, "putAnswers" | "now">;
  // One change at a time on the whole page.
  going: RefObject<boolean>;
  // The list is longer or shorter now, under the person's hand.
  onMoved: () => void;
  // Focus to the first of these ids that is on the page (requirementList/useListPlace.ts).
  bring: (...ids: string[]) => void;
}

export interface ConfirmAllWork {
  // Those the open question is about. Null: it is not open.
  asked: readonly Asked[] | null;
  ask: () => void;
  leave: () => void;
  confirm: () => void;
  // How many are on their way.
  sending: number | null;
  // What was left out, or why it did not go through (`failed`).
  left: { words: string; failed: boolean; onCheckAgain?: () => void; checking: boolean } | null;
  // Something else is done now: what the last one left to say goes.
  forget: () => void;
  // The review's own question asks for the same: this one goes too.
  drop: () => void;
  // Null: another change is on its way, and nothing was sent.
  send: (asked: readonly Asked[]) => Promise<ManyEnd | null>;
}

export function useConfirmAll(facts: ConfirmAllFacts): ConfirmAllWork {
  const announce = useAnnounce();
  const [question, setQuestion] = useState<readonly Asked[] | null>(null);
  const [sending, setSending] = useState<number | null>(null);
  const [end, setEnd] = useState<ManyEnd | null>(null);
  const [checking, setChecking] = useState(false);

  const now = useRef(facts);
  useLayoutEffect(() => {
    now.current = facts;
  });
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  // While they are on their way each one that is written leaves this list.
  const asked =
    question === null || sending !== null ? question : stillAsked(question, facts.every);
  // Somebody has confirmed or changed the last of them meanwhile.
  if (asked !== null && asked.length === 0) setQuestion(null);

  // `show` puts on the page what came of it, in one go with the answers.
  async function go(
    some: readonly Asked[],
    show: (write: () => void, came: ManyEnd) => void,
  ): Promise<ManyEnd | null> {
    const { going, tenderId, myId } = now.current;
    if (going.current || some.length === 0) return null;
    going.current = true;
    setSending(some.length);
    const came = await confirmMany(tenderId, some, myId);
    going.current = false;
    if (!here.current) return came;
    show(() => {
      setSending(null);
      now.current.reads.putAnswers(came.entries);
    }, came);
    // The rows then say themselves what is so.
    if (came.leftOut.length > 0 || came.ended === "refused") {
      void now.current.reads.now({ lists: true });
    }
    return came;
  }

  const keepEnd = (came: ManyEnd) => setEnd(leftOverWords(came) === null ? null : came);
  // One that failed is read out as it appears (RowSays.tsx).
  const say = (came: ManyEnd) => {
    if (came.ended === null) announce(saidOfMany(came));
  };

  // The question goes, with the button that was pressed in it. Focus goes to the
  // heading over it first, or it would go to the title and the page to its top.
  function close(write: () => void, to = headingId(MET)) {
    const active = document.activeElement;
    // Not when they have gone on to something else.
    const isHere =
      active === document.body || active?.closest(".confirm-all, .confirm-all__question") != null;
    if (isHere) document.getElementById(headingId(MET))?.focus({ preventScroll: true });
    flushSync(() => {
      setQuestion(null);
      write();
    });
    now.current.onMoved();
    // The list has its height now, and the heading can be out of sight.
    if (isHere) now.current.bring(to, headingId(MET));
  }

  async function confirm() {
    if (asked === null) return;
    await go(asked, (write, came) => {
      close(() => {
        write();
        keepEnd(came);
      });
      say(came);
    });
  }

  async function checkAgain(before: ManyEnd) {
    const { going, tenderId, myId } = now.current;
    if (going.current) return;
    going.current = true;
    setChecking(true);
    const came = await lookAgain(tenderId, before, myId);
    going.current = false;
    if (!here.current) return;
    close(() => {
      setChecking(false);
      keepEnd(came);
      now.current.reads.putAnswers(came.entries);
    });
    say(came);
  }

  const words = end === null ? null : leftOverWords(end);
  return {
    asked: asked?.length === 0 ? null : asked,
    ask: () => {
      if (facts.going.current) return;
      setEnd(null);
      setQuestion(confirmable(facts.every));
      // The second press of a double click must not be the yes.
      facts.onMoved();
    },
    leave: () => close(() => {}, CONFIRM_ALL_ID),
    confirm: () => void confirm(),
    sending,
    left:
      words === null
        ? null
        : {
            words,
            failed: end!.ended !== null,
            checking,
            ...(end!.ended === "unknown" && { onCheckAgain: () => void checkAgain(end!) }),
          },
    forget: () => setEnd(null),
    drop: () => {
      setQuestion(null);
      setEnd(null);
    },
    send: (some) => go(some, (write) => flushSync(write)),
  };
}
