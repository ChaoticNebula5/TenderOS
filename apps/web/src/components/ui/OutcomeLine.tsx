import { useId, useRef } from "react";
import type { ReactNode, Ref } from "react";
import { Link } from "react-router-dom";
import { Button } from "./Button";
import { CheckIcon, StatusIcon } from "./icons";
import { useStickyEdge } from "./useStickyEdge";
import "./OutcomeLine.css";

// How a decision ended, for a person who has left the page it was made on
// (DESIGN.md, "Outcome line"). It stays at the top of the window until it is
// dismissed or its review is opened; nothing here is on a timer.
//
// What it says aloud is the shell's status region's to say (shell/
// DecisionLine.tsx), not this component's.

// Round all the lines there are. No heading, list or <section>: it is in the
// shell, where specs look for those across the whole page.
export function OutcomeLines({ children }: { children: ReactNode }) {
  const lines = useRef<HTMLDivElement>(null);
  useStickyEdge(lines, "--outcome-line-height");
  return (
    <div ref={lines} className="outcome-lines" role="region" aria-label="How your decision ended">
      {children}
    </div>
  );
}

interface OutcomeLineProps {
  tone: "done" | "failed";
  // The review's page, or null when it is not known.
  to: string | null;
  onDismiss: () => void;
  // Given when nobody can say yet how it ended.
  onCheckAgain?: () => void;
  checking?: boolean;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export function OutcomeLine({
  ref,
  tone,
  to,
  onDismiss,
  onCheckAgain,
  checking,
  children,
}: OutcomeLineProps) {
  const words = useId();
  return (
    <div ref={ref} className={`outcome-line outcome-line--${tone}`}>
      <p className="outcome-line__words">
        {tone === "done" ? <CheckIcon /> : <StatusIcon tone="warning" />}
        <span id={words}>{children}</span>
      </p>
      <div className="outcome-line__actions">
        {onCheckAgain && (
          <Button
            variant="text"
            aria-describedby={words}
            busy={checking}
            busyLabel="Checking..."
            onClick={onCheckAgain}
          >
            Check again
          </Button>
        )}
        {to !== null && (
          <Link to={to} aria-describedby={words}>
            Open the review
          </Link>
        )}
        <Button variant="text" aria-describedby={words} onClick={onDismiss}>
          Dismiss
        </Button>
      </div>
    </div>
  );
}
