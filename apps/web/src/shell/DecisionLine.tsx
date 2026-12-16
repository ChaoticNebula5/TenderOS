import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getTender } from "../api/client";
import { OutcomeLine, OutcomeLines } from "../components/ui/OutcomeLine";
import { lineWords } from "../gates/decisionWords";
import { gateScreenPath } from "../gates/gateScreens";
import type { DecisionEnd } from "../gates/settleDecision";
import { DecisionStoreContext } from "../gates/useDecisionStore";
import type { Held } from "../gates/useDecisionStore";
import { useAnnounce } from "./announce";

// The decisions that ended after the person had left their page, under the
// header (DESIGN.md, "Outcome line"). A review's own panel shows what came of
// it, so a review on the page has no line. With nothing to say, nothing is
// drawn at all.

// The line names the bid. It does not wait longer than this for the name.
const NAME_WITHIN_MS = 2000;

const later = (ms: number) => new Promise<null>((resolve) => setTimeout(() => resolve(null), ms));

async function nameOf(tenderId: string | undefined): Promise<string | null> {
  if (tenderId === undefined) return null;
  const name = getTender(tenderId).then(
    (tender) => tender.name,
    () => null,
  );
  return Promise.race([name, later(NAME_WITHIN_MS)]);
}

interface LineProps {
  one: Held;
  end: DecisionEnd;
  onCheckAgain: () => void;
  onDismiss: () => void;
}

function Line(props: LineProps) {
  const { tenderId } = props.one;
  // Undefined until it is read, and null when it cannot be.
  const [bid, setBid] = useState<string | null>();
  useEffect(() => {
    let current = true;
    void nameOf(tenderId).then((name) => {
      if (current) setBid(name);
    });
    return () => {
      current = false;
    };
  }, [tenderId]);
  return bid === undefined ? null : <NamedLine {...props} bid={bid} />;
}

function NamedLine({ one, end, onCheckAgain, onDismiss, bid }: LineProps & { bid: string | null }) {
  const { gate, tenderId, body, checking } = one;
  const { tone, text } = lineWords(gate.gate_type, body.decision, end, bid);

  const announce = useAnnounce();
  // end: the same words for a new ending are said again.
  useEffect(() => announce(text), [announce, text, end]);

  // Dismiss and the link go with the line. Focus that was on one of them moves
  // to the page, not to the top of the document.
  const line = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const here = line.current;
    return () => {
      if (!here?.contains(document.activeElement)) return;
      // After the next page is there.
      setTimeout(() => {
        if (document.activeElement !== document.body) return;
        document.getElementById("content")?.focus({ preventScroll: true });
      });
    };
  }, []);

  return (
    <OutcomeLine
      ref={line}
      tone={tone}
      to={tenderId === undefined ? null : gateScreenPath(tenderId, gate.gate_type)}
      onDismiss={onDismiss}
      onCheckAgain={end.kind === "unknown" ? onCheckAgain : undefined}
      checking={checking}
    >
      {text}
    </OutcomeLine>
  );
}

export function DecisionLine() {
  const store = useContext(DecisionStoreContext);
  if (store === null) return null;
  const lines = [...store.held].flatMap(([gateId, one]) =>
    one.end === null || one.seen || store.showing.includes(gateId)
      ? []
      : [
          <Line
            key={gateId}
            one={one}
            end={one.end}
            onCheckAgain={() => store.checkAgain(gateId)}
            onDismiss={() => store.forget(gateId)}
          />,
        ],
  );
  return lines.length > 0 ? <OutcomeLines>{lines}</OutcomeLines> : null;
}
