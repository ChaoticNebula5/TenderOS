import { useId } from "react";
import type { ReactNode } from "react";
import "./SegmentedControl.css";

// Two to four choices in one track, one of them chosen (DESIGN.md Components,
// "Chips and segmented controls"). Each segment is a button with aria-pressed,
// so Tab reaches every one and choosing is a press, never an arrow key.

export interface Segment<Value extends string> {
  value: Value;
  label: string;
}

interface SegmentedControlProps<Value extends string> {
  label: string;
  hint?: ReactNode;
  segments: readonly Segment<Value>[];
  value: Value;
  onChange: (value: Value) => void;
}

export function SegmentedControl<Value extends string>({
  label,
  hint,
  segments,
  value,
  onChange,
}: SegmentedControlProps<Value>) {
  const hintId = useId();
  return (
    <fieldset className="segmented" aria-describedby={hint ? hintId : undefined}>
      <legend className="segmented__label">{label}</legend>
      <div className="segmented__track">
        {segments.map((segment) => (
          <button
            key={segment.value}
            type="button"
            className="segmented__segment"
            aria-pressed={segment.value === value}
            onClick={() => onChange(segment.value)}
          >
            {segment.label}
          </button>
        ))}
      </div>
      {hint && (
        <p id={hintId} className="segmented__hint">
          {hint}
        </p>
      )}
    </fieldset>
  );
}
