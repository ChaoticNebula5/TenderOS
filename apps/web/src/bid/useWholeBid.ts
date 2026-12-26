import { useState } from "react";
import type { BidHistoryEntry, BidListItemResponse } from "../api/client";
import type { SignOffRead } from "./signOffNow";

// The bid the page shows, once everything its words rest on has been read.
//
// A closed bid's words need its history, a signed-off or a won one's its pack,
// and an open sign-off's the report of what blocks it. Those reads start only
// when the bid's own read says that it changed. Shown at once, the page would
// lose what it had, or say one thing and then another ("This bid was won.",
// then "You marked it won at 10:14 today.").
//
// So while they are out the page keeps the bid it last showed whole, with the
// history and the report that went with it, and moves on when they have ended,
// answered or not. Only a page that has shown nothing yet has loading lines.

interface Whole {
  bid: BidListItemResponse;
  entries: readonly BidHistoryEntry[] | null;
  signOff: SignOffRead;
}

export interface WholeBid extends Whole {
  // Nothing whole has been shown yet: loading lines.
  waiting: boolean;
  // What is shown is from before the last change.
  holding: boolean;
}

export function useWholeBid(
  latest: BidListItemResponse,
  // The history that belongs to it; null when it could not be read.
  entries: readonly BidHistoryEntry[] | null,
  signOff: SignOffRead,
  ready: boolean,
): WholeBid {
  const [shown, setShown] = useState<Whole | null>(null);
  // Set while rendering, so there is no frame in between.
  if (
    ready &&
    (shown === null ||
      shown.bid !== latest ||
      shown.entries !== entries ||
      shown.signOff !== signOff)
  ) {
    setShown({ bid: latest, entries, signOff });
  }
  if (ready || shown === null) {
    return { bid: latest, entries, signOff, waiting: !ready, holding: false };
  }
  return { ...shown, waiting: false, holding: true };
}
