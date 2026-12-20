import { Link } from "react-router-dom";
import type { BidListItemResponse } from "../api/client";
import { PhaseBar } from "../components/ui/PhaseBar";
import { Pill } from "../components/ui/Pill";
import type { BidState } from "./bidState";
import { clientAndValue, deadlineWords, rowWords } from "./homeWords";
import "./BidRow.css";

// One bid in a list, on Home and on Bids: its name, client and value; how far
// it has come; who holds it; and its deadline. The whole row is one link to
// the bid, so it has no other control in it. Until the bid's own page is
// rebuilt, the link opens today's documents page at /tenders/:id.
//
// The link's name is everything in the row, the bid's name first, so a spec
// that finds a bid by `getByRole("link", { name })` still finds this row.

interface BidRowProps {
  bid: BidListItemResponse;
  state: BidState;
  myId: string | null;
  now?: Date;
}

export function BidRow({ bid, state, myId, now }: BidRowProps) {
  const words = rowWords(bid, state, myId);
  const deadline = deadlineWords(bid, state.holder, now);
  // "Deadline passed" and "No deadline set" are not figures: they are set as
  // the date line is.
  const daysClass = deadline.quiet
    ? "bid-row__date"
    : deadline.near
      ? "bid-row__days bid-row__days--near"
      : "bid-row__days";

  return (
    <li className="bid-row">
      <Link to={`/tenders/${bid.id}`} className="bid-row__link">
        <span className="bid-row__what">
          <span className="bid-row__name">{bid.name}</span>
          <span className="bid-row__meta">{clientAndValue(bid)}</span>
        </span>
        <span className="bid-row__phase">
          <PhaseBar phases={state.phases} label={words.phase} />
        </span>
        <span className="bid-row__state">
          <Pill tone={words.tone} working={words.working}>
            {words.pill}
          </Pill>
          {words.line !== null && <span className="bid-row__line">{words.line}</span>}
        </span>
        <span className="bid-row__deadline">
          {deadline.days !== null && <span className={daysClass}>{deadline.days}</span>}
          {deadline.date !== null && <span className="bid-row__date">{deadline.date}</span>}
        </span>
      </Link>
    </li>
  );
}
