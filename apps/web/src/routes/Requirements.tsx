import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useParams } from "react-router-dom";
import type { RequirementResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { BackToBid } from "../bid/BackToBid";
import { BidLoading, BidNotHere, BidNotOpened } from "../bid/BidTrouble";
import { CHECK_AGAIN, POLL_STOPPED, STALE, whoMay } from "../bid/bidWords";
import { useBidOrganisation } from "../bid/useBidOrganisation";
import { useFocusKept } from "../bid/useFocusKept";
import { said } from "../bid/wordParts";
import { Button } from "../components/ui/Button";
import { Chips } from "../components/ui/Chips";
import { Notice } from "../components/ui/Notice";
import type { ArrowRows } from "../components/ui/useArrowRows";
import { firstName } from "../format/firstName";
import { GateReviewBar } from "../gates/GateReviewBar";
import { outcomeWords } from "../gates/outcomeWords";
import type { Actions } from "../home/bidState";
import { useHeldStill } from "../hooks/useHeldStill";
import { useWide } from "../hooks/useWide";
import { useRoleTableOnce } from "../organisation/roleTableOnce";
import { REVIEW, SEND_BACK, barSays, finishConsequence } from "../requirements/barWords";
import { FollowCheck } from "../requirements/FollowCheck";
import { NO_LONGER_BLOCKS } from "../requirements/followWords";
import { isTouched, typedWords } from "../requirements/formWords";
import { complianceIsChecked, pageMoment, rowMode } from "../requirements/pageMoment";
import type { PageMoment } from "../requirements/pageMoment";
import { ReqsNow } from "../requirements/ReqsNow";
import { RequirementForm } from "../requirements/RequirementForm";
import { RequirementList } from "../requirements/RequirementList";
import { RequirementRow, RowOpen, RowSays } from "../requirements/RequirementRow";
import {
  checkingWords,
  hasNoAnswer,
  isLive,
  needsLook,
  noAnswerWords,
  openWords,
  rowButtons,
  rowMeta,
  rowState,
} from "../requirements/rowWords";
import { useSections } from "../requirements/sections";
import { SourcePaper } from "../requirements/SourcePaper";
import { countsOf, isRedo, titleWords } from "../requirements/titleWords";
import { useChecks } from "../requirements/useChecks";
import { useFilter } from "../requirements/useFilter";
import { useRequirementsPage } from "../requirements/useRequirementsPage";
import type { RequirementsReads, Shown } from "../requirements/useRequirementsPage";
import { useRowWork } from "../requirements/useRowWork";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import "./Requirements.css";

// What the tender asks of the bidder, at /tenders/:tenderId/requirements
// (DESIGN.md, Screen patterns: Requirements): each requirement with the page it
// came from, and the review that confirms them.
//
// Which moment it is, is worked out once (requirements/pageMoment.ts), and the
// title, the list and the bar follow it. The words are in requirements/*Words,
// the reads in useRequirementsPage.ts, and what a person does to a row in
// useRowWork.ts. What is the page's:
//
// - one row is open at a time, and its page of the tender is on the page once:
//   beside the list, or in the row on a narrow window;
// - where focus goes when what had it is gone: to the title;
// - what is read out when TenderOS or a colleague moved the bid.

// From here the paper stands beside the list: 900px of content and the frame's
// two gutters.
const PAPER_BESIDE_FROM = 960;

export function Requirements() {
  const { tenderId } = useParams<{ tenderId: string }>();
  // Another bid in the address starts afresh: its own reads, nothing kept.
  return tenderId ? <RequirementsOf key={tenderId} tenderId={tenderId} /> : null;
}

function RequirementsOf({ tenderId }: { tenderId: string }) {
  const reads = useRequirementsPage(tenderId);
  const { shown } = reads;
  if (!reads.gone && !reads.failed && shown !== null) {
    return <InOrganisation shown={shown} reads={reads} />;
  }
  return (
    <div className="frame">
      {reads.gone ? (
        <BidNotHere />
      ) : reads.failed ? (
        <BidNotOpened onCheckAgain={reads.checkAgain} />
      ) : (
        <BidLoading />
      )}
    </div>
  );
}

interface PageProps {
  shown: Shown;
  reads: RequirementsReads;
}

function InOrganisation(props: PageProps) {
  usePageTitle("Requirements");
  // In the bid's own organisation, from the first paint.
  const { membership, actions } = useBidOrganisation(props.shown.bid.organization_id);
  // Signing out: RequireAuth is about to leave for the sign-in page.
  if (membership === null) return null;
  return <RequirementsPage {...props} actions={actions} />;
}

function RequirementsPage({ shown, reads, actions }: PageProps & { actions: Actions }) {
  const { bid, gates, all } = shown;
  const { meResponse } = useAuth();
  const roles = useRoleTableOnce();
  const announce = useAnnounce();
  const myId = meResponse?.user.id ?? null;
  const name = meResponse ? firstName(meResponse.user.display_name) : null;

  const moment = pageMoment(shown);
  const mode = rowMode(moment, actions.has("review_requirements"));
  const counts = countsOf(all);
  const words = titleWords({
    bid,
    moment,
    all,
    gates,
    docs: reads.docs,
    actions,
    name,
    myId,
    roles,
  });

  // ---------------------------------------- focus, and what is read out

  const title = useRef<HTMLHeadingElement>(null);
  const keepsFocus = useFocusKept(title);
  const focusFirst = (...ids: string[]) => {
    const found = ids.map((id) => document.getElementById(id)).find((one) => one !== null);
    (found ?? title.current)?.focus();
  };
  useSaidAsItMoves(moment, said(words.line), myId);

  // ---------------------------------------- which rows, and which is open

  // Until the tender is read nobody knows what needs a look, and on a bid that
  // is signed off or closed nobody can look any more.
  const lookFirst = mode === "change" || mode === "look";
  const filter = useFilter(all, mode);
  const sections = filter.shownOf(useSections(all, { lookFirst, made: reads.order }));
  const rows = sections.flatMap((section) => section.rows);

  // The row that is open. A null id: closed by a press.
  const [chosen, setChosen] = useState<{ id: string | null; of: number } | null>(null);
  function open(id: string | null) {
    setChosen({ id, of: reads.order });
    work.tidy(id);
  }
  // The second press of a double click must not answer the row that opened
  // between the two. One they opened themselves is ready at once.
  const still = useHeldStill();
  const pressed = useRef<string | null>(null);
  function openByHand(id: string | null) {
    pressed.current = id;
    still.letGo();
    open(id);
  }

  // ---------------------------------------- what a person does to them

  const isChecked = complianceIsChecked(shown);
  const mayAsk = actions.has("approve_compliance");
  const wants = {
    requirement_check: mode === "change",
    compliance_check: lookFirst && mayAsk && isChecked && all.some(hasNoAnswer),
  };
  // Once asked, not again when the moment has passed and come back.
  const [look, setLook] = useState(wants);
  const nextLook = {
    requirement_check: look.requirement_check || wants.requirement_check,
    compliance_check: look.compliance_check || wants.compliance_check,
  };
  if (
    nextLook.requirement_check !== look.requirement_check ||
    nextLook.compliance_check !== look.compliance_check
  ) {
    setLook(nextLook);
  }
  const checks = useChecks({
    tenderId: bid.id,
    look,
    readOne: reads.readDetail,
    onGone: () => void reads.now({ list: true }),
    onEnded: (id, ended) => {
      const code = all.find((one) => one.id === id)?.display_code;
      announce(code === undefined ? ended : `${code}. ${ended}`);
    },
  });
  const work = useRowWork({
    reads,
    all,
    order: rows.map((one) => one.id),
    mode,
    myId,
    checks,
    onOpen: open,
    onChanged: still.changed,
    focus: focusFirst,
  });

  // As the page opens it is the first that needs a look, else the first row,
  // and so again when it is another list; but a form that is open stays open.
  const first = (lookFirst ? rows.find(needsLook) : undefined) ?? rows.find(isLive) ?? rows[0];
  const openOne = rows.find((one) => one.id === chosen?.id) ?? null;
  const isKept =
    chosen !== null &&
    (chosen.id === null || openOne !== null) &&
    (chosen.of === reads.order || (openOne !== null && work.draftOf(openOne.id) !== null));
  // Held from then on: once it is settled, another is the first.
  if (!isKept && first !== undefined) setChosen({ id: first.id, of: reads.order });

  const openId = openOne?.id ?? null;
  const { changed } = still;
  useLayoutEffect(() => {
    if (openId !== null && openId !== pressed.current) changed();
    pressed.current = null;
  }, [openId, changed]);

  // ---------------------------------------- the page the open row came from

  const detail = openOne === null ? null : reads.detailOf(openOne);
  const [unread, setUnread] = useState<string | null>(null);
  const toRead = openOne !== null && detail === null ? openOne.id : null;
  const { readDetail } = reads;
  async function readAgain(id: string) {
    setUnread((await readDetail(id)) === null ? id : null);
  }
  useEffect(() => {
    if (toRead === null) return;
    let here = true;
    void readDetail(toRead).then((one) => {
      if (here) setUnread(one === null ? toRead : null);
    });
    return () => {
      here = false;
    };
  }, [toRead, readDetail]);

  const isWide = useWide(PAPER_BESIDE_FROM);
  const paper =
    openOne === null ? null : (
      <SourcePaper
        key={openOne.id}
        one={openOne}
        detail={detail}
        failed={unread === openOne.id}
        onAgain={() => readAgain(openOne.id)}
        docs={reads.docs}
      />
    );

  // ---------------------------------------- a row

  // Compliance was checked without it, and nothing will check it by itself.
  const isUnanswered = (one: RequirementResponse) => lookFirst && isChecked && hasNoAnswer(one);

  function rowOpen(one: RequirementResponse, underAside: boolean): ReactNode {
    const check = checks.of(one.id);
    const ofPage = check?.kind === "requirement_check" ? check.now : null;
    const ofCompliance = check?.kind === "compliance_check" ? check.now : null;
    const draft = work.draftOf(one.id);
    const { sending } = work;
    const busy = sending?.id === one.id ? sending.act : null;
    const trouble = work.troubleOf(one.id);
    // A run that starts to read the tender leaves a form that is open where it
    // is: the api takes the save.
    const canStand = isLive(one) && (mode === "change" || mode === "reading");
    const unanswered = isUnanswered(one);
    return (
      <RowOpen
        id={one.id}
        bidId={bid.id}
        says={
          ofPage !== null
            ? checkingWords(ofPage, "page")
            : openWords(one, mode, myId, detail?.one.check_reasoning ?? null, { underAside })
        }
        paper={isWide ? null : paper}
        noAnswer={
          ofCompliance !== null
            ? checkingWords(ofCompliance, "compliance")
            : unanswered
              ? noAnswerWords(mayAsk ? null : whoMay(roles, "approve_compliance"))
              : null
        }
        follows={
          mode === "change" &&
          one.needs_look === "not_mandatory_on_page" &&
          one.compliance_checked === true
            ? NO_LONGER_BLOCKS
            : null
        }
        result={
          check?.end == null
            ? null
            : { ...check.end, toCompliance: check.kind === "compliance_check" && !check.end.failed }
        }
        unsent={draft !== null && !canStand ? typedWords(draft.typed) : null}
        buttons={rowButtons(one, mode, {
          checking: ofPage,
          asksCompliance: unanswered && mayAsk && ofCompliance === null,
        })}
        busy={busy === "save" ? null : busy}
        held={sending !== null && sending.id !== one.id}
        onAct={(act) => work.act(one, act)}
        trouble={trouble}
        form={
          draft !== null && canStand ? (
            <RequirementForm
              one={draft.base}
              typed={draft.typed}
              onType={(typed) => work.type(one.id, typed)}
              moved={draft.moved}
              isRead={mode === "reading"}
              saving={busy === "save"}
              trouble={trouble === null ? null : <RowSays trouble={trouble} bidId={bid.id} />}
              onSave={() => work.save(one)}
              onUseTheirs={() => work.leave(one.id)}
              onLeave={() => work.leave(one.id)}
            />
          ) : null
        }
      />
    );
  }

  function row(
    one: RequirementResponse,
    keys: ReturnType<ArrowRows["propsOf"]>,
    underAside: boolean,
  ): ReactNode {
    const check = checks.of(one.id);
    const state = rowState(one, mode, myId, {
      checking: check?.kind === "requirement_check" ? check.now : null,
      unanswered: isUnanswered(one),
    });
    const isOpen = one.id === openOne?.id;
    const draft = work.draftOf(one.id);
    return (
      <RequirementRow
        key={one.id}
        id={one.id}
        words={one.requirement_text}
        meta={rowMeta(one, state)}
        state={state}
        isAside={!isLive(one)}
        strong={lookFirst && needsLook(one)}
        unsaved={!isOpen && draft !== null && isTouched(draft.typed)}
        open={isOpen}
        onPress={() => openByHand(isOpen ? null : one.id)}
        keys={keys}
        still={isOpen ? still.handlers : undefined}
      >
        {isOpen && rowOpen(one, underAside)}
      </RequirementRow>
    );
  }

  // ---------------------------------------- the page

  const [checking, setChecking] = useState(false);
  async function checkAgain() {
    setChecking(true);
    await reads.checkAgain();
    setChecking(false);
  }

  const isWaiting = moment.is === "reading" && all.length === 0;
  return (
    <main className="reqs" {...keepsFocus.handlers}>
      <div className="frame">
        <div className="reqs__page">
          <div className="reqs__head">
            <BackToBid bidId={bid.id} name={bid.name} />
            <ReqsNow words={words} title={title} decided={decidedOf(moment)} />
          </div>

          {(reads.stale || reads.stopped) && (
            <div className="reqs__notice">
              <Notice variant={reads.stale ? "warning" : "info"} status>
                {reads.stale ? STALE : POLL_STOPPED}
              </Notice>
              <Button
                variant="text"
                busy={checking}
                busyLabel="Checking"
                onClick={() => void checkAgain()}
              >
                {CHECK_AGAIN}
              </Button>
            </div>
          )}
          {work.gone !== null && (
            <Notice variant="info" status>
              {work.gone.words}
              {work.gone.unsent !== null && ` What you wrote is not saved: ${work.gone.unsent}`}
            </Notice>
          )}

          {isWaiting && (
            <div className="reqs__wait" aria-hidden="true">
              <div />
              <div />
              <div />
            </div>
          )}
          {all.length > 0 && (
            <div className="reqs__columns">
              <div className="reqs__list">
                <Chips
                  label="Show"
                  chips={filter.chips}
                  value={filter.value}
                  onChange={filter.choose}
                />
                <RequirementList
                  sections={sections}
                  openId={openOne?.id ?? null}
                  open={moment.is === "open"}
                  myId={myId}
                  row={row}
                />
              </div>
              {isWide && paper !== null && <div className="reqs__paper">{paper}</div>}
            </div>
          )}
        </div>
      </div>

      {moment.is === "open" && (
        <GateReviewBar
          key={moment.gate.gate_id}
          gate={moment.gate}
          review={REVIEW}
          width="page"
          sendBacks={
            bid.run === null
              ? undefined
              : { used: bid.run.send_back_count, most: bid.run.max_send_backs }
          }
          finish={{
            consequence: finishConsequence(counts, {
              redo: isRedo(moment.gate, gates),
              unsaved: work.unsaved,
            }),
          }}
          sendBack={SEND_BACK}
          // A person says yes to a number, so it is read once more.
          onAsk={() => void reads.now({ gates: true, list: true })}
          onDecided={reads.putGate}
          onRefused={() => void reads.now({ gates: true })}
        >
          {barSays(counts)}
        </GateReviewBar>
      )}
      {checks.running.map(({ requirementId, operationId }) => (
        <FollowCheck
          key={operationId}
          requirementId={requirementId}
          operationId={operationId}
          onHeard={checks.heard}
        />
      ))}
    </main>
  );
}

// This review, while what came of it is still so: once it is decided, and while
// TenderOS reads again because it was sent back.
function decidedOf(moment: PageMoment) {
  if (moment.is === "decided") return moment.gate;
  if (moment.is === "reading" && moment.again?.gate_type === "requirement_review") {
    return moment.again;
  }
  return null;
}

// Two things happen here without this person's hand: TenderOS has read the
// tender, and somebody else has decided the review. Each is read out once. What
// this person decides themselves needs no telling: focus goes to the title.
function useSaidAsItMoves(moment: PageMoment, line: string, myId: string | null) {
  const announce = useAnnounce();
  const decided = decidedOf(moment);
  const before = useRef({ is: moment.is, decidedId: decided?.gate_id ?? null });
  useEffect(() => {
    const was = before.current;
    before.current = { is: moment.is, decidedId: decided?.gate_id ?? null };
    if (was.is === "reading" && moment.is === "open") {
      announce(`The tender is read. ${line}`);
    } else if (was.is === "open" && decided !== null && decided.gate_id !== was.decidedId) {
      if (decided.decided_by !== null && decided.decided_by === myId) return;
      const by = outcomeWords(decided, myId)?.by ?? null;
      announce(by === null ? line : `${line} ${by}`);
    }
  }, [moment.is, decided, line, myId, announce]);
}
