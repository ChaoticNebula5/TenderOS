import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ApiError, apiErrorCode, createWorkflowRun, removeDocument } from "../api/client";
import type { BidListItemResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { BidHead } from "../bid/BidHead";
import { BidLinks } from "../bid/BidLinks";
import { bidMoment } from "../bid/bidMoment";
import { BidPanel } from "../bid/BidPanel";
import {
  CHECK_AGAIN,
  LOADING_FAILED,
  NOT_HERE,
  POLL_STOPPED,
  STALE,
  START_FAILED,
  START_NEEDS_FILES,
  START_NOT_ALLOWED,
  firstFailed,
  notRemovedFor,
  nowWords,
  removeQuestion,
  said,
  stillSending,
  whoMay,
} from "../bid/bidWords";
import type { Act, WordFacts } from "../bid/bidWords";
import { BidTrail } from "../bid/BidTrail";
import { checkedOnce, latest, trail } from "../bid/trail";
import { useBackgroundCheck } from "../bid/useBackgroundCheck";
import { useBidOrganisation } from "../bid/useBidOrganisation";
import { useBidReads } from "../bid/useBidReads";
import type { BidReads } from "../bid/useBidReads";
import { useFocusKept } from "../bid/useFocusKept";
import { WhatHappensNow } from "../bid/WhatHappensNow";
import { Button } from "../components/ui/Button";
import { buttonClassName } from "../components/ui/buttonClassName";
import { Confirm } from "../components/ui/Confirm";
import { Notice } from "../components/ui/Notice";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { firstName } from "../format/firstName";
import { useRoleTableOnce } from "../organisation/roleTableOnce";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import { ACCEPT } from "../uploads/uploadLimit";
import { useUploads } from "../uploads/uploadsContext";
import { thisRun } from "../uploads/uploadWords";
import "./Bid.css";

// The page every bid opens on (/tenders/:tenderId; DESIGN.md, "Bid page").
// Five parts, in this order: which bid and how long is left, whose move it
// is, what that rests on, the bid from start to finish, and two links.
//
// The page decides nothing about words: bid/bidMoment.ts says which case it
// is, bid/bidWords.ts and bid/trail.ts say it, and the parts lay it out. What
// is the page's own:
//
// - its reads (bid/useBidReads.ts), and the cases with no bid to show:
//   loading, the first read failing, a bid that is not here;
// - what a button does: choosing files, starting the run, replacing or
//   removing a file that could not be read;
// - one announcement when the large line changes, and none for a round that
//   changes nothing.

export function Bid() {
  const { tenderId } = useParams<{ tenderId: string }>();
  // Another bid in the address starts afresh: its own reads, nothing kept.
  return tenderId ? <BidOf key={tenderId} tenderId={tenderId} /> : null;
}

function BidOf({ tenderId }: { tenderId: string }) {
  const reads = useBidReads(tenderId);
  if (reads.gone) return <NotHere />;
  if (reads.bid === null) {
    return reads.failed === null ? <Loading /> : <NotOpened onCheckAgain={reads.readNow} />;
  }
  return <BidPage bid={reads.bid} reads={reads} />;
}

// No heading yet, so the tab reads "TenderOS".
function Loading() {
  return (
    <main className="bid" aria-busy="true">
      <div className="bid-wait">
        <SkeletonLines lines={4} />
      </div>
    </main>
  );
}

function NotOpened({ onCheckAgain }: { onCheckAgain: () => Promise<void> }) {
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
function NotHere() {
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

const NO_FILES: ReadonlySet<string> = new Set();

function BidPage({ bid, reads }: { bid: BidListItemResponse; reads: BidReads }) {
  const { gates, tasks, readNow, readSoon } = reads;
  // In the bid's own organisation, from the first paint.
  const { actions } = useBidOrganisation(bid.organization_id);
  const { meResponse } = useAuth();
  const uploads = useUploads();
  const roles = useRoleTableOnce();
  const announce = useAnnounce();
  usePageTitle(bid.name);

  const myId = meResponse?.user.id ?? null;
  const name = meResponse ? firstName(meResponse.user.display_name) : null;
  const batch = uploads?.batches.find((one) => one.tenderId === bid.id) ?? null;

  // This tab's files that reached the bid. The page reads again as they do:
  // at the next round while others still go, and at once when the last has
  // ended. Until that last read has answered, the page still counts as
  // sending, so it never shows the bid as it was before the files.
  const going = stillSending(batch);
  const arrived =
    batch === null
      ? 0
      : batch.files.filter((file) => file.at.step === "added" || file.at.step === "already").length;
  const [readFor, setReadFor] = useState(arrived);
  // The batch was put away: the next one counts from its own start.
  if (arrived < readFor) setReadFor(arrived);
  useEffect(() => {
    if (arrived <= readFor) return;
    if (going) {
      void readSoon();
      return;
    }
    let here = true;
    void readNow().then(() => {
      if (here) setReadFor(arrived);
    });
    return () => {
      here = false;
    };
  }, [arrived, readFor, going, readNow, readSoon]);
  const sending = going || arrived > readFor;

  // A file this page removed, until the documents are read without it.
  const [removed, setRemoved] = useState(NO_FILES);
  const docs = useMemo(
    () => (reads.docs === null ? null : reads.docs.filter((doc) => !removed.has(doc.id))),
    [reads.docs, removed],
  );

  const { moment, holder } = bidMoment(bid, actions, { sending, tasks });
  const facts: WordFacts = { bid, moment, holder, actions, name, myId, docs, gates, batch, roles };
  const words = nowWords(facts);
  const groups = trail({
    bid,
    holder,
    moment,
    gates,
    docs,
    actions,
    myId,
    sending:
      moment.kind === "sending" && batch !== null
        ? {
            arrived: thisRun(batch).filter(
              (file) => file.at.step === "added" || file.at.step === "already",
            ).length,
            of: thisRun(batch).length,
          }
        : null,
    signers: whoMay(roles, "final_readiness_approval"),
  });

  // While this tab's files go, the page's own panel shows them, and the line
  // under the header leaves the bid out. Before paint, so they never show in
  // both places.
  const show = uploads?.show;
  const showsFiles = words.panel.kind === "uploads";
  useLayoutEffect(() => {
    if (showsFiles && show !== undefined) return show(bid.id);
  }, [showsFiles, show, bid.id]);

  // One thing is said when the large line changes; nothing for a count that
  // moves, and nothing for the line the page opened on.
  const line = said(words.line);
  const lastSaid = useRef(line);
  useEffect(() => {
    if (lastSaid.current === line) return;
    lastSaid.current = line;
    announce(line);
  }, [line, announce]);

  const lineRef = useRef<HTMLHeadingElement>(null);
  const keepsFocus = useFocusKept(lineRef);
  const chooser = useRef<HTMLInputElement>(null);
  const replacer = useRef<HTMLInputElement>(null);
  const target = { tenderId: bid.id, bidName: bid.name, organizationId: bid.organization_id };
  const failed = firstFailed(docs);

  const [busy, setBusy] = useState<Act | null>(null);
  // Why the last press did nothing, and the line it was said under: it goes
  // when the page moves on.
  const [refused, setRefused] = useState<{ words: string; under: string } | null>(null);
  const trouble = refused !== null && refused.under === line ? refused.words : null;

  // One key for one try: a press whose answer was lost is sent again as the
  // same start, and the api starts one run.
  const startKey = useRef<string | null>(null);
  async function start() {
    setRefused(null);
    setBusy("start");
    startKey.current ??= crypto.randomUUID();
    try {
      await createWorkflowRun(bid.id, startKey.current);
      startKey.current = null;
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      if (status !== null) startKey.current = null;
      // A run is going already (another tab, another person): nothing went
      // wrong, and the read below shows that run.
      if (apiErrorCode(err) !== "WORKFLOW_RUN_ACTIVE") {
        const why =
          status === 409 ? START_NEEDS_FILES : status === 403 ? START_NOT_ALLOWED : START_FAILED;
        setRefused({ words: why, under: line });
      }
    }
    await readNow();
    setBusy(null);
  }

  // "Remove it" asks first.
  const [asking, setAsking] = useState<{ id: string; filename: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [notRemoved, setNotRemoved] = useState<string | null>(null);
  async function remove() {
    if (asking === null) return;
    setNotRemoved(null);
    setRemoving(true);
    try {
      await removeDocument(asking.id);
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      setNotRemoved(notRemovedFor(status, apiErrorCode(err)));
      setRemoving(false);
      // The api answered: the page shows the file as it is now.
      if (status !== null) void readNow();
      return;
    }
    await readNow();
    setRemoved((before) => new Set(before).add(asking.id));
    setRemoving(false);
    setAsking(null);
  }

  function act(what: Act) {
    switch (what) {
      case "choose":
      case "add":
        chooser.current?.click();
        return;
      case "replace":
        replacer.current?.click();
        return;
      case "remove":
        if (failed !== null) setAsking({ id: failed.id, filename: failed.filename });
        return;
      case "start":
        // Held: the button stays, says why beside it, and a press says it.
        if (words.held !== null) announce(words.held.words);
        else void start();
        return;
      case "approve_spend":
      case "stop_bid":
        // The spend cap's own part decides these (bid/SpendDecision.tsx).
        return;
    }
  }

  const question = asking !== null && (
    <Confirm
      question={removeQuestion(asking.filename).question}
      confirmLabel={removeQuestion(asking.filename).confirm}
      busyLabel={removeQuestion(asking.filename).busy}
      keepLabel={removeQuestion(asking.filename).keep}
      busy={removing}
      error={notRemoved}
      onConfirm={remove}
      onKeep={() => {
        setAsking(null);
        setNotRemoved(null);
      }}
    >
      {removeQuestion(asking.filename).consequence}
    </Confirm>
  );

  // The open spend cap review, as the reviews read has it.
  const cap = gates === null ? null : latest(gates, "cost_budget");
  const spendGate =
    cap !== null && cap.status === "pending" && cap.gate_id === bid.open_gate?.gate_id ? cap : null;

  // Compliance has been checked at least once: answers exist, so a change to
  // the bid's knowledge can bear on them, and the map has something in it.
  // With the reviews not read, the run's step still says so (bid/trail.ts).
  const complianceChecked = checkedOnce(bid, gates);
  const background = useBackgroundCheck(
    bid.id,
    complianceChecked && holder !== "signed_off" && holder !== "closed",
  );
  // The page stopped asking by itself: the bid's own poll, or the background
  // check's. One notice for both, and its "Check again" reads both.
  const stopped = reads.stopped || background.stopped;
  const checkAgain = () => {
    if (background.stopped) background.checkAgain();
    return readNow();
  };

  return (
    <main className="bid" {...keepsFocus}>
      <BidHead bid={bid} holder={holder} />

      {reads.stale ? (
        <div className="bid-notice">
          <Notice variant="warning" status>
            {STALE}
          </Notice>
          <Button variant="text" onClick={readNow}>
            {CHECK_AGAIN}
          </Button>
        </div>
      ) : (
        stopped && (
          <div className="bid-notice">
            <Notice variant="info" status>
              {POLL_STOPPED}
            </Notice>
            <Button variant="text" onClick={checkAgain}>
              {CHECK_AGAIN}
            </Button>
          </div>
        )
      )}

      <WhatHappensNow
        words={words}
        line={lineRef}
        busy={busy}
        onAct={act}
        trouble={trouble}
        question={question}
        spendGate={spendGate}
        reviewsFailed={reads.gatesFailed}
        onCheckAgain={readNow}
        onDecided={() => void readNow()}
        runId={bid.run?.id ?? null}
        onCancelled={readNow}
        check={background.check}
        knowledgeTo={`/tenders/${bid.id}/knowledge-selections`}
      >
        <BidPanel
          panel={words.panel}
          facts={facts}
          docsFailed={reads.docsFailed}
          gatesFailed={reads.gatesFailed}
          onFiles={(files) => uploads?.add(target, files)}
          onRetry={(id) => uploads?.retry(id)}
          onCheckAgain={readNow}
        />
      </WhatHappensNow>

      <div className="bid-lower">
        <BidTrail groups={groups} reviewsFailed={reads.gatesFailed} onCheckAgain={readNow} />
        <BidLinks bidId={bid.id} complianceChecked={complianceChecked} />
      </div>

      <input
        ref={chooser}
        type="file"
        multiple
        accept={ACCEPT}
        hidden
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // The same file chosen again is a change too.
          event.target.value = "";
          if (files.length > 0) uploads?.add(target, files);
        }}
      />
      <input
        ref={replacer}
        type="file"
        accept={ACCEPT}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file !== undefined && failed !== null) {
            uploads?.replace(target, { id: failed.id, filename: failed.filename }, file);
          }
        }}
      />
    </main>
  );
}
