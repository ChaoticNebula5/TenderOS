import { useId } from "react";
import type { ComponentProps, KeyboardEvent, ReactNode } from "react";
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
  help?: ReactNode;
  error?: ReactNode;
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
function useField({ label, hideLabel = false, help, error }: FieldText & HiddenLabel) {
  const id = useId();
  const described = [help && `${id}-help`, error && `${id}-error`].filter(Boolean).join(" ");
  return {
    control: {
      id,
      className: "form-field__control",
      "aria-describedby": described || undefined,
      "aria-invalid": error ? true : undefined,
    },
    wrap: (control: ReactNode) => (
      <div className="form-field">
        <label htmlFor={id} className={hideLabel ? "visually-hidden" : "form-field__label"}>
          {label}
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

export function TextField({ label, help, error, ...rest }: FieldText & Control<"input">) {
  const { control, wrap } = useField({ label, help, error });
  return wrap(<input {...rest} {...control} />);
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
