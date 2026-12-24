import { useId, useRef } from "react";
import type { ComponentProps, KeyboardEvent, ReactNode } from "react";
import { Button } from "./Button";
import { StatusIcon } from "./icons";
import "./FormFields.css";

// A labelled text box, list or text area (DESIGN.md, "Fields"). The label is
// the control's whole name. Help and error sit outside it and are tied on as
// its description, so a screen reader reads them after the name and a test
// finds the control by its label alone.
//
// Field.tsx beside this one is the old screens', and goes with the last of them.

interface FieldText {
  label: string;
  // Says "(optional)" after the label, in the label, so it is part of the
  // control's name: "Client (optional)". For a form where one field is needed
  // and the rest are not, which is said on the many and not with a star on
  // the one.
  optional?: boolean;
  help?: ReactNode;
  error?: ReactNode;
  // The id of words elsewhere on the page that describe this control too: a
  // read-back under a pair of fields belongs to both (DESIGN.md, Fields). It
  // is read after the help and before the error.
  describedBy?: string;
}

// For a list whose place on the page already says what it is, such as the role
// in a member's row. The label is still its whole name, and is not drawn.
interface HiddenLabel {
  hideLabel?: boolean;
}

// What a caller may still pass to the control itself.
type Control<Tag extends "input" | "select" | "textarea"> = Omit<
  ComponentProps<Tag>,
  "id" | "className" | "aria-describedby" | "aria-invalid"
>;

// The ids and state the control needs, and the parts around it.
function useField({
  label,
  optional = false,
  hideLabel = false,
  help,
  error,
  describedBy,
}: FieldText & HiddenLabel) {
  const id = useId();
  const described = [help && `${id}-help`, describedBy, error && `${id}-error`]
    .filter(Boolean)
    .join(" ");
  return {
    control: {
      id,
      className: "form-field__control",
      "aria-describedby": described || undefined,
      "aria-invalid": error ? true : undefined,
    },
    wrap: (control: ReactNode) => (
      <div className="form-field">
        <label
          id={`${id}-label`}
          htmlFor={id}
          className={hideLabel ? "visually-hidden" : "form-field__label"}
        >
          {label}
          {/* The space is the label's own, outside the span, so every way of
              reading the name keeps it: "Client (optional)". */}
          {optional && (
            <>
              {" "}
              <span className="form-field__optional">(optional)</span>
            </>
          )}
        </label>
        {control}
        {help && (
          <p id={`${id}-help`} className="form-field__help">
            {help}
          </p>
        )}
        {error && (
          <p id={`${id}-error`} className="form-field__error">
            <StatusIcon tone="failed" className="form-field__icon" />
            <span>{error}</span>
          </p>
        )}
      </div>
    ),
  };
}

export function TextField({
  label,
  optional,
  help,
  error,
  describedBy,
  ...rest
}: FieldText & Control<"input">) {
  const { control, wrap } = useField({ label, optional, help, error, describedBy });
  return wrap(<input {...rest} {...control} />);
}

// Where a password field is: nobody is in it, somebody is and it shows dots, or
// they asked to see it.
type Sight = "away" | "hidden" | "shown";
export type PasswordSight = Sight;

// A password, with a button that shows it. It hides again as soon as the person
// leaves the field or its button. The caller holds the state, because sending
// the form has to hide it too.
//
// The button sits outside the label, so the field is called "Password" and not
// "Password Show". Its own name is only "Show"; the label describes it.
export function PasswordField({
  label,
  help,
  error,
  sight,
  onSight,
  ...rest
}: FieldText &
  Omit<Control<"input">, "type" | "ref"> & {
    sight: PasswordSight;
    onSight: (sight: PasswordSight) => void;
  }) {
  const { control, wrap } = useField({ label, help, error });
  const input = useRef<HTMLInputElement>(null);
  const shown = sight === "shown";
  return wrap(
    <div
      className="form-field__password"
      onFocus={() => {
        if (sight === "away") onSight("hidden");
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onSight("away");
      }}
    >
      {/* Once shown it is a text field, and a phone would correct a passphrase
          or give it a capital. */}
      <input
        {...rest}
        {...control}
        ref={input}
        type={shown ? "text" : "password"}
        spellCheck={false}
        autoCapitalize="none"
        autoCorrect="off"
      />
      <Button
        variant="text"
        className="form-field__show"
        aria-describedby={`${control.id}-label`}
        // A mouse press leaves the caret where it is.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          // Pressed from elsewhere on the page: the person is in the field now,
          // so that leaving it hides the password.
          if (!event.currentTarget.parentElement?.contains(document.activeElement)) {
            input.current?.focus();
          }
          onSight(shown ? "hidden" : "shown");
        }}
      >
        {shown ? "Hide" : "Show"}
      </Button>
    </div>,
  );
}

export function SelectField({
  label,
  hideLabel,
  help,
  error,
  ...rest
}: FieldText & HiddenLabel & Control<"select">) {
  const { control, wrap } = useField({ label, hideLabel, help, error });
  return wrap(<select {...rest} {...control} />);
}

// Chromium brings only the line with the caret into view when Tab arrives, so
// the box, and its focus ring, can be left partly outside the window. This
// finishes the scroll. Not on every focus: a mouse press would then move the
// page under the mouse and select text.
function showAllOfIt(event: KeyboardEvent<HTMLTextAreaElement>) {
  if (event.key === "Tab") event.currentTarget.scrollIntoView({ block: "nearest" });
}

export function TextAreaField({
  label,
  help,
  error,
  ...rest
}: FieldText & Omit<Control<"textarea">, "onKeyUp">) {
  const { control, wrap } = useField({ label, help, error });
  return wrap(<textarea rows={3} {...rest} {...control} onKeyUp={showAllOfIt} />);
}
