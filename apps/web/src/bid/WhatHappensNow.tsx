import type { ReactNode, RefObject } from "react";
import { Link } from "react-router-dom";
import type { GateResponse } from "../api/client";
import { CancelRunControl } from "../components/CancelRunControl";
import { Button } from "../components/ui/Button";
import { buttonClassName } from "../components/ui/buttonClassName";
import { Notice } from "../components/ui/Notice";
import { Pill } from "../components/ui/Pill";
import { Tally } from "../components/ui/Tally";
import { CHECK_AGAIN, CHECK_FAILED, CHECK_RUNNING, KNOWLEDGE_LINK, PART_FAILED } from "./bidWords";
import type { Act, BidButton, NowWords, Rich } from "./bidWords";
import { SpendDecision } from "./SpendDecision";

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
};

interface WhatHappensNowProps {
  words: NowWords;
  // The large line, for the page to focus and to describe.
  line: RefObject<HTMLHeadingElement | null>;
  // The button the page is working on.
  busy: Act | null;
  onAct: (act: Act) => void;
  // Why the last press did nothing; read out when it appears.
  trouble: string | null;
  // The question a button asked ("Remove ...?"), under the buttons.
  question: ReactNode;
  // The open spend cap review. Null until the reviews are read.
  spendGate: GateResponse | null;
  reviewsFailed: boolean;
  onCheckAgain: () => void;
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
  parts.map((part, at) => (typeof part === "string" ? part : <b key={at}>{part.b}</b>));

const isSpend = (button: BidButton) =>
  button.kind === "act" && (button.act === "approve_spend" || button.act === "stop_bid");

export function WhatHappensNow({
  words,
  line,
  busy,
  onAct,
  trouble,
  question,
  spendGate,
  reviewsFailed,
  onCheckAgain,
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

  return (
    <section className="bid-now" aria-labelledby="bid-now-line">
      <div className="bid-now__say">
        <h2 id="bid-now-line" ref={line} tabIndex={-1} className="bid-now__line">
          {words.line.before}
          {words.line.marked !== null && (
            <mark className="bid-now__marked">{words.line.marked}</mark>
          )}
          {words.line.after}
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
                  variant={button.primary ? "primary" : "secondary"}
                  busy={busy === button.act}
                  busyLabel={BUSY[button.act]}
                  aria-describedby={button.act === "start" ? startSaid : undefined}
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
