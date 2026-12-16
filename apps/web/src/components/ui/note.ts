// The rules for a note that goes with a decision (NoteField.tsx shows it). The
// API refuses one that is longer than this.
export const NOTE_LIMIT = 2000;

// Counted as the API counts: an emoji is one character, not two.
export const noteLength = (note: string) => [...note].length;

const figure = new Intl.NumberFormat("en-IN");

// Near the limit, how far along it is.
export function noteCount(note: string): string | null {
  const length = noteLength(note);
  return length > NOTE_LIMIT * 0.9 && length <= NOTE_LIMIT
    ? `${figure.format(length)} of ${figure.format(NOTE_LIMIT)} characters.`
    : null;
}

export function noteTooLong(note: string): string | null {
  const length = noteLength(note);
  return length > NOTE_LIMIT
    ? `This note has ${figure.format(length)} characters. The most is ${figure.format(NOTE_LIMIT)}.`
    : null;
}

// What keeps this note from being sent. missing: what to say when there has to
// be one and there is none.
export function noteProblem(note: string, missing: string | null): string | null {
  return noteTooLong(note) ?? (note.trim() === "" ? missing : null);
}

// As the API wants it: no note is null, not an empty one.
export const noteToSend = (note: string): string | null => (note.trim() === "" ? null : note);
