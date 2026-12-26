import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Ref } from "react";
import { useParams } from "react-router-dom";
import { getBidHistory } from "../api/client";
import type { BidHistoryEntry, BidListItemResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { BackToBid } from "../bid/BackToBid";
import { BidLoading, BidNotHere, BidNotOpened } from "../bid/BidTrouble";
import { CHECK_AGAIN } from "../bid/bidWords";
import { HistoryMark } from "../bid/HistoryMark";
import {
  EARLIER_FAILED,
  HISTORY_EMPTY,
  HISTORY_FAILED,
  HISTORY_TITLE,
  SHOWING_EARLIER,
  SHOW_EARLIER,
  earlierCame,
  entryTime,
  historyWords,
} from "../bid/historyWords";
import { useFocusKept } from "../bid/useFocusKept";
import { useOneBid } from "../bid/useOneBid";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { formatDayOf, formatLetterDate, formatWeekday } from "../format/date";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import "./BidHistory.css";

// The full history, at /tenders/:tenderId/history (DESIGN.md, Screen patterns:
// Full history): everything people and TenderOS did on the bid, newest first,
// under the day it was done in India. A decision, how the bid stands and a run
// starting or ending are large; everything else is small, with what it was
// done to under it (bid/historyWords.ts).
//
// It opens on the newest 20 entries, and "Show earlier" adds the 20 before
// them. The api's pages end where an entry ends, not where a day does, so the
// days are made from everything read so far: one that goes on in the next
// page stays under one heading. The page does not read again by itself.

export function BidHistory() {
  const { tenderId } = useParams<{ tenderId: string }>();
  // Another bid in the address starts afresh.
  return tenderId ? <BidHistoryOf key={tenderId} tenderId={tenderId} /> : null;
}

function BidHistoryOf({ tenderId }: { tenderId: string }) {
  const { bid, gone, failed, readAgain } = useOneBid(tenderId);
  const pages = usePages(tenderId);
  if (gone) return <BidNotHere />;
  if (bid === null) return failed ? <BidNotOpened onCheckAgain={readAgain} /> : <BidLoading />;
  return <HistoryPage bid={bid} pages={pages} />;
}

interface Pages {
  // Null until the first answer.
  entries: readonly BidHistoryEntry[] | null;
  // There is an earlier part.
  more: boolean;
  // "Show earlier" has just brought the last part: that part's first entry.
  endsWith: string | null;
  busy: boolean;
  // The last read failed; what was read before it stays.
  failed: boolean;
  // Reads the first part, or the next. What it brought; null when it failed.
  read: () => Promise<{ came: readonly BidHistoryEntry[]; more: boolean } | null>;
}

interface Held {
  entries: readonly BidHistoryEntry[] | null;
  cursor: string | null;
  endsWith: string | null;
}

function usePages(tenderId: string): Pages {
  const [held, setHeld] = useState<Held>({ entries: null, cursor: null, endsWith: null });
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const { entries, cursor, endsWith } = held;

  const read = useCallback(async () => {
    setBusy(true);
    setFailed(false);
    try {
      const page = await getBidHistory(tenderId, cursor ?? undefined);
      setHeld({
        entries: [...(entries ?? []), ...page.entries],
        cursor: page.next_cursor,
        endsWith:
          entries !== null && page.next_cursor === null ? (page.entries[0]?.id ?? null) : null,
      });
      return { came: page.entries, more: page.next_cursor !== null };
    } catch {
      setFailed(true);
      return null;
    } finally {
      setBusy(false);
    }
  }, [tenderId, entries, cursor]);

  // The first part, once.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void read();
  }, [read]);

  return { entries, more: cursor !== null, endsWith, busy, failed, read };
}

