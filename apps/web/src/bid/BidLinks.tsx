import { Link } from "react-router-dom";
import { KNOWLEDGE_LINK, linksUp } from "./bidWords";

// The last part of the Bid page: the two pages of a bid that are not a step
// of it. Each link has a second line that says what is behind it. The words
// are fixed; a count would cost a read each ("except 2 items you left out").
//
// Its own file because "Who did what" joins this column in the next PR.

interface BidLinksProps {
  bidId: string;
  // A compliance review has opened at least once: the map has something in it.
  complianceChecked: boolean;
}

export function BidLinks({ bidId, complianceChecked }: BidLinksProps) {
  const map = linksUp(complianceChecked);
  return (
    <nav className="bid-links" aria-label="More on this bid">
      <Link className="bid-links__link" to={`/tenders/${bidId}/knowledge-selections`}>
        <span className="bid-links__words">{KNOWLEDGE_LINK.words}</span>
        <span className="bid-links__more">{KNOWLEDGE_LINK.more}</span>
      </Link>
      <Link className="bid-links__link" to={`/tenders/${bidId}/graph`}>
        <span className="bid-links__words">{map.words}</span>
        <span className="bid-links__more">{map.more}</span>
      </Link>
    </nav>
  );
}
