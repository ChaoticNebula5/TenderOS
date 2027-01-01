import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import type { ComplianceResponse } from "../api/client";
import { useAuth } from "../auth/useAuth";
import { BackToBid } from "../bid/BackToBid";
import { BidLoading, BidNotHere, BidNotOpened } from "../bid/BidTrouble";
import { whoMay } from "../bid/bidWords";
import { useBidOrganisation } from "../bid/useBidOrganisation";
import { useFocusKept } from "../bid/useFocusKept";
import { said } from "../bid/wordParts";
import { CHECK_AGAIN, answerButtons, checksOnSheet } from "../compliance/answerButtons";
import { AnswerForm } from "../compliance/AnswerForm";
import { AnswerList } from "../compliance/AnswerList";
import { AnswerOpen } from "../compliance/AnswerOpen";
import { AnswerRow } from "../compliance/AnswerRow";
import { chipCounts, chipsOf, firstToOpen, matchesChip } from "../compliance/answers";
import { isMetIn, rowsOf } from "../compliance/answers";
import type { AnswerChip, AnswerRow as Row } from "../compliance/answers";
import type { Reader } from "../compliance/answerWords";
import { REVIEW, barSays, finishConsequence, sendBackWords } from "../compliance/barWords";
import { mayDo } from "../compliance/closedAnswers";
import { whoCannot, whoInstead } from "../compliance/closedAnswerWords";
import { ConfirmAll } from "../compliance/ConfirmAll";
import { consequenceWords } from "../compliance/consequence";
import {
  clearedWords,
  foundLine,
  hintWords,
  linePlain,
  nothingFound,
  wayOut,
} from "../compliance/findWords";
import { SET_ASIDE, checkEnded, checkingWords } from "../compliance/followWords";
import type { Checked } from "../compliance/followWords";
import { isTouched, typedWords } from "../compliance/formRules";
import { HaveSheet } from "../compliance/HaveSheet";
import { answerMode, hasList, pageMoment } from "../compliance/pageMoment";
import type { PageMoment } from "../compliance/pageMoment";
import { noProof } from "../compliance/proofWords";
import { answerState, openWords, questionOf, rowMeta, rowSentence } from "../compliance/rowWords";
import { isBlocksFirst, jumpLines, useSections } from "../compliance/sections";
import { Sheets } from "../compliance/Sheets";
import { countsOf, titleWords } from "../compliance/titleWords";
import { useAnswerWork } from "../compliance/useAnswerWork";
import { useCompliancePage } from "../compliance/useCompliancePage";
import type { ComplianceReads, Shown } from "../compliance/useCompliancePage";
import { useConfirmAll } from "../compliance/useConfirmAll";
import { useFinishBox } from "../compliance/useFinishBox";
import { useMissingRead } from "../compliance/useMissingRead";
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
import { ListToCome } from "../requirementList/ListToCome";
import { NothingFound } from "../requirementList/NothingFound";
import { ReqsNow } from "../requirementList/ReqsNow";
import { RichWords } from "../requirementList/RichWords";
import { focusFirst, holdRow } from "../requirementList/rowFocus";
import { actId, ofRow, rowButtonOf, rowId } from "../requirementList/rowIds";
import { RowSays } from "../requirementList/RowSays";
import { SourcePaper } from "../requirementList/SourcePaper";
import { StaleNotice } from "../requirementList/StaleNotice";
import { narrowed } from "../requirementList/stillSections";
import { useChecks } from "../requirementList/useChecks";
import { useFind } from "../requirementList/useFind";
import { useListPlace } from "../requirementList/useListPlace";
import { useOpenRow } from "../requirementList/useOpenRow";
import { useStillFilter } from "../requirementList/useStillFilter";
import { useAnnounce } from "../shell/announce";
import { usePageTitle } from "../shell/usePageTitle";
import "../requirementList/ListPage.css";
import "./Compliance.css";

