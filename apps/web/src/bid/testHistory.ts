import type {
  BidHistoryEntry,
  HistoryActionKey,
  HistoryActor,
  HistoryTargetLabel,
} from "../api/client";

// Tests only: history entries as the api serves them, built from a few
// fields. Every value is made up.

export const ASHA: HistoryActor = { kind: "person", user_id: "u1", display_name: "Asha Rao" };
export const MEERA: HistoryActor = { kind: "person", user_id: "u2", display_name: "Meera Iyer" };
export const TENDEROS: HistoryActor = { kind: "tenderos", user_id: null, display_name: null };
// An account that is gone.
export const GONE: HistoryActor = { kind: "person", user_id: "u9", display_name: null };

let next = 0;

// A target as the api labels it. With no name, code or detail it is one that
// has been removed since.
export function label(fields: Partial<HistoryTargetLabel> = {}): HistoryTargetLabel {
  next += 1;
  return {
    kind: "requirement",
    id: `target-${next}`,
    name: null,
    code: null,
    detail: null,
    ...fields,
  };
}

export const codes = (...all: string[]) =>
  all.map((code) => label({ code, name: "The bidder shall" }));

export function entry(
  counts: Partial<Record<HistoryActionKey, number>>,
  overrides: Partial<BidHistoryEntry> = {},
): BidHistoryEntry {
  next += 1;
  const at = overrides.at ?? "2026-12-18T04:42:00Z";
  return {
    id: `entry-${next}`,
    family: "bid",
    actor: ASHA,
    at,
    first_at: at,
    count: Object.values(counts).reduce((sum, one) => sum + one, 0),
    counts,
    labels: {},
    ...overrides,
  };
}
