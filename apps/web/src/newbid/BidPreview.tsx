import { useId } from "react";
import type { BidListItemResponse } from "../api/client";
import { BidRowParts } from "../home/BidRow";
import { bidState } from "../home/bidState";
import type { Actions } from "../home/bidState";
import { NO_NAME_YET, PREVIEW_LABEL } from "./newBidWords";
import "./BidPreview.css";

// "How it will look on Home": the bid being typed, drawn as Home's own row
// (DESIGN.md, Screen patterns: New bid). It is BidRowParts with a bid that is
// not saved yet (draftBid.ts), so bidState and homeWords choose its words as
// they will once it exists, and a change to the row changes this with it.
//
// It is a picture of the row, not the row: a plain box, not a link, with
// nothing in it that Tab stops at. There is no bid to open yet.

interface BidPreviewProps {
  bid: BidListItemResponse;
  can: Actions;
  myId: string | null;
  now?: Date;
}

export function BidPreview({ bid, can, myId, now }: BidPreviewProps) {
  const label = useId();
  return (
    <div className="bid-preview" role="group" aria-labelledby={label}>
      <p id={label} className="bid-preview__label">
        {PREVIEW_LABEL}
      </p>
      <div className="bid-row__box bid-preview__row">
        <BidRowParts
          bid={bid}
          state={bidState(bid, can)}
          myId={myId}
          now={now}
          noName={NO_NAME_YET}
        />
      </div>
    </div>
  );
}
