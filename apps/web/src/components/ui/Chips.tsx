import "./Chips.css";

// A row of filters, one of them chosen (DESIGN.md, "Chips and segmented
// controls"). Each chip is a button with aria-pressed, so Tab reaches every one
// and choosing is a press. Chips choose what a list shows; a choice made in a
// form, as a setting, is a SegmentedControl instead.

export interface Chip<Value extends string> {
  value: Value;
  label: string;
  // How many the list shows then: "Need a look 2". It is part of the name.
  count?: number;
}

interface ChipsProps<Value extends string> {
  // The group's name for a screen reader. It is not drawn.
  label: string;
  chips: readonly Chip<Value>[];
  value: Value;
  onChange: (value: Value) => void;
}

export function Chips<Value extends string>({ label, chips, value, onChange }: ChipsProps<Value>) {
  return (
    <div className="chips" role="group" aria-label={label}>
      {chips.map((chip) => (
        <button
          key={chip.value}
          type="button"
          className="chip"
          aria-pressed={chip.value === value}
          onClick={() => onChange(chip.value)}
        >
          {chip.label}
          {chip.count !== undefined && (
            <>
              {" "}
              <span className="chip__count">{chip.count}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}
