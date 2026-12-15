import type { ComponentProps, MouseEvent, ReactNode } from "react";
import { buttonClassName } from "./buttonClassName";
import type { ButtonVariant } from "./buttonClassName";

// The one button (DESIGN.md, "Buttons"). An icon goes in as a child before the
// words. Navigation that looks like a button is a link with buttonClassName.
//
// busy: the action is in flight. The button shows busyLabel ("Creating...")
// and does nothing when pressed, but keeps focus and its Tab stop, so a person
// on the keyboard is not sent back to the top of the page. `disabled` would
// drop the focus, so busy uses aria-disabled and stops the press itself: the
// browser still sends a click to an aria-disabled button, and Enter in a
// form's field submits by clicking it. Busy also wins over `disabled`, for a
// caller that passes both while it works.
//
// type defaults to "button", not the browser's "submit", so a Button
// dropped into a form never submits it by accident; submit buttons say
// type="submit" explicitly.

interface ButtonProps extends ComponentProps<"button"> {
  variant?: ButtonVariant;
  busy?: boolean;
  busyLabel?: ReactNode;
}

function stopPress(event: MouseEvent) {
  event.preventDefault();
  event.stopPropagation();
}

export function Button({
  variant = "secondary",
  busy = false,
  busyLabel,
  disabled = false,
  type = "button",
  className,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      className={buttonClassName(variant, className)}
      disabled={disabled && !busy}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={busy ? stopPress : onClick}
    >
      {busy && busyLabel !== undefined ? busyLabel : children}
    </button>
  );
}
