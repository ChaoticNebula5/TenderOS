import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiError, apiErrorCode, createWorkflowRun, removeDocument } from "../api/client";
import type { BidListItemResponse, TenderStatus } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { arrivalOf } from "../bid/arrival";
import { BidHead } from "../bid/BidHead";
import { BidLinks } from "../bid/BidLinks";
import { bidMoment } from "../bid/bidMoment";
import { BidPanel } from "../bid/BidPanel";
import { BidLoading, BidNotHere, BidNotOpened } from "../bid/BidTrouble";
import {
  CHECK_AGAIN,
  POLL_STOPPED,
  STALE,
  START_BID_CLOSED,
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
import { closeBid } from "../bid/closeBid";
import { CHANGED_MEANWHILE, END_ACT, closeFailed, isEndAct } from "../bid/closeWords";
import { OPEN_FINAL_CHECK } from "../bid/editWords";
import { PACK_READY } from "../bid/packWords";
import { isAhead, signOffNow, signOffRead, signOffShows, waitsForCheck } from "../bid/signOffNow";
import { StatusChoices } from "../bid/StatusChoices";
import { STEP_PATH, checkedOnce, latest, trail } from "../bid/trail";
import { useBackgroundCheck } from "../bid/useBackgroundCheck";
import { historyShows, useBidHistory } from "../bid/useBidHistory";
import { useBidOrganisation } from "../bid/useBidOrganisation";
import { packShows, useBidPack } from "../bid/useBidPack";
import { useBidReads } from "../bid/useBidReads";
import type { BidReads } from "../bid/useBidReads";
import { useFocusKept } from "../bid/useFocusKept";
import { useCheckWatch, useSignOffReport } from "../bid/useSignOffReport";
import { useWholeBid } from "../bid/useWholeBid";
import { WhatHappensNow } from "../bid/WhatHappensNow";
import { WhoDidWhat } from "../bid/WhoDidWhat";
import type { EndAct } from "../bid/wordParts";
import { Button } from "../components/ui/Button";
import { buttonClassName } from "../components/ui/buttonClassName";
import { Confirm } from "../components/ui/Confirm";
import { Notice } from "../components/ui/Notice";
import { firstName } from "../format/firstName";
import { useRoleTableOnce } from "../organisation/roleTableOnce";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import { isActiveRunStatus } from "../status/runStatuses";
import { ACCEPT } from "../uploads/uploadLimit";
import { useUploads } from "../uploads/uploadsContext";
import { thisRun } from "../uploads/uploadWords";
import "./Bid.css";

// The page every bid opens on (/tenders/:tenderId; DESIGN.md, "Bid page").
// Six parts, in this order: which bid and how long is left, whose move it is,
// what that rests on, the bid from start to finish, who did what, and two
// links.
//
// The page decides nothing about words: bid/bidMoment.ts says which case it
// is, bid/bidWords.ts and bid/trail.ts say it, and the parts lay it out. What
// is the page's own:
//
// - its reads (bid/useBidReads.ts), and the cases with no bid to show:
//   loading, the first read failing, a bid that is not here;
// - when a changed bid is shown: once what its words rest on is read too
//   (bid/useWholeBid.ts);
// - what a button does: choosing files, starting the run, replacing or
//   removing a file that could not be read, the pack, and marking the bid
//   submitted, won or lost and opening it again;
// - one announcement when the large line changes, and none for a round that
//   changes nothing.

export function Bid() {
  const { tenderId } = useParams<{ tenderId: string }>();
  // Another bid in the address starts afresh: its own reads, nothing kept.
  return tenderId ? <BidOf key={tenderId} tenderId={tenderId} /> : null;
}

function BidOf({ tenderId }: { tenderId: string }) {
  const reads = useBidReads(tenderId);
  if (reads.gone) return <BidNotHere />;
  if (reads.bid === null) {
    return reads.failed === null ? <BidLoading /> : <BidNotOpened onCheckAgain={reads.readNow} />;
  }
  return <BidPage asRead={reads.bid} reads={reads} />;
}

const NO_FILES: ReadonlySet<string> = new Set();

// `asRead` is the bid as last read. What the page shows is `bid`, below: the
// two differ only while something its words rest on is still being read.
function BidPage({ asRead, reads }: { asRead: BidListItemResponse; reads: BidReads }) {
  const { gates, tasks, readNow, readSoon } = reads;
  // In the bid's own organisation, from the first paint.
  const { actions } = useBidOrganisation(asRead.organization_id);
  const { meResponse } = useAuth();
  const uploads = useUploads();
  const roles = useRoleTableOnce();
  const announce = useAnnounce();
  usePageTitle(asRead.name);

  const myId = meResponse?.user.id ?? null;
  const name = meResponse ? firstName(meResponse.user.display_name) : null;
  const batch = uploads?.batches.find((one) => one.tenderId === asRead.id) ?? null;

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

  // Who did what: read as the page opens, and when something it shows moved. A
  // closed bid's words wait for it, so there it is not held for files.
  const { status } = asRead;
  const closed = status !== "created";
  const history = useBidHistory(asRead.id, historyShows(asRead), sending && !closed, status);

  // The pack, only for a person whose role may see it, because the api refuses
  // the read to everybody else: the one who sends a signed-off bid in, and on
  // a won bid, where it stays to be downloaded.
  const signed = bidMoment(asRead, actions, { sending, tasks }).moment;
  const sendsIn = signed.kind === "signed" && signed.mine;
  const readsPack = sendsIn || (status === "won" && actions.has("view_submission_pack"));
  const pack = useBidPack(asRead.id, {
    read: readsPack,
    make: sendsIn,
    shows: packShows(asRead),
    onEnded: () => void history.readAgain(),
  });

  // What blocks an open sign-off, for the bid as it is.
  const signOffReport = useSignOffReport(asRead.id, signOffShows(asRead));
  // The report is about a newer bid than this one: the bid is read again.
  const ahead = signOffShows(asRead) !== null && isAhead(asRead, signOffReport.read);
  useEffect(() => {
    if (ahead) void readSoon();
  }, [ahead, readSoon]);
  useCheckWatch(
    waitsForCheck(signOffNow(asRead, signOffReport.read)),
    signOffShows(asRead),
    signOffReport.readAgain,
  );

  const historyRead = !closed || history.endedOf === status;
  const packRead = !readsPack || pack.pack !== undefined || pack.failed;
  const whole = useWholeBid(
    asRead,
    history.entriesOf === status ? history.entries : null,
    signOffReport.read,
    historyRead && packRead && signOffRead(asRead, signOffReport.read),
  );
  const { bid, holding } = whole;
  const signOff = signOffNow(bid, whole.signOff);
  // "Check again", wherever it stands: everything the page's words rest on.
  const readSignOff = signOffReport.readAgain;
  const readAll = useCallback(() => {
    void readSignOff();
    return readNow();
  }, [readSignOff, readNow]);

  // A file this page removed, until the documents are read without it.
  const [removed, setRemoved] = useState(NO_FILES);
  const docs = useMemo(
    () => (reads.docs === null ? null : reads.docs.filter((doc) => !removed.has(doc.id))),
    [reads.docs, removed],
  );

  const { moment, holder } = bidMoment(bid, actions, { sending, tasks });
  const facts: WordFacts = {
    bid,
    moment,
    holder,
    actions,
    name,
    myId,
    docs,
    gates,
    gatesFailed: reads.gatesFailed,
    pack,
    history: { waiting: whole.waiting, entries: whole.entries },
    signOff: signOff !== null && whole.waiting ? { kind: "reading" } : signOff,
    batch,
    roles,
  };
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
    signOff: facts.signOff,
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
  // moves, and nothing for the line the page opened on. A pack that is ready
  // often leaves the line as it was: then that is what is said.
  const { waiting } = words;
  const line = said(words.line);
  const lastSaid = useRef(waiting ? null : line);
  const lastMade = useRef(pack.made);
  // This person's press came after somebody else's change: that is said first,
  // in the same breath as the line it brought.
  const [meanwhile, setMeanwhile] = useState(false);
  useEffect(() => {
    if (waiting) return;
    const before = lastSaid.current;
    const made = lastMade.current !== pack.made;
    lastSaid.current = line;
    lastMade.current = pack.made;
    if (before !== null && before !== line) {
      announce(meanwhile ? `${CHANGED_MEANWHILE} ${line}` : line);
    } else if (made) announce(PACK_READY);
  }, [waiting, line, pack.made, meanwhile, announce]);

  const lineRef = useRef<HTMLHeadingElement>(null);
  const keepsFocus = useFocusKept(lineRef);

  // Opened by Edit details, after it saved: focus on the large line, and one
  // thing said. Taken once, and cleared from the address, so a reload is an
  // ordinary visit.
  //
  // What a save did to the final check stays on the page as well, until the
  // page knows what blocks the sign-off with that change in it, or no run is
  // left to sign off.
  const navigate = useNavigate();
  const { state: given } = useLocation();
  const [afterSave, setAfterSave] = useState<string | null>(null);
  const running = bid.status === "created" && bid.run !== null && isActiveRunStatus(bid.run.status);
  if (afterSave !== null && (!running || signOff?.kind === "current")) setAfterSave(null);
  useEffect(() => {
    const arrival = arrivalOf(given);
    if (arrival === null || waiting) return;
    lineRef.current?.focus();
    announce(arrival.say ?? line);
    if (arrival.notice) setAfterSave(arrival.say);
    navigate(".", { replace: true, state: null });
  }, [given, waiting, line, announce, navigate]);

  const chooser = useRef<HTMLInputElement>(null);
  const replacer = useRef<HTMLInputElement>(null);
  const target = { tenderId: bid.id, bidName: bid.name, organizationId: bid.organization_id };
  const failed = firstFailed(docs);

  // Ending the bid, or opening it again. The button works until the page shows
  // the bid as it is after it, which is a read or two after the api's answer.
  const [ending, setEnding] = useState<{ act: EndAct; over: boolean } | null>(null);
  const endingNow = ending !== null && (!ending.over || holding) ? ending.act : null;

  const [pressed, setPressed] = useState<Act | null>(null);
  const busy: Act[] = [
    ...(pressed === null ? [] : [pressed]),
    ...(endingNow === null ? [] : [endingNow]),
    ...(pack.making ? (["make_pack"] as const) : []),
    ...(pack.downloading ? (["download_pack"] as const) : []),
  ];
  // Why the last press did nothing, and the line it was said under: it goes
  // when the page moves on.
  const [refused, setRefused] = useState<{ words: string; under: string } | null>(null);
  const trouble = refused !== null && refused.under === line ? refused.words : pack.trouble;

  // One key for one try: a press whose answer was lost is sent again as the
  // same start, and the api starts one run.
  const startKey = useRef<string | null>(null);
  async function start() {
    setRefused(null);
    setPressed("start");
    startKey.current ??= crypto.randomUUID();
    try {
      await createWorkflowRun(bid.id, startKey.current);
      startKey.current = null;
    } catch (err) {
      const status = err instanceof ApiError ? err.status : null;
      if (status !== null) startKey.current = null;
      // A run is going already (another tab, another person): nothing went
      // wrong, and the read below shows that run.
      const code = apiErrorCode(err);
      if (code !== "WORKFLOW_RUN_ACTIVE") {
        const conflict = code === "BID_CLOSED" ? START_BID_CLOSED : START_NEEDS_FILES;
        const why = status === 409 ? conflict : status === 403 ? START_NOT_ALLOWED : START_FAILED;
        setRefused({ words: why, under: line });
      }
    }
    await readNow();
    setPressed(null);
  }

  // One press each, with no question: each can be undone from the same place.
  // closeBid.ts reads the bid first, so nothing a colleague did is overwritten.
  // Focus then goes to the new large line, even when the button that opened
  // the choices is still there.
  const toLine = useRef(false);
  async function end(what: EndAct) {
    if (endingNow !== null) return;
    const { to } = END_ACT[what];
    setRefused(null);
    setMeanwhile(false);
    setEnding({ act: what, over: false });
    const how = await closeBid(bid, to);
    if (how.kind === "failed") {
      setRefused({ words: closeFailed(how.trouble, how.cancelled, to), under: line });
    } else {
      toLine.current = true;
      setMeanwhile(how.kind !== "done");
    }
    await readNow();
    setEnding({ act: what, over: true });
  }
  useEffect(() => {
    if (!toLine.current || waiting) return;
    toLine.current = false;
    const here = document.activeElement;
    const part = lineRef.current?.closest("section");
    // A person who has gone on to another part of the page is left there.
    if (here === null || here === document.body || part?.contains(here)) lineRef.current?.focus();
  }, [bid.status, waiting]);

  // "Marked by mistake? Change it": the choices, on the bid as it was marked
  // when they were opened.
  const [choosingOn, setChoosingOn] = useState<TenderStatus | null>(null);
  const choosing = choosingOn !== null && choosingOn === bid.status;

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
    if (isEndAct(what)) {
      void end(what);
      return;
    }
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
      case "make_pack":
        void pack.make();
        return;
      case "download_pack":
        void pack.download();
        return;
      case "change_status":
        setChoosingOn(choosing ? null : bid.status);
        return;
      case "approve_spend":
      case "stop_bid":
        // The spend cap's own part decides these (bid/SpendDecision.tsx).
        return;
    }
  }

  const choices = choosing && (bid.status === "won" || bid.status === "lost") && (
    <StatusChoices
      key={bid.status}
      status={bid.status}
      busy={endingNow}
      onChoose={(what) => void end(what)}
      onLeave={() => setChoosingOn(null)}
    />
  );

  const removal = asking !== null && (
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
    return readAll();
  };

  return (
    <main className="bid" {...keepsFocus.handlers}>
      <BidHead bid={bid} holder={holder} mayEdit={actions.has("create_bid")} />

      {reads.stale ? (
        <div className="bid-notice">
          <Notice variant="warning" status>
            {STALE}
          </Notice>
          <Button variant="text" onClick={readAll}>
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

      {/* No role: it is said with the large line. */}
      {meanwhile && !holding && (
        <div className="bid-notice">
          <Notice variant="info">{CHANGED_MEANWHILE}</Notice>
        </div>
      )}

      {/* No role: it was said as the page opened. */}
      {afterSave !== null && (
        <div className="bid-notice">
          <Notice variant="warning">{afterSave}</Notice>
          <Link
            to={`/tenders/${bid.id}/${STEP_PATH.final_check}`}
            className={buttonClassName("text")}
          >
            {OPEN_FINAL_CHECK}
          </Link>
        </div>
      )}

      <WhatHappensNow
        words={words}
        line={lineRef}
        busy={busy}
        onAct={act}
        trouble={trouble}
        question={removal || choices}
        choosing={choosing}
        spendGate={spendGate}
        reviewsFailed={reads.gatesFailed}
        onCheckAgain={readAll}
        onReadUnread={signOff === null ? pack.readAgain : readSignOff}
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
          onCheckAgain={readAll}
          onRedrawn={keepsFocus.look}
        />
      </WhatHappensNow>

      <div className="bid-lower">
        <BidTrail
          groups={groups}
          closed={holder === "closed"}
          reviewsFailed={reads.gatesFailed}
          onCheckAgain={readAll}
        />
        <div className="bid-side">
          <WhoDidWhat bidId={bid.id} myId={myId} history={history} />
          <BidLinks bidId={bid.id} complianceChecked={complianceChecked} />
        </div>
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