// What the company can show for each thing the tender asks, at
// /tenders/:tenderId/compliance (DESIGN.md, Screen patterns: Compliance): each
// requirement with its answer, the tender's words beside the company's own, and
// the review that confirms the answers.
//
// Which moment it is, is worked out once (compliance/pageMoment.ts), and the
// title, the list and the bar follow it. The words are in compliance/*Words, the
// reads in useCompliancePage.ts, what a person does to one answer in
// useAnswerWork.ts, and to all the met ones in useConfirmAll.ts and
// useFinishBox.ts. The list is the Requirements page's, from
// requirementList/: one row open at a time, the search and "Jump to" over a long
// one, a place that keeps still. What is the page's:
//
// - the two sheets of the open row are on the page once: beside the list, or in
//   the row on a narrow window;
// - where focus goes when what had it is gone: to the row it stood in, else to
//   the title;
// - what is read out when TenderOS or a colleague moved the bid.

// From here the sheets stand beside the list: 900px of content and the frame's
// two gutters.
const SHEETS_BESIDE_FROM = 960;

export function Compliance() {
  const { tenderId } = useParams<{ tenderId: string }>();
  // Another bid in the address starts afresh: its own reads, nothing kept.
  return tenderId ? <ComplianceOf key={tenderId} tenderId={tenderId} /> : null;
}

function ComplianceOf({ tenderId }: { tenderId: string }) {
  const reads = useCompliancePage(tenderId);
  const { shown } = reads;
  if (!reads.gone && !reads.failed && shown !== null) {
    return <InOrganisation shown={shown} reads={reads} />;
  }
  return (
    <div className="frame">
      {reads.gone ? (
        <BidNotHere />
      ) : reads.failed ? (
        <BidNotOpened onCheckAgain={reads.now} />
      ) : (
        <BidLoading />
      )}
    </div>
  );
}

interface PageProps {
  shown: Shown;
  reads: ComplianceReads;
}

function InOrganisation(props: PageProps) {
  usePageTitle("Compliance");
  // In the bid's own organisation, from the first paint.
  const { membership, actions } = useBidOrganisation(props.shown.bid.organization_id);
  // Signing out: RequireAuth is about to leave for the sign-in page.
  if (membership === null) return null;
  return <CompliancePage {...props} actions={actions} />;
}

