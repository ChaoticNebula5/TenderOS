import type { ReactNode } from "react";
import "./Sheets.css";

// The two sheets of the open row: what they ask, and what the company has for it
// lying over its lower edge. The first is requirementList/SourcePaper.tsx, the
// same as on the Requirements page, and the second HaveSheet.tsx. Beside the
// list, or in the row on a narrow window (routes/Compliance.tsx says which).
//
// This is only how they lie. A screen reader gets a group with two named groups
// in it.

export function Sheets({ ask, have }: { ask: ReactNode; have: ReactNode }) {
  return (
    <div className="sheets" role="group" aria-label="What they ask, and what you have">
      {ask}
      {have}
    </div>
  );
}
