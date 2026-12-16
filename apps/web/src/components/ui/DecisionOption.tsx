import type { ReactNode } from "react";
import "./DecisionOption.css";

// One answer a person can give: met, partly met, not met; approve, send back
// (DESIGN.md, "Decision option"). Choosing records nothing yet; the button after
// the options does. The caller puts them in a fieldset whose legend asks the
// question.

interface DecisionOptionProps {
  // What the answer means. "neutral" for one that is neither good nor bad.
  tone: "amber" | "slate" | "alarm" | "neutral";
  chosen: boolean;
  onChoose: () => void;
  // A second line: what it leads to, or "Suggested".
  hint?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
}

export function DecisionOption({
  tone,
  chosen,
  onChoose,
  hint,
  disabled,
  children,
}: DecisionOptionProps) {
  return (
    <button
      type="button"
      className={`option option--${tone}`}
      aria-pressed={chosen}
      disabled={disabled}
      onClick={onChoose}
    >
      <span>{children}</span> {hint && <span className="option__hint">{hint}</span>}
    </button>
  );
}
