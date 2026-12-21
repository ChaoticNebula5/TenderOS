import type { BidListItemResponse } from "../api/client";
import { PollStoppedNotice } from "../components/PollStoppedNotice";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import type { BidState } from "./bidState";
import { BidRow } from "./BidRow";
import type { BidList } from "./useBidList";

// What Home and Bids show the same way: the rows, a first read that failed,
// and a list that may be out of date. One place, so the two pages cannot word
// them differently.

export function BidRows({
  bids,
  states,
  myId,
}: {
  bids: readonly BidListItemResponse[];
  states: readonly BidState[];
  myId: string | null;
}) {
  return (
    <ul className="bid-list">
      {bids.map((bid, i) => (
        <BidRow key={bid.id} bid={bid} state={states[i]} myId={myId} />
      ))}
    </ul>
  );
}

// Nothing was ever read, so there is nothing to show under it.
export function FirstReadFailed({ page, list }: { page: string; list: BidList }) {
  const status = list.failed?.status ?? null;
  return (
    <div className="list-trouble">
      <Notice variant="failed" alert>
        {page} could not be read{status === null ? "" : ` (${status})`}.
      </Notice>
      <Button variant="secondary" onClick={list.checkAgain}>
        Try again
      </Button>
    </div>
  );
}

// The list on screen is the last one read: a later read failed, or the poll
// stopped watching it.
export function ListNotices({ page, list }: { page: string; list: BidList }) {
  if (list.staleSince !== null) {
    return (
      <div className="action-row">
        <Notice variant="warning" status>
          {page} could not be read again. What you see may be out of date.
        </Notice>
        <Button variant="quiet" onClick={list.checkAgain}>
          Check again
        </Button>
      </div>
    );
  }
  if (list.stopped) return <PollStoppedNotice what="your bids" onCheckAgain={list.checkAgain} />;
  return null;
}
