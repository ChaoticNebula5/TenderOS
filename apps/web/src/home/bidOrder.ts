import type { BidListItemResponse } from "../api/client";

// The order the Closed chip shows: latest deadline first, so the bid closed
// most recently is at the top. The server sends every list earliest first,
// with no deadline last and then by name (routes/organizations.py); this
// turns the dated bids round and leaves the undated ones last, in the
// server's order. Open and All keep the server's order.

export function latestDeadlineFirst(bids: readonly BidListItemResponse[]): BidListItemResponse[] {
  const time = (bid: BidListItemResponse) =>
    bid.submission_due_at ? Date.parse(bid.submission_due_at) : null;
  const dated = bids.filter((bid) => time(bid) !== null);
  const undated = bids.filter((bid) => time(bid) === null);
  // A stable sort, so bids due at the same moment keep the server's order.
  return [...dated.sort((a, b) => time(b)! - time(a)!), ...undated];
}
