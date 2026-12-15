import "./PhaseBar.css";

// How far a bid has come: one short segment for each phase, and where it is in
// words under them, "2 of 3 · Our response" (DESIGN.md, "Tally and phase bar").
// The segments are hidden from a screen reader, because the words say it.

export type Phase = "done" | "now" | "failed" | "later";

interface PhaseBarProps {
  phases: readonly Phase[];
  label: string;
}

const WIDTH = 30;
const STEP = WIDTH + 3;

export function PhaseBar({ phases, label }: PhaseBarProps) {
  return (
    <div className="phase-bar">
      <svg width={phases.length * STEP - 3} height="4" aria-hidden="true" focusable="false">
        {phases.map((phase, i) => (
          <rect
            key={i}
            className={`phase-bar__phase phase-bar__phase--${phase}`}
            x={i * STEP}
            width={WIDTH}
            height="4"
            rx="2"
          />
        ))}
      </svg>
      <span className="phase-bar__label">{label}</span>
    </div>
  );
}
