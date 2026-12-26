import type { HistoryActor } from "../api/client";
import { initials } from "../format/initials";
import "./HistoryMark.css";

// Who did it, as a mark beside a history entry: a person's letters in a
// circle, TenderOS's in a square with round corners, so the two are told
// apart before a name is read. The name is beside it, so a screen reader is
// not given the letters.

interface HistoryMarkProps {
  actor: HistoryActor;
  // A decision, in the full history: the mark is filled.
  filled?: boolean;
  // 34px in the full history, 30px on the Bid page.
  size?: "large" | "small";
}

export function HistoryMark({ actor, filled = false, size = "small" }: HistoryMarkProps) {
  const tenderos = actor.kind === "tenderos";
  const classes = [
    "history-mark",
    `history-mark--${size}`,
    tenderos ? "history-mark--tenderos" : "",
    filled ? "history-mark--filled" : "",
  ];
  const letters = tenderos ? "T" : actor.display_name === null ? "" : initials(actor.display_name);
  return (
    <span className={classes.filter(Boolean).join(" ")} aria-hidden="true">
      {letters}
    </span>
  );
}
