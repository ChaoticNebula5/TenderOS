import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { OutcomeWords } from "../../gates/outcomeWords";
import { OutcomeFacts } from "./OutcomeFacts";
import "./Outcome.css";

// A review that has been decided (DESIGN.md, "Outcome"): what came of it, what
// happens now, and where to go next. It takes the place of the review and its
// bar.

interface OutcomeProps {
  // From gates/outcomeWords.ts.
  words: OutcomeWords;
  // The review was decided while the person was on it. The control they were on
  // went with the review, so focus goes to the heading, which also reads it out.
  takeFocus?: boolean;
  // OutcomeFacts.tsx says what these two are.
  late?: string | null;
  unsentNote?: string | null;
  // What happens now.
  children?: ReactNode;
  actions?: ReactNode;
}

export function Outcome({
  words,
  takeFocus = false,
  late = null,
  unsentNote = null,
  children,
  actions,
}: OutcomeProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (takeFocus) heading.current!.focus();
  }, [takeFocus]);

  return (
    <div className="outcome">
      <h2 ref={heading} className="outcome__title" tabIndex={-1}>
        {words.title}
      </h2>
      <OutcomeFacts words={words} late={late} unsentNote={unsentNote}>
        {children && <div className="outcome__words">{children}</div>}
      </OutcomeFacts>
      {actions && <div className="outcome__actions">{actions}</div>}
    </div>
  );
}
