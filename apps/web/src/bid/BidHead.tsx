import { Link } from "react-router-dom";
import type { BidListItemResponse } from "../api/client";
import type { Holder } from "../home/bidState";
import { clientAndValue } from "../home/homeWords";
import { headWords } from "./bidWords";
import { EDIT_TITLE } from "./editWords";

// The top of the Bid page: which bid, and how long is left. The bid's name is
// the page's <h1>, small, because it is the page's name and does not change;
// what the page has to say today is the large line under it
// (WhatHappensNow.tsx). At the right, the days left, then the due date in
// full with "IST".

interface BidHeadProps {
  bid: BidListItemResponse;
  holder: Holder;
  // A person who may change the bid's details, on an open bid and a closed one.
  mayEdit: boolean;
  now?: Date;
}

export function BidHead({ bid, holder, mayEdit, now }: BidHeadProps) {
  const head = headWords(bid, holder, now);
  const meta = [clientAndValue(bid), bid.tender_number].filter(Boolean).join(" · ");
  const tone = head.tone === "figure" ? "" : ` bid-head__days--${head.tone}`;
  return (
    <div className="bid-head">
      <div className="bid-head__which">
        <h1 className="bid-head__name">{bid.name}</h1>
        <p className="bid-head__meta">{meta}</p>
        {mayEdit && (
          <Link className="bid-head__edit" to={`/tenders/${bid.id}/edit`}>
            {EDIT_TITLE}
          </Link>
        )}
      </div>
      {head.days !== null && (
        <p className="bid-head__when">
          <strong className={`bid-head__days${tone}`}>{head.days}</strong>
          {head.due !== null && <span className="bid-head__due">{head.due}</span>}
        </p>
      )}
    </div>
  );
}
