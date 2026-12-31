import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { useParams } from "react-router-dom";
import type { BidListItemResponse, RequirementResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { BackToBid } from "../bid/BackToBid";
import { BidLoading, BidNotHere, BidNotOpened } from "../bid/BidTrouble";
import { whoMay } from "../bid/bidWords";
import { useBidOrganisation } from "../bid/useBidOrganisation";
import { useFocusKept } from "../bid/useFocusKept";
import { said } from "../bid/wordParts";
import type { Rich } from "../bid/wordParts";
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
import { foundIn } from "../requirementList/find";
import { FindRow } from "../requirementList/FindRow";
import type { Way } from "../requirementList/findWords";
import { FollowCheck } from "../requirementList/FollowCheck";
import { JumpTo } from "../requirementList/JumpTo";
import type { JumpLine } from "../requirementList/JumpTo";
import { ListToCome } from "../requirementList/ListToCome";
import { NothingFound } from "../requirementList/NothingFound";
import { ReqsNow } from "../requirementList/ReqsNow";
import { RichWords } from "../requirementList/RichWords";
import { focusFirst, holdRow } from "../requirementList/rowFocus";
import { MISSED_ID, headingId, ofRow, rowButtonOf, rowId } from "../requirementList/rowIds";
import { RowSays } from "../requirementList/RowSays";
import { SourcePaper } from "../requirementList/SourcePaper";
import { StaleNotice } from "../requirementList/StaleNotice";
import { narrowed } from "../requirementList/stillSections";
import { useChecks } from "../requirementList/useChecks";
import { useFind } from "../requirementList/useFind";
import { useListPlace } from "../requirementList/useListPlace";
import { useOpenRow } from "../requirementList/useOpenRow";
import { REVIEW, SEND_BACK, barSays, finishConsequence } from "../requirements/barWords";
import { draftWords, isDraftTouched } from "../requirements/drafts";
import {
  clearedWords,
  foundLine,
  hintWords,
  linePlain,
  nothingFound,
  wayOut,
} from "../requirements/findWords";
import { NO_LONGER_BLOCKS, checkEnded } from "../requirements/followWords";
import { Missed } from "../requirements/Missed";
import { MISSED, WHERE_FROM, tenderSays } from "../requirements/missedWords";
import type { Reader } from "../requirements/missedWords";
import { complianceIsChecked, pageMoment, rowMode } from "../requirements/pageMoment";
import type { PageMoment, RequirementGate } from "../requirements/pageMoment";
import { givenFiles, markedPages } from "../requirements/pagesGiven";
import { RequirementList } from "../requirements/RequirementList";
import { RequirementRow, RowOpen } from "../requirements/RequirementRow";
import { RowForm } from "../requirements/RowForm";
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
import { sectionTitle, useSections } from "../requirements/sections";
import { joinedInWords, partsWords } from "../requirements/shapeWords";
import { countsOf, isRedo, titleWords } from "../requirements/titleWords";
import { chipsOf, countsUnder, isAgain, useFilter } from "../requirements/useFilter";
import type { Filter } from "../requirements/useFilter";
import { useRequirementsPage } from "../requirements/useRequirementsPage";
import type { RequirementsReads, Shown } from "../requirements/useRequirementsPage";
import { useRowWork } from "../requirements/useRowWork";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import "../requirementList/ListPage.css";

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
// - a long list can be searched and jumped in (useFind.ts, useListPlace.ts), and
//   under it, while the review waits, are the pages that gave a requirement and
//   those that gave none (Missed.tsx);
// - where focus goes when what had it is gone: to the row it stood in, else to
//   the title;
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
  useSaidAsItMoves(moment, said(words.line), myId);

  // ---------------------------------------- which rows, and which is open

  // Until the tender is read nobody knows what needs a look, and on a bid that
  // is signed off or closed nobody can look any more.
  const lookFirst = mode === "change" || mode === "look";
  const filter = useFilter(all, mode);
  const find = useFind(all, reads.order);
  const isFinding = find.query !== null;
  const place = useListPlace(isFinding);
  // After the list's own place: a button of the search goes as it is pressed,
  // and useListPlace.ts knows where focus belongs then. What stood in the open row
  // or on its paper leaves it to the row, where the person is. The title is for
  // the rest, and would take the page to its top.
  const keepsFocus = useFocusKept(title, rowButtonOf);
  const { partOf, joinedIn } = reads.made;
  const placed = filter.shownOf(useSections(all, { lookFirst, made: reads.order, partOf }));
  const sections = isFinding ? narrowed(placed, find.isShown) : placed;
  const rows = sections.flatMap((section) => section.rows);

  // The second press of a double click must not answer the row that opened
  // between the two (useOpenRow.ts).
  const still = useHeldStill();

  // The same where a press moves the page and brings other rows under the hand:
  // a jump, "See all", "Clear the search". Typing, Escape and the cross do not:
  // the hand is on the search then, and that is never held.
  const moving = useHeldStill();
  function jump(id: string) {
    place.jump(id);
    moving.changed();
  }
  // Written at once: the half second is from when they see it.
  function putAnother(list: () => void) {
    flushSync(list);
    moving.changed();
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
    ended: checkEnded,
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
    onOpen: (id) => openRow.open(id),
    onChanged: still.changed,
    onMoved: moving.changed,
    onMade: (ids) => {
      filter.keep(ids);
      find.keep(ids);
    },
    focus: (...ids) => focusFirst(ids, title.current),
    holdRow: (id) => holdRow(id, place),
    isSearching: () => place.box.current !== null && document.activeElement === place.box.current,
  });

  const openRow = useOpenRow({
    rows,
    first: (lookFirst ? rows.find(needsLook) : undefined) ?? rows.find(isLive) ?? rows[0],
    order: reads.order,
    isFinding,
    stays: (id) => work.draftOf(id) !== null,
    still,
    onOpen: (id) => {
      place.opened(id);
      work.tidy(id);
    },
  });
  const { openId, openByHand } = openRow;
  const openOne = rows.find((one) => one.id === openId) ?? null;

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
        markedOf={moment.is === "reading" ? undefined : (id) => markedPages(all, id)}
      />
    );

  // ---------------------------------------- finding one in a long list

  function type(words: string) {
    // A row that is being saved, or was not saved, stays whatever is typed.
    const held = rows
      .map((one) => one.id)
      .filter((id) => work.sending?.id === id || work.troubleOf(id) !== null);
    const is = find.reads(words);
    place.typing(isFinding, is);
    find.type(words, held);
    if (isFinding && !is) announce(clearedWords(counts.live));
  }
  const clear = () => {
    // Nothing was looked for, so nothing on the page moves.
    if (!isFinding) place.box.current?.focus({ preventScroll: true });
    type("");
  };
  const matching = isFinding ? all.filter(find.matches) : all;
  const facts =
    find.query === null
      ? null
      : {
          query: find.query,
          filter: filter.value,
          again: isAgain(all),
          of: countsUnder(all, mode)[filter.value],
          found: countsUnder(matching, mode),
        };
  // With nothing on the page the list's place says it, with the way out.
  const nothing = facts !== null && rows.length === 0 ? nothingFound(facts, find.typed) : null;
  const goTo = (way: Way<Filter>) =>
    putAnother(() => {
      place.seeAll();
      filter.choose(way.to);
    });

  // ---------------------------------------- which pages gave one

  const isOpen = moment.is === "open";
  const { docs } = reads;
  const files = useMemo(
    () => (isOpen && docs !== null ? givenFiles(docs, all) : null),
    [isOpen, docs, all],
  );
  const hasMissed = isOpen && (files === null || files.length > 0);
  const underPaper =
    files === null || isFinding || (openOne !== null && work.draftOf(openOne.id) !== null)
      ? null
      : tenderSays(files);

  const jumps: JumpLine[] = [
    ...sections.map((section) => ({
      id: headingId(section.key),
      words: sectionTitle(section, { open: isOpen, myId }),
      count: section.rows.length,
    })),
    ...(hasMissed ? [{ id: MISSED_ID, words: MISSED, count: null }] : []),
  ];

  // ---------------------------------------- a row

  // Compliance was checked without it, and nothing will check it by itself.
  const isUnanswered = (one: RequirementResponse) => lookFirst && isChecked && hasNoAnswer(one);

  // What this page made of it, said until the page is opened again: "The new part
  // is EXP-009, right under it."
  function madeOf(one: RequirementResponse): string {
    const isPart = (each: RequirementResponse) => partOf.get(each.id) === one.id;
    const parts = all.filter(isPart);
    const at = rows.findIndex((each) => each.id === one.id);
    const isUnder = rows.slice(at + 1, at + 1 + parts.length).every(isPart);
    return [joinedInWords(joinedIn.get(one.id) ?? []), partsWords(parts, isUnder)]
      .filter(Boolean)
      .map((words) => ` ${words}`)
      .join("");
  }

  // How it stands, or why it needs a look.
  function saysOf(one: RequirementResponse, underAside: boolean): Rich | null {
    const reasoning = detail?.one.check_reasoning ?? null;
    const says = openWords(one, mode, myId, reasoning, { underAside });
    const made = isLive(one) && mode !== "reading" ? madeOf(one) : "";
    return made === "" ? says : [...(says ?? []), says === null ? made.trim() : made];
  }

  // Nothing is made of one that needs a look, or that TenderOS is checking.
  function shapesOf(one: RequirementResponse): ("split" | "join")[] {
    if (work.whyNot(one) !== null) return [];
    const canJoin = all.some((each) => each.id !== one.id && work.whyNot(each) === null);
    return canJoin ? ["split", "join"] : ["split"];
  }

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
        says={ofPage !== null ? checkingWords(ofPage, "page") : saysOf(one, underAside)}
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
        unsent={draft !== null && !canStand ? draftWords(draft) : null}
        buttons={rowButtons(one, mode, {
          checking: ofPage,
          shapes: shapesOf(one),
          asksCompliance: unanswered && mayAsk && ofCompliance === null,
        })}
        busy={busy === "save" ? null : busy}
        held={sending !== null && sending.id !== one.id}
        onAct={(act) => work.act(one, act)}
        trouble={trouble}
        form={
          draft !== null && canStand ? (
            <RowForm
              one={one}
              draft={draft}
              work={work}
              all={all}
              isChecked={isChecked}
              isRead={mode === "reading"}
              // Its part can be shorter now, and the next row under the hand.
              onShifted={moving.changed}
              trouble={trouble === null ? null : <RowSays trouble={trouble} bidId={bid.id} />}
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
        found={find.query === null ? undefined : foundIn(find.query, one)}
        meta={rowMeta(one, state)}
        state={state}
        isAside={!isLive(one)}
        strong={lookFirst && needsLook(one)}
        unsaved={!isOpen && draft !== null && isDraftTouched(draft)}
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

  const isWaiting = moment.is === "reading" && all.length === 0;
  return (
    <main className="reqs" {...keepsFocus.handlers}>
      <div className="frame">
        <div className="reqs__page" ref={place.page}>
          <div className="reqs__head">
            <BackToBid bidId={bid.id} name={bid.name} />
            <ReqsNow words={words} title={title} decided={decidedOf(moment)} />
          </div>

          <StaleNotice
            stale={reads.stale}
            stopped={reads.stopped}
            onCheckAgain={reads.checkAgain}
          />
          {work.gone !== null && (
            <Notice variant="info" status>
              {work.gone.words}
              {work.gone.unsent !== null && ` What you wrote is not saved: ${work.gone.unsent}`}
            </Notice>
          )}

          {isWaiting && <ListToCome />}
          {all.length > 0 && (
            <div className="reqs__columns">
              <div className="reqs__list" ref={place.list}>
                {find.isThere && (
                  <FindRow
                    row={place.row}
                    box={place.box}
                    typed={find.typed}
                    onType={type}
                    onClear={clear}
                    onDown={() => {
                      if (rows.length > 0) focusFirst([rowId(rows[0].id)], title.current);
                    }}
                    hint={hintWords(all)}
                    found={
                      facts === null
                        ? null
                        : {
                            line: foundLine(facts),
                            way: nothing === null ? wayOut(facts) : null,
                            aloud:
                              nothing === null
                                ? linePlain(foundLine(facts))
                                : `${nothing.heading} ${nothing.under}`,
                          }
                    }
                    onWay={goTo}
                  >
                    {nothing === null && (
                      <JumpTo
                        lines={jumps}
                        clearFrom={place.clearFrom}
                        onJump={jump}
                        onNoRoom={() => {
                          place.toTop();
                          moving.changed();
                        }}
                        held={moving.handlers}
                      />
                    )}
                  </FindRow>
                )}
                <Chips
                  label="Show"
                  chips={chipsOf(all, mode, matching)}
                  value={filter.value}
                  onChange={(value) => {
                    place.chip();
                    filter.choose(value);
                  }}
                />
                {nothing === null ? (
                  <RequirementList
                    sections={sections}
                    openId={openOne?.id ?? null}
                    open={isOpen}
                    myId={myId}
                    row={row}
                    held={moving.handlers}
                  />
                ) : (
                  <NothingFound
                    nothing={nothing}
                    onWay={goTo}
                    onClear={() => putAnother(clear)}
                    held={moving.handlers}
                  />
                )}
              </div>
              {isWide && openOne !== null && (
                <div className="reqs__paper">
                  <div {...ofRow(openOne.id)}>{paper}</div>
                  {underPaper !== null && (
                    <p className="reqs__under">
                      <RichWords words={underPaper} />{" "}
                      <Button variant="text" onClick={() => jump(MISSED_ID)}>
                        {WHERE_FROM}
                      </Button>
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {hasMissed && moment.is === "open" && (
            <Missed
              files={files}
              failed={reads.docsFailed}
              onAgain={reads.readDocs}
              reader={readerOf(moment.gate, bid.run)}
              bidId={bid.id}
              held={moving.handlers}
            />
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

// What the person who reads can do about a page that gave nothing. As the bar
// under it goes by (ReviewBar.tsx).
function readerOf(gate: RequirementGate, run: BidListItemResponse["run"]): Reader {
  const deciders = gate.deciders ?? [];
  if (gate.can_decide !== true) return { can: "tell", deciders };
  const sends =
    gate.allowed_decisions.includes("request_changes") &&
    (run === null || run.send_back_count < run.max_send_backs);
  return { can: sends ? "send" : "decide", deciders };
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
