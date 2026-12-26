import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { BidHistoryEntry, BidListItemResponse } from "../api/client";
import { bid } from "../home/testBids";
import type { SignOffRead } from "./signOffNow";
import { entry } from "./testHistory";
import { report } from "./testSignOff";
import { useWholeBid } from "./useWholeBid";

// What the Bid page shows while the reads its words rest on are still out.

interface Props {
  latest: BidListItemResponse;
  entries: readonly BidHistoryEntry[] | null;
  signOff?: SignOffRead;
  ready: boolean;
}

const NOT_READ: SignOffRead = { report: null, failed: false, endedFor: null };

const hook = (initialProps: Props) =>
  renderHook(
    ({ latest, entries, signOff = NOT_READ, ready }: Props) =>
      useWholeBid(latest, entries, signOff, ready),
    { initialProps },
  );

const SENT = bid({ id: "b1", status: "submitted" });
const WON: BidListItemResponse = { ...SENT, status: "won" };
const BEFORE = [entry({ bid_marked_submitted: 1 })];
const AFTER = [entry({ bid_marked_won: 1 }), ...BEFORE];

afterEach(cleanup);

describe("useWholeBid", () => {
  it("waits only while the page has shown nothing", () => {
    const { result, rerender } = hook({ latest: SENT, entries: null, ready: false });
    const shown = { bid: SENT, signOff: NOT_READ, holding: false };
    expect(result.current).toEqual({ ...shown, entries: null, waiting: true });
    rerender({ latest: SENT, entries: BEFORE, ready: true });
    expect(result.current).toEqual({ ...shown, entries: BEFORE, waiting: false });
  });

  it("keeps the last whole page until the changed bid's reads have ended", () => {
    const { result, rerender } = hook({ latest: SENT, entries: BEFORE, ready: true });
    rerender({ latest: WON, entries: null, ready: false });
    const shown = { signOff: NOT_READ, waiting: false };
    // The bid and the history that went with it, together.
    expect(result.current).toEqual({ ...shown, bid: SENT, entries: BEFORE, holding: true });
    rerender({ latest: WON, entries: AFTER, ready: true });
    expect(result.current).toEqual({ ...shown, bid: WON, entries: AFTER, holding: false });
  });

  it("keeps the bid and the report on it together, and moves on with both", () => {
    const first: SignOffRead = { report: report(), failed: false, endedFor: "g1 1" };
    const { result, rerender } = hook({ latest: SENT, entries: null, signOff: first, ready: true });
    // The report is in before the bid it is about.
    const second = { ...first, report: report(1, { tender_state_version: 2 }) };
    rerender({ latest: SENT, entries: null, signOff: second, ready: false });
    expect(result.current.holding).toBe(true);
    expect(result.current.signOff).toBe(first);
    const next = { ...SENT, state_version: 2 };
    rerender({ latest: next, entries: null, signOff: second, ready: true });
    expect(result.current.bid).toBe(next);
    expect(result.current.signOff).toBe(second);
    // A new report on the same bid is what a later change is held on.
    const third = { ...second, report: report(0, { tender_state_version: 2 }) };
    rerender({ latest: next, entries: null, signOff: third, ready: true });
    rerender({ latest: WON, entries: null, signOff: third, ready: false });
    expect(result.current.bid).toBe(next);
    expect(result.current.signOff).toBe(third);
  });

  it("moves on without the history when it could not be read", () => {
    const { result, rerender } = hook({ latest: SENT, entries: BEFORE, ready: true });
    rerender({ latest: WON, entries: null, ready: true });
    expect(result.current).toEqual({
      bid: WON,
      entries: null,
      signOff: NOT_READ,
      waiting: false,
      holding: false,
    });
  });

  it("follows every round of a bid whose words need nothing more", () => {
    const { result, rerender } = hook({ latest: SENT, entries: BEFORE, ready: true });
    const next = { ...SENT, name: "Another name" };
    rerender({ latest: next, entries: BEFORE, ready: true });
    expect(result.current.bid).toBe(next);
    // And that is what a later change is held on.
    rerender({ latest: WON, entries: null, ready: false });
    expect(result.current.bid).toBe(next);
  });
});
