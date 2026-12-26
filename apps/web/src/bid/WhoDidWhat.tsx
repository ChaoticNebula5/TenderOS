import { Link } from "react-router-dom";
import type { BidHistoryEntry } from "../api/client";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { CHECK_AGAIN } from "./bidWords";
import { HistoryMark } from "./HistoryMark";
import {
  FULL_HISTORY,
  HISTORY_EMPTY,
  HISTORY_FAILED,
  HISTORY_STALE,
  HISTORY_TITLE,
  entryDayAndTime,
  historyWords,
} from "./historyWords";
import type { BidHistoryNow } from "./useBidHistory";
import "./WhoDidWhat.css";

// "Who did what" on the Bid page: the newest four entries of its history, and
// the way to the rest. An entry here is one sentence with its day and time;
// what it was done to is on the full history (routes/BidHistory.tsx).

const NEWEST = 4;

interface WhoDidWhatProps {
  bidId: string;
  myId: string | null;
  history: BidHistoryNow;
}

export function WhoDidWhat({ bidId, myId, history }: WhoDidWhatProps) {
  const { entries, failed, readAgain } = history;
  return (
    <section
      className="who-did-what"
      aria-labelledby="who-did-what"
      aria-busy={(entries === null && !failed) || undefined}
    >
      <h2 id="who-did-what">{HISTORY_TITLE}</h2>
      {entries === null ? (
        !failed && <SkeletonLines lines={4} />
      ) : entries.length === 0 ? (
        <p>{HISTORY_EMPTY}</p>
      ) : (
        <ul className="who-did-what__entries">
          {entries.slice(0, NEWEST).map((entry) => (
            <Entry key={entry.id} entry={entry} myId={myId} />
          ))}
        </ul>
      )}
      {failed && (
        <div className="who-did-what__trouble">
          <Notice variant="warning" status>
            {entries === null ? HISTORY_FAILED : HISTORY_STALE}
          </Notice>
          <Button variant="text" onClick={readAgain}>
            {CHECK_AGAIN}
          </Button>
        </div>
      )}
      <Link className="who-did-what__all" to={`/tenders/${bidId}/history`}>
        {FULL_HISTORY}
      </Link>
    </section>
  );
}

function Entry({ entry, myId }: { entry: BidHistoryEntry; myId: string | null }) {
  const { who, did, why } = historyWords(entry, myId);
  return (
    <li className="who-did-what__entry">
      <HistoryMark actor={entry.actor} />
      <span className="who-did-what__said">
        {who !== null && <b>{who} </b>}
        {did}.{why !== null && ` ${why}`}
        <span className="who-did-what__when">{entryDayAndTime(entry)}</span>
      </span>
    </li>
  );
}
