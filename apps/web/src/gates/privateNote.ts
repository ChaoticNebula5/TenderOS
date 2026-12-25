import type { GateResponse } from "../api/client";

// A decision's note that this person may not read. The api leaves it out and
// says so (note_restricted_to), so a screen that would have shown the note says
// this in its place, and never that there was none. A sentence of its own: it
// is not the reviewer's words, so it is not put in quotation marks or after a
// "note:" label.

export const PRIVATE_PRICING_NOTE = "The reason is private to the people who decide pricing.";

// Null when the note is there to read, and when none was written. Optional in
// the type because a decision's replayed answer may predate the field.
export function privateNote(gate: GateResponse | null): string | null {
  return gate?.note_restricted_to === "pricing" ? PRIVATE_PRICING_NOTE : null;
}
