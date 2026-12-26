import { useId, useLayoutEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import { Button } from "../components/ui/Button";
import { END_ACT, INSTEAD_TITLE, LEAVE_AS_IS, insteadOf } from "./closeWords";
import type { EndAct } from "./wordParts";

// "Marked by mistake? Change it", opened in place on a won or a lost bid: what
// it should say instead. A choice is one press, with no question after it: it
// can be changed again from the same place.
//
// The page beside it stays in reach, so it is a named group and not a dialog.
// Its title names it and takes focus, so what is being asked is heard before
// the choices. "Leave it" is first, as the safe button is in every question,
// and Escape does the same. Focus then goes back to the button that opened
// this, which stays on the page while it is open.

interface StatusChoicesProps {
  status: "won" | "lost";
  // The choice being made now.
  busy: EndAct | null;
  onChoose: (what: EndAct) => void;
  onLeave: () => void;
}

export function StatusChoices({ status, busy, onChoose, onLeave }: StatusChoicesProps) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  // A layout effect: its cleanup runs while the group is still on the page, so
  // it can see whether focus is inside.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const here = box.current;
    title.current?.focus();
    return () => {
      if (here?.contains(document.activeElement) && opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || busy !== null) return;
    event.stopPropagation();
    onLeave();
  }

  return (
    <div
      ref={box}
      role="group"
      className="bid-instead"
      aria-labelledby={titleId}
      onKeyDown={handleKeyDown}
    >
      <h3 id={titleId} ref={title} tabIndex={-1}>
        {INSTEAD_TITLE}
      </h3>
      <div className="bid-now__buttons bid-instead__buttons">
        <Button disabled={busy !== null} onClick={onLeave}>
          {LEAVE_AS_IS}
        </Button>
        {insteadOf(status).map(({ words, act }) => (
          <Button
            key={act}
            busy={busy === act}
            busyLabel={END_ACT[act].busy}
            disabled={busy !== null}
            onClick={() => onChoose(act)}
          >
            {words}
          </Button>
        ))}
      </div>
    </div>
  );
}
