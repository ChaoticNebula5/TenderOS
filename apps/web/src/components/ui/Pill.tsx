import type { ReactNode } from "react";
import "./Pill.css";

// A state or a role in one or two words (DESIGN.md, "Pill"). For a backend
// value the words and colour come from the status map:
//   const { tone, label } = describeStatus("run", run.status);
//   <Pill tone={TONE_COLOUR[tone]}>{label}</Pill>
// The colour is never the only signal, so a pill always has its words.
//
// A <span> with plain text, and no icon. `working` adds the dot that marks
// TenderOS at work. StatusBadge is the old screens' version of this.

export type PillTone = "amber" | "slate" | "alarm" | "neutral" | "ink";

interface PillProps {
  // "ink" is kept for "Needs you", so the one thing to act on stands out.
  tone: PillTone;
  working?: boolean;
  children: ReactNode;
}

export function Pill({ tone, working = false, children }: PillProps) {
  return (
    <span className={`pill pill--${tone}`}>
      {working && <span className="pill__dot" aria-hidden="true" />}
      {children}
    </span>
  );
}
