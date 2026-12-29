import { useId, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { Moved } from "./formWords";

// What a colleague did to a requirement while a form over it was open, in the
// place of the form's buttons: who and when, their words, and the ways on. The
// three forms of the page have it (RequirementForm.tsx, SplitForm.tsx,
// JoinForm.tsx), and only the buttons differ.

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
