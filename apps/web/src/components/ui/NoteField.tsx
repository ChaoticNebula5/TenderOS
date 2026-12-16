import type { Ref } from "react";
import { TextAreaField } from "./FormFields";
import { noteCount, noteTooLong } from "./note";

// The note that goes with a decision (DESIGN.md, "Fields"). A long paste is
// kept whole and said to be too long; cutting its end off would lose words
// without a sign.

interface NoteFieldProps {
  label: string;
  help?: string;
  value: string;
  onChange: (note: string) => void;
  // Why the last press did not send it.
  error?: string | null;
  disabled?: boolean;
  rows?: number;
  ref?: Ref<HTMLTextAreaElement>;
}

export function NoteField({ help, value, onChange, error, rows = 3, ...rest }: NoteFieldProps) {
  return (
    <TextAreaField
      {...rest}
      rows={rows}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      help={[help, noteCount(value)].filter(Boolean).join(" ") || undefined}
      error={noteTooLong(value) ?? error}
    />
  );
}
