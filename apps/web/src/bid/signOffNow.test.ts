import { describe, expect, it } from "vitest";
import type { BidListItemResponse } from "../api/client";
import { DECIDER, bid, complianceGate } from "../home/testBids";
import { isAhead, signOffNow, signOffRead, signOffShows, waitsForCheck } from "./signOffNow";
import type { SignOffRead } from "./signOffNow";
import { NO_COUNTS, blockers, report } from "./testSignOff";

// What the page may say of an open sign-off, from the bid and the report as
// each was last read.

const atSignOff = (blocked = 0, overrides: Partial<BidListItemResponse> = {}) =>
  bid({
    id: "b1",
    state_version: 4,
    open_gate: {
      gate_id: "g1",
      gate_type: "final_readiness",
      requested_at: "2026-12-18T04:42:00Z",
      deciders: [DECIDER],
      can_decide: true,
      summary: { ready: blocked === 0, blocker_count: blocked, counts: null },
    },
    ...overrides,
  });

const about = (version: number, blocked = 0) => report(blocked, { tender_state_version: version });
const read = (overrides: Partial<SignOffRead> = {}): SignOffRead => ({
  report: null,
  failed: false,
  endedFor: "g1 4",
  ...overrides,
});

describe("what blocks the sign-off", () => {
  it("is the report's word while the bid is as the report saw it, not the review's", () => {
    expect(signOffNow(atSignOff(3), read({ report: about(4) }))).toEqual({
      kind: "current",
      blockers: [],
      counts: NO_COUNTS,
      mayBeOld: false,
    });
    expect(signOffNow(atSignOff(0), read({ report: about(4, 2) }))).toMatchObject({
      kind: "current",
      blockers: blockers(2),
    });
  });

  it("is not known once the bid has changed since the report", () => {
    const changed = { kind: "changed", checked: true };
    expect(signOffNow(atSignOff(0), read({ report: about(3) }))).toEqual(changed);
    expect(signOffNow(atSignOff(3), read({ report: about(3, 3) }))).toEqual(changed);
  });

  it("takes the report's word for whether a complete final check has seen the bid", () => {
    const older = (final_check_current: boolean) =>
      read({ report: report(0, { tender_state_version: 3, final_check_current }) });
    const seen = signOffNow(atSignOff(), older(true));
    const unseen = signOffNow(atSignOff(), older(false));
    expect(seen).toEqual({ kind: "changed", checked: true });
    expect(unseen).toEqual({ kind: "changed", checked: false });
    // Only the second is worth reading again for.
    expect([seen, unseen, null].map(waitsForCheck)).toEqual([false, true, false]);
    // A report about the bid as it is says what blocks it, this included.
    const now = read({
      report: report(1, { tender_state_version: 4, final_check_current: false }),
    });
    expect(waitsForCheck(signOffNow(atSignOff(), now))).toBe(false);
  });

  it("is what blocked it when it opened, with no report to go by", () => {
    expect(signOffNow(atSignOff(3), read())).toEqual({ kind: "opened", blocked: 3, failed: false });
    expect(signOffNow(atSignOff(0), read({ failed: true }))).toEqual({
      kind: "opened",
      blocked: 0,
      failed: true,
    });
  });

  it("falls back to when it opened when a report on an older bid cannot be read again", () => {
    expect(signOffNow(atSignOff(1), read({ report: about(3), failed: true }))).toEqual({
      kind: "opened",
      blocked: 1,
      failed: true,
    });
  });

  it("keeps a report on this bid that could not be read again, and marks it", () => {
    const kept = signOffNow(atSignOff(), read({ report: about(4, 1), failed: true }));
    expect(kept).toMatchObject({ kind: "current", mayBeOld: true });
  });

  it("is nothing without an open sign-off", () => {
    const other = bid({ open_gate: complianceGate() });
    expect(signOffNow(other, read({ report: about(1) }))).toBeNull();
    expect(signOffNow(bid(), read({ report: about(1) }))).toBeNull();
  });
});

describe("when the report is read, and when the page may show the bid", () => {
  it("is another read for another sign-off or another version of the bid", () => {
    expect(signOffShows(atSignOff())).toBe("g1 4");
    expect(signOffShows(atSignOff(0, { state_version: 5 }))).toBe("g1 5");
    expect(signOffShows(bid({ open_gate: complianceGate() }))).toBeNull();
    expect(signOffShows(bid())).toBeNull();
  });

  it("waits for the read made for this sign-off and version, answered or not", () => {
    expect(signOffRead(atSignOff(), read({ endedFor: null }))).toBe(false);
    expect(signOffRead(atSignOff(), read({ endedFor: "g1 3" }))).toBe(false);
    expect(signOffRead(atSignOff(), read({ report: about(3) }))).toBe(true);
    expect(signOffRead(atSignOff(), read({ failed: true }))).toBe(true);
    expect(signOffRead(bid(), read({ endedFor: null }))).toBe(true);
  });

  it("waits for the bid when the report is about a newer one", () => {
    const newer = read({ report: about(5) });
    expect(isAhead(atSignOff(), newer)).toBe(true);
    expect(signOffRead(atSignOff(), newer)).toBe(false);
    expect(isAhead(atSignOff(), read({ report: about(4) }))).toBe(false);
    expect(isAhead(atSignOff(), read())).toBe(false);
  });
});
