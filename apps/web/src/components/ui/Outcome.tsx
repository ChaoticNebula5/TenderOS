import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { OutcomeWords } from "../../gates/outcomeWords";
import { Notice } from "./Notice";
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
  // Why their own decision did not count. It says who decided, so nothing else
  // does.
  late?: string | null;
  // The note they had written for it.
  unsentNote?: string | null;
  // What happens now.
  children?: ReactNode;
  actions?: ReactNode;
}

export function Outcome({
  words: { title, by, note },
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
        {title}
      </h2>
      {late !== null ? (
        <Notice variant="warning" alert>
          {late}
        </Notice>
      ) : (
        by !== null && <p className="outcome__by">{by}</p>
      )}
      {children && <div className="outcome__words">{children}</div>}
      {note !== null && (
        <p className="outcome__note">
          {/* The space goes with the label: this line keeps its white space. */}
          {note.label !== null && (
            <>
              <b>{note.label}</b>{" "}
            </>
          )}
          {note.text}
        </p>
      )}
      {unsentNote !== null && (
        <p className="outcome__note">
          <b>Your note was not sent:</b> {unsentNote}
        </p>
      )}
      {actions && <div className="outcome__actions">{actions}</div>}
    </div>
  );
}
