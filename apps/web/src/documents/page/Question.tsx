import { useId, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { StatusIcon } from "../../components/ui/icons";
import "./Question.css";

// One question of the Documents page, opened where its button was: a title,
// what a yes would do, and the buttons. The page behind it stays in reach, so
// it is a named group and not a dialog.
//
// Focus goes to what the caller marks with `data-first` (the safe button, or
// the choice that is chosen). Escape closes it. Where focus goes afterwards is
// the page's to say (routes/Documents.tsx): the button that opened this may
// have gone.
//
// A question that takes another's place ("This file has to stay." after
// "Remove ...?") is given a new key, so it starts afresh.

interface QuestionProps {
  title: string;
  // The id of what it is about, said before the title: "Bank guarantee, Which
  // file is it?". Its title is then a line inside that thing and no heading.
  about?: string;
  // What a yes would do. It is the group's description.
  says?: ReactNode;
  tone?: "alarm" | "plain";
  // The choices, when it has any.
  children?: ReactNode;
  // Why the last try did not work; read out when it appears.
  error?: string | null;
  buttons: ReactNode;
  // It is being sent: Escape does nothing.
  busy: boolean;
  onLeave: () => void;
}

export function Question({
  title,
  about,
  says,
  tone = "plain",
  children,
  error,
  buttons,
  busy,
  onLeave,
}: QuestionProps) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.querySelector<HTMLElement>("[data-first]")?.focus();
  }, []);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || busy) return;
    event.stopPropagation();
    onLeave();
  }

  return (
    <div
      ref={box}
      role="group"
      className={`docs-question docs-question--${tone}`}
      aria-labelledby={about === undefined ? `${id}-title` : `${about} ${id}-title`}
      aria-describedby={says === undefined ? undefined : `${id}-says`}
      onKeyDown={onKeyDown}
    >
      {about === undefined ? (
        <h3 id={`${id}-title`}>{title}</h3>
      ) : (
        <p id={`${id}-title`} className="docs-question__ask">
          {title}
        </p>
      )}
      {says !== undefined && (
        <p id={`${id}-says`} className="docs-question__says">
          {says}
        </p>
      )}
      {children}
      {error != null && <Trouble>{error}</Trouble>}
      <div className="docs-question__buttons">{buttons}</div>
    </div>
  );
}

// Why a press did nothing, beside the press: read out when it appears.
export function Trouble({ children }: { children: ReactNode }) {
  return (
    <p className="docs-question__error" role="alert">
      <StatusIcon tone="failed" className="docs-question__icon" />
      <span>{children}</span>
    </p>
  );
}