function CompliancePage({ shown, reads, actions }: PageProps & { actions: Actions }) {
  const { bid, gates, all, entries } = shown;
  const { meResponse } = useAuth();
  const roles = useRoleTableOnce();
  const announce = useAnnounce();
  const myId = meResponse?.user.id ?? null;
  const reader: Reader = useMemo(() => ({ myId }), [myId]);

  const moment = pageMoment({ bid, gates, hasAnswers: entries.length > 0 });
  const mayAnswer = actions.has("approve_compliance");
  const mode = answerMode(moment, mayAnswer);
  const every = useMemo(() => rowsOf(all, entries, mode), [all, entries, mode]);
  const counts = countsOf(every);

  // ---------------------------------------- which rows, and which is open

  const chips = chipsOf(every, mode);
  const filter = useStillFilter<Row, AnswerChip>(every, {
    everything: "all",
    isThere: (chip) => chips.some(({ value }) => value === chip),
    matches: (chip, row) => matchesChip(chip, row, mode),
  });
  const find = useFind(every, reads.order);
  const isFinding = find.query !== null;
  const everySection = useSections(every, { mode, order: reads.order });
  const placed = filter.shownOf(everySection);
  const sections = isFinding ? narrowed(placed, find.isShown) : placed;
  const isListed = hasList(moment) && every.length > 0;
  const rows = isListed ? sections.flatMap((section) => section.rows) : [];

  const words = titleWords({
    bid,
    moment,
    rows: every,
    gates,
    actions,
    name: meResponse ? firstName(meResponse.user.display_name) : null,
    myId,
    roles,
    blocksFirst: isBlocksFirst(everySection),
  });

  // They come back from the library, where "Add the proof" took them: the address
  // says which row they were in.
  const { hash } = useLocation();
  const [cameTo] = useState(hash);
  const returned = reads.order === 0 ? rows.find((one) => addressOf(one) === cameTo) : undefined;

  // ---------------------------------------- focus, and what is read out

  const title = useRef<HTMLHeadingElement>(null);
  const place = useListPlace(isFinding);
  // After the list's own place, which knows where focus belongs as a button of
  // the search goes. What stood in the open row or on its sheets leaves it to the
  // row, where the person is. The title is for the rest.
  const keepsFocus = useFocusKept(title, rowButtonOf);
  useSaidAsItMoves(moment, said(words.line), myId);

  // The second press of a double click must not answer the row that opened
  // between the two (useOpenRow.ts).
  const still = useHeldStill();

  // The same where a press moves the page and brings other rows under the hand:
  // a jump, "See all", "Clear the search".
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

  const checks = useRowChecks({
    bidId: bid.id,
    isAsked: isListed && mode === "change",
    every,
    reads,
    reader,
  });
  const navigate = useNavigate();
  // One change at a time on the whole page.
  const going = useRef(false);
  const many = useConfirmAll({
    tenderId: bid.id,
    every,
    myId,
    reads,
    going,
    onMoved: moving.changed,
    bring: place.bring,
  });
  const work = useAnswerWork({
    reads,
    every,
    order: rows.map((one) => one.id),
    reader,
    checks,
    going,
    onBegin: many.forget,
    onOpen: (id) => openRow.open(id),
    onChanged: still.changed,
    onMoved: moving.changed,
    focus: (...ids) => focusFirst(ids, title.current),
    holdRow: (id) => holdRow(id, place),
    onAdd: (one) => {
      // First this page's own address, so that the browser's Back comes to the row.
      navigate({ hash: addressOf(one) }, { replace: true });
      navigate("/talent");
    },
  });
  const inBar = useFinishBox({ every, send: many.send, isSending: many.sending !== null });

  const openRow = useOpenRow({
    rows,
    first: returned ?? firstToOpen(rows, mode),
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

  // Once, as the row is there: the page is at its top, and the row can be far down.
  const { bring } = place;
  const toBring = useRef(returned?.id ?? null);
  useEffect(() => {
    if (toBring.current === null) return;
    bring(rowId(toBring.current));
    toBring.current = null;
  }, [bring]);

  // ---------------------------------------- the two sheets of the open row

  const detail = openOne === null ? null : reads.detailOf(openOne.one);
  const page = useMissingRead(
    openOne !== null && detail === null ? openOne.id : null,
    reads.readDetail,
  );
  const entry = openOne?.entry ?? null;
  const trace = entry === null ? null : reads.traceOf(entry);
  const proof = useMissingRead(entry !== null && trace === null ? entry.id : null, reads.readTrace);

  // The new version of a file that was replaced is in the bid's own list only.
  const replaced = (detail?.one.citations ?? [])
    .filter((cited) => cited.document_superseded)
    .map((cited) => cited.document_id)
    .join(" ");
  const { readDocs } = reads;
  useEffect(() => {
    if (replaced !== "") readDocs(replaced);
  }, [replaced, readDocs]);

  const mayAdd = actions.has("manage_people_records");
  const draft = openOne === null ? null : work.draftOf(openOne.id);
  const isSending = work.sending !== null || many.sending !== null;
  // Its form is there. Not once the answer is closed to them, which correcting the
  // kind of a paper does under their hands: the api would refuse what it saves.
  const isWriting = draft !== null && mode === "change" && entry !== null && mayDo("change", entry);
  // What can be done with the open row now. Nothing while TenderOS checks it, and
  // its form stands in the place of the buttons.
  const buttonFacts = { mayAdd, trace, failed: proof.failed, reader };
  const canAct =
    openOne !== null &&
    mode === "change" &&
    !isWriting &&
    (checks.of(openOne.id)?.now ?? null) === null;

  const isWide = useWide(SHEETS_BESIDE_FROM);
  const sheets =
    openOne === null ? null : (
      <Sheets
        key={openOne.id}
        ask={
          <SourcePaper
            title="They ask"
            one={openOne.one}
            detail={detail}
            failed={page.failed}
            onAgain={page.again}
            docs={reads.docs}
          />
        }
        have={
          <HaveSheet
            row={openOne}
            trace={trace}
            failed={proof.failed}
            onAgain={proof.again}
            none={noProof(openOne, mode, {
              mayAdd,
              mayAddCompany: actions.has("manage_company_papers"),
              who: whoMay(roles, "manage_people_records"),
            })}
            check={
              canAct && checksOnSheet(openOne, buttonFacts) ? (
                <Button
                  id={actId(openOne.id, "check")}
                  variant="text"
                  disabled={isSending}
                  onClick={() => work.act(openOne, "check")}
                >
                  {CHECK_AGAIN}
                </Button>
              ) : null
            }
            reader={reader}
          />
        }
      />
    );

  // ---------------------------------------- finding one in a long list

  function type(typed: string) {
    // A row that is being saved, or was not saved, stays whatever is typed.
    const kept = rows
      .map((one) => one.id)
      .filter((id) => work.sending?.id === id || work.troubleOf(id) !== null);
    const is = find.reads(typed);
    place.typing(isFinding, is);
    find.type(typed, kept);
    if (isFinding && !is) announce(clearedWords(counts.all));
  }
  const clear = () => {
    // Nothing was looked for, so nothing on the page moves.
    if (!isFinding) place.box.current?.focus({ preventScroll: true });
    type("");
  };
  const matching = isFinding ? every.filter(find.matches) : every;
  const facts =
    find.query === null
      ? null
      : {
          query: find.query,
          filter: filter.value,
          of: chipCounts(every, mode)[filter.value],
          found: chipCounts(matching, mode),
        };
  // With nothing on the page the list's place says it, with the way out.
  const nothing =
    facts !== null && rows.length === 0 ? nothingFound(facts, mayAnswer, find.typed) : null;
  const goTo = (way: Way<AnswerChip>) =>
    putAnother(() => {
      place.seeAll();
      filter.choose(way.to);
    });

  // ---------------------------------------- a row

  const titles = { mode, isOpen: moment.is === "open", reader };

  function rowOpen(one: Row): ReactNode {
    const { id, entry: answer } = one;
    const check = checks.of(id);
    const trouble = work.troubleOf(id);
    const isMine = work.sending?.id === id;
    const act = isMine ? work.sending!.act : null;
    // Another change on the page, or a look at what became of the last one.
    const held = many.sending !== null || (work.sending !== null && !isMine) || act === "again";
    const buttons = mode === "change" ? answerButtons(one, buttonFacts) : [];
    // Who can do what this person cannot, or what a colleague cannot.
    const who =
      whoInstead(one, mode, { roles, reader, offered: buttons.map(({ act: each }) => each) }) ??
      whoCannot(one, mode, roles);
    const form =
      isWriting && draft !== null && answer !== null ? (
        <AnswerForm
          row={{ ...one, entry: answer }}
          trace={trace}
          failed={proof.failed}
          typed={draft.typed}
          onType={(typed) => work.type(id, typed)}
          moved={draft.moved}
          saving={act === "save"}
          held={held}
          trouble={
            trouble === null || trouble.isAboutWhy ? null : (
              <RowSays trouble={trouble} bidId={bid.id} />
            )
          }
          whyTrouble={trouble?.isAboutWhy ? trouble.words : null}
          onSave={() => work.save(one)}
          onLeave={() => work.leave(id)}
        />
      ) : null;
    return (
      <AnswerOpen
        id={id}
        bidId={bid.id}
        says={[...openWords(one, mode, reader), ...(who === null ? [] : [[who]])]}
        checking={check?.now == null ? null : checkingWords(check.now)}
        result={check?.end ?? null}
        sheets={isWide ? null : sheets}
        // The form says what the answer picked in it would mean.
        consequence={form === null ? consequenceWords(one, mode, trace, reader) : null}
        question={questionOf(one)}
        moved={work.movedOf(id)}
        unsent={
          draft !== null && form === null ? typedWords(draft.base, draft.typed) || null : null
        }
        buttons={canAct ? buttons : []}
        busy={act === "save" || act === "again" ? null : act}
        held={held}
        onAct={(which) => work.act(one, which)}
        trouble={trouble}
        form={form}
      />
    );
  }

  function row(one: Row, keys: ReturnType<ArrowRows["propsOf"]>) {
    const isOpen = one.id === openOne?.id;
    const typed = isOpen ? null : work.draftOf(one.id);
    return (
      <AnswerRow
        key={one.id}
        id={one.id}
        words={one.requirement_text}
        state={answerState(one, mode)}
        sentence={rowSentence(one, mode, reader)}
        meta={rowMeta(one, reader)}
        isNews={!isMetIn(one, mode)}
        isChecking={checks.of(one.id)?.now != null}
        unsaved={typed !== null && isTouched(typed.base, typed.typed)}
        found={
          find.query === null
            ? undefined
            : { words: foundIn(find.query, one), reason: foundIn(find.query, one, "says") }
        }
        open={isOpen}
        onPress={() => openByHand(isOpen ? null : one.id)}
        keys={keys}
        still={isOpen ? still.handlers : undefined}
      >
        {isOpen && rowOpen(one)}
      </AnswerRow>
    );
  }

  // ---------------------------------------- the page

  return (
    <main className="reqs answers" {...keepsFocus.handlers}>
      <div className="frame">
        <div className="reqs__page" ref={place.page}>
          <div className="reqs__head">
            <BackToBid bidId={bid.id} name={bid.name} />
            <ReqsNow words={words} title={title} decided={decidedOf(moment)} />
          </div>

          <StaleNotice stale={reads.stale} stopped={false} onCheckAgain={reads.now} />
          {work.gone !== null && (
            <Notice variant="info" status>
              {work.gone.words}
              {work.gone.unsent !== null && ` What you wrote is not saved: ${work.gone.unsent}`}
            </Notice>
          )}

          {moment.is === "checking" && <ListToCome />}
          {isListed && (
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
                      if (rows.length > 0) document.getElementById(rowId(rows[0].id))?.focus();
                    }}
                    hint={hintWords(every)}
                    found={
                      facts === null
                        ? null
                        : {
                            line: foundLine(facts, mayAnswer),
                            way: nothing === null ? wayOut(facts) : null,
                            aloud:
                              nothing === null
                                ? linePlain(foundLine(facts, mayAnswer))
                                : `${nothing.heading} ${nothing.under}`,
                          }
                    }
                    onWay={goTo}
                  >
                    {nothing === null && (
                      <JumpTo
                        lines={jumpLines(sections, titles)}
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
                  chips={chipsOf(every, mode, matching)}
                  value={filter.value}
                  onChange={(value) => {
                    place.chip();
                    filter.choose(value);
                  }}
                />
                {nothing === null ? (
                  <AnswerList
                    sections={sections}
                    openId={openOne?.id ?? null}
                    titles={titles}
                    isFinding={isFinding}
                    row={row}
                    confirmAll={
                      // A person who searches sees some of them, and must not
                      // confirm the rest with those.
                      mode === "change" && !isFinding ? (
                        <ConfirmAll bidId={bid.id} work={many} every={every} held={isSending} />
                      ) : null
                    }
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
                <div className="reqs__paper" {...ofRow(openOne.id)}>
                  {sheets}
                </div>
              )}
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
            consequence: (
              <RichWords
                words={finishConsequence(every, {
                  gate: moment.gate,
                  gates,
                  unsaved: work.unsaved,
                })}
              />
            ),
            box: inBar.box,
          }}
          sendBack={sendBackWords(counts.all)}
          onAsk={(decision) => {
            if (decision === "approve") {
              many.drop();
              inBar.open();
            }
            // A person says yes to a number, so it is read once more.
            void reads.now({ gates: true, lists: true });
          }}
          beforeFinish={inBar.beforeFinish}
          onDecided={reads.putGate}
          onRefused={() => void reads.now({ gates: true })}
        >
          <b>{barSays(counts, mayAnswer)}</b>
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

// The end of this page's address for one row: "#ELIG-005".
const addressOf = ({ display_code: code }: Row) => `#${encodeURIComponent(code)}`;

// This review, while what came of it is still so: once it is decided, and while
// TenderOS checks again because it was sent back.
function decidedOf(moment: PageMoment) {
  if (moment.is === "decided") return moment.gate;
  if (moment.is === "checking" && moment.again?.gate_type === "compliance_review") {
    return moment.again;
  }
  return null;
}

// The checks of single requirements that are going, and what each came to.
function useRowChecks({
  bidId,
  isAsked,
  every,
  reads,
  reader,
}: {
  bidId: string;
  isAsked: boolean;
  every: readonly Row[];
  reads: ComplianceReads;
  reader: Reader;
}) {
  const announce = useAnnounce();
  // Once asked, not again when the moment has passed and come back.
  const [isLooking, setIsLooking] = useState(isAsked);
  if (isAsked && !isLooking) setIsLooking(true);
  // Each answer as it was when its check was first heard of.
  const before = useRef(new Map<string, ComplianceResponse | null>());
  const entryOf = (id: string) => every.find((one) => one.id === id)?.entry ?? null;

  const checks = useChecks<Checked>({
    tenderId: bidId,
    look: { requirement_check: false, compliance_check: isLooking },
    readOne: async (id) => {
      const was = before.current.get(id) ?? null;
      return { before: was, now: await reads.readAnswer(id) };
    },
    ended: (operation, checked) =>
      checkEnded(operation, checked ?? { before: null, now: null }, reader),
    onGone: () => void reads.now({ lists: true }),
    setAside: SET_ASIDE,
    onEnded: (id, ended) => {
      before.current.delete(id);
      const code = every.find((one) => one.id === id)?.display_code;
      announce(code === undefined ? ended : `${code}. ${ended}`);
    },
  });
  useEffect(() => {
    for (const { requirementId: id } of checks.running) {
      if (!before.current.has(id)) before.current.set(id, entryOf(id));
    }
  });
  return checks;
}

// Two things happen here without this person's hand: TenderOS has checked the
// requirements, and somebody else has decided the review. Each is read out once.
// What this person decides themselves needs no telling: focus goes to the title.
function useSaidAsItMoves(moment: PageMoment, line: string, myId: string | null) {
  const announce = useAnnounce();
  const decided = decidedOf(moment);
  const before = useRef({ is: moment.is, decidedId: decided?.gate_id ?? null });
  useEffect(() => {
    const was = before.current;
    before.current = { is: moment.is, decidedId: decided?.gate_id ?? null };
    if (was.is === "checking" && moment.is === "open") {
      announce(`TenderOS has checked the requirements. ${line}`);
    } else if (was.is === "open" && decided !== null && decided.gate_id !== was.decidedId) {
      if (decided.decided_by !== null && decided.decided_by === myId) return;
      const by = outcomeWords(decided, myId)?.by ?? null;
      announce(by === null ? line : `${line} ${by}`);
    }
  }, [moment.is, decided, line, myId, announce]);
}
