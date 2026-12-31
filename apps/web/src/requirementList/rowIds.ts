// The ids by which a page with a list of requirements moves focus: a row's own
// button, each button under it, and a section's heading. The list draws them and
// the page finds them, so both take them from here.

export const rowId = (requirementId: string) => `requirement-${requirementId}`;

// `act`: what the button does, in the page's own names for it.
export const actId = (requirementId: string, act: string) => `requirement-${requirementId}-${act}`;

// Put on what belongs to a row and is not its button: what is under it while it is
// open, and its papers beside the list. When something there had focus and has
// gone, the row's own button takes it (bid/useFocusKept.ts).
export const ofRow = (requirementId: string) => ({ "data-of-row": rowId(requirementId) });
export const rowButtonOf = (element: Element): string | null =>
  element.closest<HTMLElement>("[data-of-row]")?.dataset.ofRow ?? null;

// The section's key: "look", "aside" or the category of a group on the
// Requirements page, and compliance/sections.ts's on the other.
export const headingId = (section: string) => `requirements-${section}`;

// "Did TenderOS miss anything?" (requirements/Missed.tsx).
export const MISSED_ID = "requirements-missed";
