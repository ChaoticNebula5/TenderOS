import type { RequirementDetailResponse, RequirementResponse } from "../api/client";

// A requirement read by itself, which is the only way to have its page's text
// and why it was checked as it was: the list has neither. A page keeps the one
// it read until the requirement changes (requirements/useRequirementsPage.ts,
// compliance/useCompliancePage.ts), and the paper shows it (SourcePaper.tsx).

export interface Detail {
  one: RequirementDetailResponse;
  // When the page last had it from the api (Date.now()).
  at: number;
}

export const hasDetail = (one: RequirementResponse): one is RequirementDetailResponse =>
  "check_reasoning" in one;

// What was kept of it, while it is still of the requirement as it is now.
export function detailNow(kept: Detail | undefined, one: RequirementResponse): Detail | null {
  const isSame =
    kept !== undefined &&
    kept.one.updated_at === one.updated_at &&
    (kept.one.source_marked_at ?? null) === (one.source_marked_at ?? null);
  return isSame ? kept : null;
}
