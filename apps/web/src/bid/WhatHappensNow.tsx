import type { ReactNode, RefObject } from "react";
import { Link } from "react-router-dom";
import type { GateResponse } from "../api/client";
import { CancelRunControl } from "../components/CancelRunControl";
import { Button } from "../components/ui/Button";
import { buttonClassName } from "../components/ui/buttonClassName";
import { Notice } from "../components/ui/Notice";
import { Pill } from "../components/ui/Pill";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { Tally } from "../components/ui/Tally";
import { CHECK_AGAIN, CHECK_FAILED, CHECK_RUNNING, KNOWLEDGE_LINK, PART_FAILED } from "./bidWords";
import type { Act, BidButton, NowWords, Rich } from "./bidWords";
import { END_ACT } from "./closeWords";
import { DOWNLOADING, MAKING } from "./packWords";
import { SpendDecision } from "./SpendDecision";
import { Whole } from "./Whole";

// The Bid page's second part: whose move it is, and what it is. The large
// line, the sentence, the progress or the tally, the buttons, and what is
// said under them; the panel it rests on sits beside it, as this section's
// child.
//
// bidWords.ts wrote every word; the page (routes/Bid.tsx) does what a button
// asks. This file only lays them out:
//
// - the large line is the section's heading, an <h2>, and takes focus when the
//   element that had it leaves the page (useFocusKept.ts);
// - a button is keyed by its words, so a button that becomes another one is
//   a new element, and focus never stays on words that changed under it.

const BUSY: Partial<Record<Act, string>> = {
  start: "Starting the run",
  make_pack: MAKING,
  download_pack: DOWNLOADING,
  mark_submitted: END_ACT.mark_submitted.busy,
  mark_won: END_ACT.mark_won.busy,
  mark_lost: END_ACT.mark_lost.busy,
  reopen: END_ACT.reopen.busy,
};

interface WhatHappensNowProps {
  words: NowWords;
  // The large line, for the page to focus and to describe.
  line: RefObject<HTMLHeadingElement | null>;
  // The buttons the page is working on: a pack can be on its way while a
  // person presses another.
  busy: readonly Act[];
  onAct: (act: Act) => void;
  // Why the last press did nothing; read out when it appears.
  trouble: string | null;
  // The question a button asked ("Remove ...?"), or a closed bid's choices
  // (StatusChoices.tsx), under the buttons.
  question: ReactNode;
  // Those choices are open: their button says so.
  choosing: boolean;
  // The open spend cap review. Null until the reviews are read.
  spendGate: GateResponse | null;
  reviewsFailed: boolean;
  onCheckAgain: () => void;
  // Reads again what could not be read: the pack, or what blocks the sign-off.
  onReadUnread: () => void;
  onDecided: () => void;
  // The run "Cancel this run" would cancel.
  runId: string | null;
  onCancelled: () => Promise<void>;
  // A background check after a change to the bid's knowledge.
  check: "running" | "failed" | null;
  knowledgeTo: string;
  // The panel beside it.
  children: ReactNode;
}

const rich = (parts: Rich) =>
  parts.map((part, at) =>
    typeof part === "string" ? (
      <Whole key={at} words={part} />
    ) : (
      <b key={at}>
        <Whole words={part.b} />
      </b>
    ),
  );

const isSpend = (button: BidButton) =>
  button.kind === "act" && (button.act === "approve_spend" || button.act === "stop_bid");

