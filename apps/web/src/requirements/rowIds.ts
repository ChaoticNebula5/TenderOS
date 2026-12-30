import type { RowAct } from "./rowWords";

// The ids by which the page moves focus: a row's own button, each button under
// it, and a section's heading. The list draws them and the page finds them, so
// both take them from here.

export const rowId = (requirementId: string) => `requirement-${requirementId}`;

export const actId = (requirementId: string, act: RowAct) => `requirement-${requirementId}-${act}`;

// "look", "aside" or the category of a group (sections.ts).
export const headingId = (section: string) => `requirements-${section}`;

// "Did TenderOS miss anything?" (Missed.tsx).
export const MISSED_ID = "requirements-missed";
