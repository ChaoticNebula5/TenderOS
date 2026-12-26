import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "../components/ui/Button";
import { buttonClassName } from "../components/ui/buttonClassName";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { usePageTitle } from "../shell/usePageTitle";
import { CHECK_AGAIN, LOADING_FAILED, NOT_HERE } from "./bidWords";
import "../routes/Bid.css";

// A bid's page with no bid to show: loading, could not be opened, not here.
// The Bid page, Edit details and the full history each start with one of
// these, so a bid that is not here reads the same on all three.

// No heading yet, so the tab reads "TenderOS".
export function BidLoading() {
  return (
    <main className="bid" aria-busy="true">
      <div className="bid-wait">
        <SkeletonLines lines={4} />
      </div>
    </main>
  );
}

export function BidNotOpened({ onCheckAgain }: { onCheckAgain: () => Promise<void> }) {
  usePageTitle(LOADING_FAILED.title);
  const [checking, setChecking] = useState(false);
  return (
    <main className="bid">
      <div className="bid-trouble">
        <h1>{LOADING_FAILED.title}</h1>
        <p>{LOADING_FAILED.words}</p>
        <Button
          variant="secondary"
          busy={checking}
          busyLabel="Checking"
          onClick={async () => {
            setChecking(true);
            await onCheckAgain();
            setChecking(false);
          }}
        >
          {CHECK_AGAIN}
        </Button>
      </div>
    </main>
  );
}

// Not there, or in an organisation this person is not in: the same to them.
export function BidNotHere() {
  usePageTitle(NOT_HERE.title);
  return (
    <main className="bid">
      <div className="bid-trouble">
        <h1>{NOT_HERE.title}</h1>
        <p>{NOT_HERE.words}</p>
        <Link to="/bids" className={buttonClassName("secondary")}>
          {NOT_HERE.link}
        </Link>
      </div>
    </main>
  );
}
