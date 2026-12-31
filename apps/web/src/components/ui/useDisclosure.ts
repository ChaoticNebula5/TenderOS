import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FocusEvent, RefObject } from "react";

// A button and the panel it opens over the page: a disclosure, not an ARIA
// menu. The panel comes right after its button and is on the page only while
// open, so Tab walks into it and on. It closes
// - with Escape, and focus goes to the button;
// - at a press anywhere else;
// - when focus moves to another control: left open, it would cover it. Focus
//   that went nowhere (another window, the page body) leaves it open.
//
// The account menu (shell/AccountMenu.tsx) and "Jump to" over a long list of
// requirements (requirementList/JumpTo.tsx) share it.

export interface Disclosure<Whole extends HTMLElement> {
  open: boolean;
  setOpen: (open: boolean) => void;
  // The button, to focus it.
  button: RefObject<HTMLButtonElement | null>;
  // Whether this has focus, or is in the part that has it.
  hasFocus: () => boolean;
  // For the element round the button and the panel.
  wholeProps: { ref: RefObject<Whole | null>; onBlur: (event: FocusEvent<Whole>) => void };
  buttonProps: {
    ref: RefObject<HTMLButtonElement | null>;
    type: "button";
    "aria-expanded": boolean;
    "aria-controls": string | undefined;
    onClick: () => void;
  };
  panelId: string;
}

export function useDisclosure<Whole extends HTMLElement = HTMLDivElement>(): Disclosure<Whole> {
  const [open, setOpen] = useState(false);
  const whole = useRef<Whole>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = `${useId()}-panel`;

  // A list that is itself open keeps its first Escape to close with: the
  // browser sends the page no key then.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!whole.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [open]);

  return {
    open,
    setOpen,
    button,
    hasFocus: useCallback(() => whole.current?.contains(document.activeElement) ?? false, []),
    wholeProps: {
      ref: whole,
      onBlur: (event) => {
        const next = event.relatedTarget;
        if (next === null || next === document.body || event.currentTarget.contains(next)) return;
        setOpen(false);
      },
    },
    buttonProps: {
      ref: button,
      type: "button",
      "aria-expanded": open,
      "aria-controls": open ? panelId : undefined,
      onClick: () => setOpen(!open),
    },
    panelId,
  };
}
