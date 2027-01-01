import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { flushSync } from "react-dom";
import type { ComplianceResponse } from "../api/client";
import { nextAfter } from "../components/ui/nextAfter";
import type { Refusal } from "../requirementList/checkWords";
import { actId, rowId, rowButtonOf } from "../requirementList/rowIds";
import type { RowTrouble } from "../requirementList/RowSays";
import type { Moved } from "../requirementList/TheirChange";
import type { Checks } from "../requirementList/useChecks";
import { useAnnounce } from "../shell/announce";
import { asideWords, didWords, goneWords, movedWords } from "./actWords";
import type { RowAct } from "./answerButtons";
import { hasNoValidProof, needsMe, needsPerson } from "./answers";
import type { AnswerRow } from "./answers";
import type { Reader } from "./answerWords";
import { barSays } from "./barWords";
import { changeAnswer, whatCameOf } from "./changeAnswer";
import type { AnswerChange, ChangeEnd } from "./changeAnswer";
import { isConfirmable } from "./confirmMany";
import { SET_ASIDE } from "./followWords";
import { asItIs, isTouched, savedAs, theirChanges, typedWords } from "./formRules";
import type { Typed } from "./formRules";
import { countsOf } from "./titleWords";
import type { ComplianceReads } from "./useCompliancePage";

// What a person is doing to the answers: the forms that are open, the one change
// being sent, and why the last did not go through. It is for this page what
// requirements/useRowWork.ts is for the other, by the same rules: one change at a
// time, what was typed is kept for each row, and what came of a change decides
// where focus goes.
//
// Nothing is read before a change is sent. The api refuses when another answer is
// there than the one on the screen, and then that one is shown and nothing is sent
// again by itself (changeAnswer.ts).
//
// After a yes the next that needs them opens, and not one that waits for somebody
// else. After a change the row stays open: a person wants to see what they did.

export interface AnswerDraft {
  code: string;
  // The answer the form is over: as it was when the form opened, or as it was left
  // since and shown in it.
  base: ComplianceResponse;
  typed: Typed;
  moved: Moved | null;
}

export interface AnswerTrouble extends RowTrouble {
  // It is said at the box "Why?".
  isAboutWhy?: true;
}

// "again": it reads what became of a change whose answer was lost.
type Sending = { id: string; act: RowAct | "save" | "again" };

interface WorkFacts {
  reads: Pick<ComplianceReads, "putAnswers" | "readAnswer" | "readDetail" | "traceOf" | "now">;
  // Every row, those a chip or a search has taken off the page too.
  every: readonly AnswerRow[];
  // The rows on the page, in its order.
  order: readonly string[];
  reader: Reader;
  checks: Checks;
  // One change at a time on the whole page: confirming all the met ones is one
  // (useConfirmAll.ts). Two presses can come before the page is drawn again.
  going: RefObject<boolean>;
  // Something else is done now: what the last one left to say of many goes.
  onBegin: () => void;
  onOpen: (id: string) => void;
  // The open row is another one now, or has other buttons, and the person's hand
  // is still where the old ones were.
  onChanged: () => void;
  // Other rows can have come under it.
  onMoved: () => void;
  // To the first of these that is on the page, else to the title.
  focus: (...ids: string[]) => void;
  // Before what is under the row is written again (requirementList/rowFocus.ts).
  holdRow: (id: string) => void;
  // "Add the proof": to the library.
  onAdd: (row: AnswerRow) => void;
}

export interface AnswerWork {
  draftOf: (id: string) => AnswerDraft | null;
  type: (id: string, typed: Typed) => void;
  save: (row: AnswerRow) => void;
  // Closes the form and lets go of what was typed.
  leave: (id: string) => void;
  act: (row: AnswerRow, act: RowAct) => void;
  sending: Sending | null;
  troubleOf: (id: string) => AnswerTrouble | null;
  // Another answer was there than the one that was pressed. Said over the buttons.
  movedOf: (id: string) => string | null;
  // Another row opens: forms that nothing was typed in close.
  tidy: (but: string | null) => void;
  // The codes of the rows with words that are not saved.
  unsaved: string[];
  // A requirement somebody was working on has left the list.
  gone: { words: string; unsent: string | null } | null;
}

// `whenGone`: what is said over the list once the row has left it.
type Kept = AnswerTrouble & { id: string; whenGone: string };

// Whether the person is still at this row: in it, on its papers beside the list, or
// nowhere, because what they pressed has gone. A row that is answered must not take
// the focus from somebody who has gone on, nor open another under their hands.
function isHandAt(id: string): boolean {
  const active = document.activeElement;
  if (active === null || active === document.body) return true;
  return active.id === rowId(id) || rowButtonOf(active) === rowId(id);
}

