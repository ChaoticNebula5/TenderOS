import { useId, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import "./TheirChange.css";

// What a colleague did while a form over a row was open, in the place of the
// form's buttons: who and when, what is there now, and the ways on. The three
// forms of the Requirements page have it (requirements/RequirementForm.tsx,
// SplitForm.tsx, JoinForm.tsx) and the Compliance page's (compliance/AnswerForm.tsx),
// and only the buttons differ.

export interface Moved {
  // "Vikram Menon changed this while you were writing."
  words: string;
  // What they changed, field by field, as it is now.
  theirs: { label: string; words: string }[];
  // performance.now() as it appeared.
  at: number;
}

interface TheirChangeProps {
  moved: Moved;
  // Why the last press did not go through.
  trouble: ReactNode;
  // The buttons.
  children: ReactNode;
}

export function TheirChange({ moved, trouble, children }: TheirChangeProps) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  // Focus was on a button that has gone. Each new one is read out.
  useLayoutEffect(() => {
    box.current?.focus();
  }, [moved.at]);
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-labelledby={id}
      className="requirement-form__moved"
    >
      <p id={id}>
        <b>{moved.words}</b>
      </p>
      {moved.theirs.length > 0 && (
        <dl>
          {moved.theirs.map(({ label, words }) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{words}</dd>
            </div>
          ))}
        </dl>
      )}
      {trouble}
      <div className="requirement-form__buttons">{children}</div>
    </div>
  );
}