export function WhatHappensNow({
  words,
  line,
  busy,
  onAct,
  trouble,
  question,
  choosing,
  spendGate,
  reviewsFailed,
  onCheckAgain,
  onReadUnread,
  onDecided,
  runId,
  onCancelled,
  check,
  knowledgeTo,
  children,
}: WhatHappensNowProps) {
  const { buttons, held, progress } = words;
  const spend = buttons.filter(isSpend);
  const others = buttons.filter((button) => !isSpend(button));
  const approve = spend.find((one) => one.kind === "act" && one.act === "approve_spend");
  const stop = spend.find((one) => one.kind === "act" && one.act === "stop_bid");
  const hasSentence = words.pill !== null || words.sentence.length > 0;
  // What a screen reader says with the start button: why it is held, and any
  // file of this tab's that a run started now would not read.
  const startSaid =
    [held !== null ? "bid-now-held" : null, words.notAdded !== null ? "bid-now-not-added" : null]
      .filter((id) => id !== null)
      .join(" ") || undefined;

  // What the large line rests on is still being read. It has no line yet, so
  // no heading and nothing to focus.
  if (words.waiting) {
    return (
      <div className="bid-now" aria-busy="true">
        <div className="bid-now__say">
          <SkeletonLines lines={4} />
        </div>
      </div>
    );
  }

  return (
    <section className="bid-now" aria-labelledby="bid-now-line">
      <div className="bid-now__say">
        <h2 id="bid-now-line" ref={line} tabIndex={-1} className="bid-now__line">
          <Whole words={words.line.before} />
          {words.line.marked !== null && (
            <mark className="bid-now__marked">
              <Whole words={words.line.marked} />
            </mark>
          )}
          <Whole words={words.line.after} />
        </h2>

        {progress !== null && (
          <div className="bid-now__measure">
            <p className="bid-now__progress-words">{rich(progress.words)}</p>
            <div
              role="progressbar"
              aria-label="Parts of the tender read"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
            >
              <svg
                className="bid-now__bar"
                width="100%"
                height="8"
                aria-hidden="true"
                focusable="false"
              >
                <rect className="bid-now__bar-all" width="100%" height="8" />
                <rect
                  className="bid-now__bar-done"
                  width={`${(progress.done / progress.total) * 100}%`}
                  height="8"
                />
              </svg>
            </div>
          </div>
        )}

        {hasSentence && (
          <p className="bid-now__sentence">
            {words.pill !== null && <Pill tone={words.pill.tone}>{words.pill.words}</Pill>}
            {rich(words.sentence)}
          </p>
        )}

        {words.tally !== null && (
          <div className="bid-now__measure">
            <Tally parts={words.tally} />
          </div>
        )}

        {check !== null && (
          <p className="bid-now__check">
            {check === "running" ? (
              <>
                <Pill tone="slate" working>
                  Checking
                </Pill>
                <span>{CHECK_RUNNING}</span>
              </>
            ) : (
              <>
                <Pill tone="alarm">Not applied</Pill>
                <span>
                  {CHECK_FAILED} <Link to={knowledgeTo}>{KNOWLEDGE_LINK.words}</Link>
                </span>
              </>
            )}
          </p>
        )}

        {(others.length > 0 || held !== null) && (
          <div className="bid-now__buttons">
            {others.map((button) =>
              button.kind === "link" ? (
                <Link
                  key={button.words}
                  to={button.to}
                  className={buttonClassName(button.primary ? "primary" : "secondary")}
                >
                  {button.words}
                </Link>
              ) : (
                <Button
                  key={button.words}
                  variant={button.text ? "text" : button.primary ? "primary" : "secondary"}
                  busy={busy.includes(button.act)}
                  busyLabel={BUSY[button.act]}
                  aria-describedby={button.act === "start" ? startSaid : undefined}
                  aria-expanded={button.act === "change_status" ? choosing : undefined}
                  onClick={() => onAct(button.act)}
                >
                  {button.words}
                </Button>
              ),
            )}
            {held !== null && (
              <p id="bid-now-held" className="bid-now__held">
                {held.words}
                {held.to !== null && (
                  <>
                    {" "}
                    <Link to={held.to}>See the documents</Link>
                  </>
                )}
              </p>
            )}
          </div>
        )}

        {approve !== undefined &&
          stop !== undefined &&
          (spendGate !== null ? (
            <SpendDecision
              key={spendGate.gate_id}
              gate={spendGate}
              approveWords={approve.words}
              stopWords={stop.words}
              onDecided={onDecided}
            />
          ) : (
            // The decision needs the review itself, which the reviews read
            // brings. Until it has, there is no button that could do nothing.
            reviewsFailed && (
              <p className="bid-now__trouble">
                <span>{PART_FAILED}</span>
                <Button variant="text" onClick={onCheckAgain}>
                  {CHECK_AGAIN}
                </Button>
              </p>
            )
          ))}

        {question}

        {trouble !== null && (
          <div className="bid-now__trouble">
            <Notice variant="failed" alert>
              {trouble}
            </Notice>
          </div>
        )}

        {words.notAdded !== null && (
          <p id="bid-now-not-added" className="bid-now__under">
            {words.notAdded}
          </p>
        )}
        {words.under !== null && <p className="bid-now__under">{words.under}</p>}
        {words.unread !== null && (
          <div className="bid-now__trouble">
            <Notice variant="warning" status>
              {words.unread}
            </Notice>
            <Button variant="text" onClick={onReadUnread}>
              {CHECK_AGAIN}
            </Button>
          </div>
        )}

        {words.still !== null && (
          <div className="bid-now__trouble">
            <Notice variant="warning">{words.still}</Notice>
          </div>
        )}
        {words.cancel !== null && runId !== null && (
          <CancelRunControl
            runId={runId}
            started={words.cancel.started}
            onCancelled={onCancelled}
          />
        )}
      </div>
      {children}
    </section>
  );
}