export function useAnswerWork(facts: WorkFacts): AnswerWork {
  const announce = useAnnounce();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, AnswerDraft>>(new Map());
  const [sending, setSending] = useState<Sending | null>(null);
  const [trouble, setTrouble] = useState<Kept | null>(null);
  const [moved, setMoved] = useState<{ id: string; words: string } | null>(null);
  const [gone, setGone] = useState<AnswerWork["gone"]>(null);

  // An answer comes back to the page as it is then, not as it was at the press.
  const now = useRef(facts);
  useLayoutEffect(() => {
    now.current = facts;
  });
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);

  const setDraft = (id: string, next: AnswerDraft | null) =>
    setDrafts((before) => {
      const after = new Map(before);
      if (next === null) after.delete(id);
      else after.set(id, next);
      return after;
    });

  // A requirement can leave the list under its form, or while the page says why a
  // press did not go through. What was typed is still this person's.
  const isListed = (id: string) => facts.every.some((row) => row.id === id);
  const lost = [...drafts].find(([id]) => !isListed(id));
  if (lost !== undefined) {
    const [id, draft] = lost;
    setDraft(id, null);
    if (isTouched(draft.base, draft.typed)) {
      setGone({
        words: trouble?.id === id ? trouble.whenGone : goneWords(draft.code),
        unsent: typedWords(draft.base, draft.typed),
      });
    }
  } else if (trouble !== null && !isListed(trouble.id)) {
    setTrouble(null);
    setGone((before) => before ?? { words: trouble.whenGone, unsent: null });
  }

  // ---------------------------------------- what came of a change

  // The page is behind what the api just said.
  function catchUp({ id }: AnswerRow, { behind }: Refusal) {
    const { reads } = now.current;
    // A role is read again by itself after a 403 (auth/AuthContext.tsx).
    if (behind === "one") void reads.readAnswer(id);
    else if (behind === "bid") void reads.now({ bid: true, gates: true });
    else if (behind === "list") void reads.now({ lists: true });
  }

  function showWhy(
    { id, display_code: code }: AnswerRow,
    why: AnswerTrouble,
    whenGone = goneWords(code),
  ) {
    setSending(null);
    setTrouble({ id, whenGone, ...why });
    // The hand is where the button was, and the next row can have come up there.
    now.current.onMoved();
  }

  // Another answer is there now. It is shown, and nothing of theirs was written.
  function showMoved(row: AnswerRow, theirs: ComplianceResponse, draft: AnswerDraft | null) {
    const { id } = row;
    const { reads, reader } = now.current;
    const before = draft?.base ?? row.entry!;
    const words = movedWords(before, theirs, reader, draft !== null);
    flushSync(() => {
      setSending(null);
      setTrouble(null);
      if (row.entry!.updated_at !== theirs.updated_at) reads.putAnswers([theirs]);
      if (draft === null) setMoved({ id, words });
      else {
        const what = theirChanges(before, theirs);
        // It takes the focus itself (TheirChange.tsx).
        setDraft(id, {
          ...draft,
          base: theirs,
          moved: { words, theirs: what, at: performance.now() },
        });
      }
    });
    now.current.onMoved();
    if (theirs.requirement_changed_at !== before.requirement_changed_at) void reads.readDetail(id);
    if (draft !== null || !here.current) return;
    if (isHandAt(id)) now.current.focus(actId(id, "moved"), rowId(id));
    else announce(`${row.display_code}. ${words}`);
  }

  // Nobody can say. "Check again" reads once more, and only reads.
  function showUnknown(
    row: AnswerRow,
    change: AnswerChange,
    draft: AnswerDraft | null,
    words: string,
  ) {
    const { id } = row;
    showWhy(row, {
      words,
      onCheckAgain: () => {
        const { going, reader } = now.current;
        if (going.current) return;
        going.current = true;
        setSending({ id, act: "again" });
        setTrouble((last) => (last === null ? null : { ...last, checking: true }));
        void whatCameOf(row.entry!, change, reader.myId).then((end) => {
          // "Check again" goes once it is known.
          if (end.kind !== "unknown" && isHandAt(id)) now.current.holdRow(id);
          settle(row, change, draft, end);
        });
      },
    });
  }

  function settle(row: AnswerRow, change: AnswerChange, draft: AnswerDraft | null, end: ChangeEnd) {
    now.current.going.current = false;
    switch (end.kind) {
      case "refused": {
        const { words, toBid, isAboutWhy } = end.refusal;
        showWhy(row, { words, toBid, ...(draft !== null && { isAboutWhy }) });
        catchUp(row, end.refusal);
        return;
      }
      case "not_saved":
        showWhy(row, { words: end.words });
        return;
      case "unknown":
        showUnknown(row, change, draft, end.words);
        return;
      case "moved":
        showMoved(row, end.entry, draft);
        return;
      case "saved":
        showSaved(row, change, draft !== null, end.entry);
    }
  }

  function showSaved(
    row: AnswerRow,
    change: AnswerChange,
    isForm: boolean,
    entry: ComplianceResponse,
  ) {
    const { id } = row;
    const { reads, every, order, focus, onOpen, holdRow } = now.current;
    const after = every.map((each) => (each.id === id ? { ...each, entry } : each));
    const counts = countsOf(after);
    const isElsewhere = !isHandAt(id);
    // The proof ran out between the look and the press: the row says so, and it is
    // the news now.
    const ranOut = hasNoValidProof({ entry }) && !hasNoValidProof(row);
    const wasAsked = needsPerson(row);
    // Never one that is closed to them.
    const isNext = wasAsked ? needsMe : isConfirmable;
    const wanted = new Set(after.filter(isNext).map((each) => each.id));
    const next =
      isForm || isElsewhere || ranOut ? null : nextAfter(order, id, (each) => wanted.has(each));

    if (isForm && !isElsewhere) holdRow(id);
    flushSync(() => {
      setSending(null);
      setTrouble(null);
      setMoved(null);
      reads.putAnswers([entry]);
      if (isForm) setDraft(id, null);
      if (next !== null) onOpen(next);
    });
    now.current.onChanged();
    now.current.onMoved();
    announce(didWords(change.act, entry, barSays(counts, true)));
    // holdRow gave a form's row the focus.
    if (!here.current || isElsewhere || isForm) return;
    if (next !== null) focus(rowId(next));
    else if (wasAsked && counts.mine === 0 && !ranOut) focus();
    else focus(rowId(id));
  }

  // ---------------------------------------- sending
  // One change at a time: `act` and `save` ask whether one is on its way.

  function troubleOf(id: string): AnswerTrouble | null {
    if (trouble?.id === id) return trouble;
    const refusal = facts.checks.of(id)?.refusal ?? null;
    return refusal === null ? null : { words: refusal.words, toBid: refusal.toBid };
  }

  // What the last press left to say goes, and the rows under it come up.
  function forget(id: string) {
    const said = facts.checks.of(id);
    if (troubleOf(id) !== null || moved?.id === id || said?.end != null) facts.onMoved();
    setTrouble(null);
    setMoved(null);
    setGone(null);
    facts.checks.forget(id);
    facts.onBegin();
  }

  function send(
    row: AnswerRow,
    change: AnswerChange,
    act: Sending["act"],
    draft: AnswerDraft | null = null,
  ) {
    const { going, reader } = facts;
    going.current = true;
    forget(row.id);
    setSending({ id: row.id, act });
    void changeAnswer(row.entry!, change, reader.myId).then((end) =>
      settle(row, change, draft, end),
    );
  }

  // ---------------------------------------- what the rows call

  function check(row: AnswerRow) {
    const { id, display_code: code } = row;
    forget(id);
    let asked: Promise<Refusal | null> | null = null;
    flushSync(() => {
      asked = facts.checks.start(id, "compliance_check");
    });
    // Its buttons go while it is checked.
    facts.onChanged();
    facts.focus(rowId(id));
    void asked!.then((refusal: Refusal | null) => {
      if (refusal === null) return;
      if (refusal.behind === "list") {
        const whenGone = refusal === SET_ASIDE ? asideWords(code) : goneWords(code);
        setTrouble({ id, whenGone, words: refusal.words });
      }
      catchUp(row, refusal);
    });
  }

  function act(row: AnswerRow, which: RowAct) {
    if (facts.going.current) return;
    switch (which) {
      case "keep":
      case "take":
        return send(row, { act: which }, which);
      case "check":
        return check(row);
      case "proof":
        return facts.onAdd(row);
      case "change": {
        forget(row.id);
        const base = row.entry!;
        setDraft(row.id, { code: row.display_code, base, typed: asItIs(base), moved: null });
        // The second press of a double click would pick another answer.
        facts.onChanged();
      }
    }
  }

  function save(row: AnswerRow) {
    const draft = drafts.get(row.id);
    const { entry } = row;
    if (draft === undefined || entry === null || facts.going.current) return;
    // The answer has moved on already, by a read since the form opened.
    if (entry.updated_at !== draft.base.updated_at) {
      showMoved(row, entry, draft);
      return;
    }
    const { change } = savedAs({ ...row, entry }, draft.typed, facts.reads.traceOf(entry));
    if (change === null) return;
    const sent = { ...draft, moved: null };
    if (draft.moved !== null) {
      // What the colleague did goes from the form, with the button they pressed.
      facts.holdRow(row.id);
      facts.onMoved();
      setDraft(row.id, sent);
    }
    send(row, change, "save", sent);
  }

  return {
    draftOf: (id) => drafts.get(id) ?? null,
    type: (id, typed) => {
      const draft = drafts.get(id);
      if (draft === undefined) return;
      setDraft(id, { ...draft, typed });
      if (trouble?.isAboutWhy) setTrouble(null);
    },
    save,
    leave: (id) => {
      facts.holdRow(id);
      flushSync(() => {
        setDraft(id, null);
        setTrouble(null);
      });
      facts.onMoved();
      facts.focus(actId(id, "change"), rowId(id));
    },
    act,
    sending,
    troubleOf,
    movedOf: (id) => (moved?.id === id ? moved.words : null),
    tidy: (but) =>
      setDrafts((before) => {
        const kept = [...before].filter(
          ([id, { base, typed }]) => id === but || isTouched(base, typed),
        );
        return kept.length === before.size ? before : new Map(kept);
      }),
    unsaved: [...drafts.values()]
      .filter(({ base, typed }) => isTouched(base, typed))
      .map(({ code }) => code),
    gone,
  };
}
