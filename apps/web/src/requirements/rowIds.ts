import type { RowAct } from "./rowWords";

// The ids by which the page moves focus: a row's own button, and each button
// under it. The row draws them and the page finds them, so both take them from
// here.

export const rowId = (requirementId: string) => `requirement-${requirementId}`;

export const actId = (requirementId: string, act: RowAct) => `requirement-${requirementId}-${act}`;
