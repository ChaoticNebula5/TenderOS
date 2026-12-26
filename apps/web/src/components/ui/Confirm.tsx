import { useId, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { Button } from "./Button";
import { StatusIcon } from "./icons";
import "./Confirm.css";

// "Are you sure?", asked in the page next to what it is about (DESIGN.md,
// "Confirm"). The page behind it stays in reach, so it is a named group and not
// a dialog, and Tab is free to leave it.
//
// Focus goes to the safe button when it opens. When it closes, focus that is
// still inside goes back to the button that opened it, which the caller keeps
// on the page while this is open. If a confirmed action took that button away,
// the caller says where focus goes.

interface ConfirmProps {
  // What is asked, with its question mark. It names the group.
  question: string;
  // What happens on yes. It is the group's description.
  children: ReactNode;
  // Asked again, because what it said is not so any more: why, over the
  // question. The caller gives the question a new key, so that focus goes to
  // the safe button again, and reads this out.
  why?: string;
  // "alarm" for something that takes away or ends; its button is filled red.
  tone?: "alarm" | "neutral";
  confirmLabel: string;
  busyLabel: string;
  keepLabel: string;
  busy?: boolean;
  // Why the last try did not work. It is read out when it appears.
  error?: string | null;
  onConfirm: () => void;
  // The safe button, and Escape.
  onKeep: () => void;
}

export function Confirm({
  question,
  children,
  why,
  tone = "alarm",
  confirmLabel,
  busyLabel,
  keepLabel,
  busy = false,
  error,
  onConfirm,
  onKeep,
}: ConfirmProps) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const keep = useRef<HTMLButtonElement>(null);

  // A layout effect: its cleanup runs while the box is still on the page, so it
  // can see whether focus is inside.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const here = box.current;
    keep.current?.focus();
    return () => {
      if (here?.contains(document.activeElement) && opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || busy) return;
    event.stopPropagation();
    onKeep();
  }

  return (
    <div
      ref={box}
      role="group"
      className={`confirm confirm--${tone}`}
      aria-labelledby={`${id}-question`}
      aria-describedby={`${id}-consequence`}
      onKeyDown={handleKeyDown}
    >
      {why !== undefined && <p className="confirm__words">{why}</p>}
      <p className="confirm__words">
        <b id={`${id}-question`}>{question}</b> <span id={`${id}-consequence`}>{children}</span>
      </p>
      {error && (
        <p className="confirm__error" role="alert">
          <StatusIcon tone="failed" className="confirm__icon" />
          <span>{error}</span>
        </p>
      )}
      <div className="confirm__actions">
        <Button ref={keep} onClick={onKeep} disabled={busy}>
          {keepLabel}
        </Button>
        <Button
          variant={tone === "alarm" ? "destructive" : "primary"}
          onClick={onConfirm}
          busy={busy}
          busyLabel={busyLabel}
        >
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}