function HistoryPage({ bid, pages }: { bid: BidListItemResponse; pages: Pages }) {
  usePageTitle(HISTORY_TITLE);
  const { meResponse } = useAuth();
  const myId = meResponse?.user.id ?? null;
  const announce = useAnnounce();
  const { entries, more, endsWith, busy, failed, read } = pages;

  // "Show earlier" goes with the last part, so focus moves to where the
  // reading goes on: that part's first entry. Before the page's own keeper,
  // which would send it to the title.
  const goOnAt = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (endsWith !== null) goOnAt.current?.focus();
  }, [endsWith]);
  const title = useRef<HTMLHeadingElement>(null);
  const keepsFocus = useFocusKept(title);

  async function showEarlier() {
    const answer = await read();
    if (answer !== null) announce(earlierCame(answer.came, answer.more));
  }

  return (
    <main className="bid-history" {...keepsFocus.handlers}>
      <div className="bid-history__head">
        <BackToBid bidId={bid.id} name={bid.name} />
        <h1 ref={title} tabIndex={-1}>
          {HISTORY_TITLE}
        </h1>
      </div>

      {entries === null ? (
        failed ? (
          <Trouble words={HISTORY_FAILED} onCheckAgain={read} />
        ) : (
          <div className="bid-history__wait" aria-busy="true">
            <SkeletonLines lines={6} />
          </div>
        )
      ) : entries.length === 0 ? (
        <p>{HISTORY_EMPTY}</p>
      ) : (
        <div>
          {byDay(entries).map((day) => (
            <section key={day.key} className="bid-history__day" aria-labelledby={day.key}>
              <h2 id={day.key}>
                {formatDayOf(day.at)} <span>{formatWeekday(day.at)}</span>
              </h2>
              <ul>
                {day.entries.map((entry) => (
                  <Entry
                    key={entry.id}
                    entry={entry}
                    myId={myId}
                    at={entry.id === endsWith ? goOnAt : undefined}
                  />
                ))}
              </ul>
            </section>
          ))}
          {(more || failed) && (
            <div className="bid-history__earlier">
              {failed && (
                <Notice variant="warning" status>
                  {EARLIER_FAILED}
                </Notice>
              )}
              <Button
                variant="secondary"
                busy={busy}
                busyLabel={SHOWING_EARLIER}
                onClick={showEarlier}
              >
                {SHOW_EARLIER}
              </Button>
            </div>
          )}
        </div>
      )}
    </main>
  );
}

function Trouble({ words, onCheckAgain }: { words: string; onCheckAgain: () => Promise<unknown> }) {
  return (
    <div className="bid-history__trouble">
      <Notice variant="warning" status>
        {words}
      </Notice>
      <Button variant="text" onClick={onCheckAgain}>
        {CHECK_AGAIN}
      </Button>
    </div>
  );
}

interface EntryProps {
  entry: BidHistoryEntry;
  myId: string | null;
  // Where focus goes when the last part has come.
  at?: Ref<HTMLLIElement>;
}

function Entry({ entry, myId, at }: EntryProps) {
  const { who, did, why, more, large } = historyWords(entry, myId);
  return (
    <li
      className={`bid-history__entry${large ? " bid-history__entry--large" : ""}`}
      ref={at}
      tabIndex={at === undefined ? undefined : -1}
    >
      <HistoryMark actor={entry.actor} filled={large} size="large" />
      <div className="bid-history__said">
        <div className="bid-history__words">
          <p className="bid-history__did">
            {who !== null && <b>{who} </b>}
            {did}
          </p>
          {why !== null && <p>{why}</p>}
          {more !== null && <p>{more}</p>}
        </div>
        <span className="bid-history__when">{entryTime(entry)}</span>
      </div>
    </li>
  );
}

interface Day {
  key: string;
  at: string;
  entries: BidHistoryEntry[];
}

// Entries under the day of their newest row in India.
function byDay(entries: readonly BidHistoryEntry[]): Day[] {
  const days: Day[] = [];
  for (const entry of entries) {
    const key = `day-${formatLetterDate(new Date(entry.at)).replaceAll(" ", "-")}`;
    const last = days.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else days.push({ key, at: entry.at, entries: [entry] });
  }
  return days;
}
