import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { RequirementResponse } from "../api/client";
import { useAnnounce } from "../shell/announce";
import { changeRequirement, hasMoved, whatCameOf } from "./changeRequirement";
import type { Change, ChangeEnd, Edit } from "./changeRequirement";
import { READ_AGAIN, changedMeanwhile, didWords, goneWords } from "./followWords";
import type { Did, Refusal } from "./followWords";
import { isTouched, theirChanges, typedWords } from "./formWords";
import type { Moved } from "./formWords";
import { actId, rowId } from "./rowIds";
import type { RowTrouble } from "./RequirementRow";
import { isLive, needsLook, rowButtons } from "./rowWords";
import type { RowAct, RowMode } from "./rowWords";
import type { Checks } from "./useChecks";
import type { RequirementsReads } from "./useRequirementsPage";

// What a person is doing to the rows: the forms that are open, the one change
// being sent, and why the last did not go through. One change goes at a time.
//
// It also says where focus goes after each, because only what came of a change
// decides that: to the next that needs a look, to "Bring it back", or to the
// title after the last.
//
// What a change is made of is in changeRequirement.ts, and what is said of it
// in followWords.ts. This keeps the state between the two.

export interface Draft {
  // The requirement as this person last saw it over the form. The row behind
  // may have moved on since.
  base: RequirementResponse;
  // What they touched, and nothing else.
  typed: Edit;
  // The button that opened it.
  from: "correct" | "change";
  moved: Moved | null;
}

interface WorkFacts {
  reads: Pick<RequirementsReads, "detailOf" | "putOne" | "readDetail" | "now">;
  // Every requirement, those set aside too.
  all: readonly RequirementResponse[];
  // The rows on the page, in its order.
  order: readonly string[];
  mode: RowMode;
  myId: string | null;
  checks: Checks;
  onOpen: (id: string) => void;
  // The open row is another one now, or has other buttons, and the person's hand
  // is still where the old ones were.
  onChanged: () => void;
  // To the first of these that is on the page, else to the title.
  focus: (...ids: string[]) => void;
}

export interface RowWork {
  draftOf: (id: string) => Draft | null;
  type: (id: string, typed: Edit) => void;
  save: (one: RequirementResponse) => void;
  // Closes the form and lets go of what was typed.
  leave: (id: string) => void;
  act: (one: RequirementResponse, act: RowAct) => void;
  // The change being sent.
  sending: { id: string; act: RowAct | "save" } | null;
  troubleOf: (id: string) => RowTrouble | null;
  // Another row opens: forms that nothing was typed in close.
  tidy: (but: string | null) => void;
  // The codes of the rows with words that are not saved.
  unsaved: string[];
  // A requirement somebody was working on has left the bid.
  gone: { words: string; unsent: string | null } | null;
}

const FRESH_MS = 10_000;

// The next in the page's order that is wanted, from this one on and round to
// the top.
export function nextAfter(
  order: readonly string[],
  id: string,
  wanted: (id: string) => boolean,
): string | null {
  const at = order.indexOf(id);
  return [...order.slice(at + 1), ...order.slice(0, Math.max(at, 0))].find(wanted) ?? null;
}

const DID: Partial<Record<RowAct | "save", Did>> = {
  confirm: "confirmed",
  save: "saved",
  optional: "optional",
  aside: "aside",
  restore: "restored",
};

export function useRowWork(facts: WorkFacts): RowWork {
  const announce = useAnnounce();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const [sending, setSending] = useState<RowWork["sending"]>(null);
  const [trouble, setTrouble] = useState<(RowTrouble & { id: string }) | null>(null);
  const [gone, setGone] = useState<RowWork["gone"]>(null);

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
  // Two presses can come before the page is drawn again.
  const going = useRef(false);

  const setDraft = (id: string, next: Draft | null) =>
    setDrafts((before) => {
      const after = new Map(before);
      if (next === null) after.delete(id);
      else after.set(id, next);
      return after;
    });

  // A run that read the tender again, or a colleague's join, can take a
  // requirement away under its form. What was typed is still this person's.
  const lost = [...drafts].find(([id]) => !facts.all.some((one) => one.id === id));
  if (lost !== undefined) {
    const [id, { base, typed }] = lost;
    setDraft(id, null);
    if (isTouched(typed)) {
      setGone({ words: goneWords(base.display_code), unsent: typedWords(typed) });
    }
  }

  // ---------------------------------------- what came of a change

  // The page is behind what the api just said.
  async function catchUp(one: RequirementResponse, { behind }: Refusal) {
    const { reads } = now.current;
    // A role is read again by itself after a 403 (auth/AuthContext.tsx).
    if (behind === "one") await reads.readDetail(one.id);
    else if (behind === "bid") await reads.now();
    else if (behind === "list") {
      await reads.now({ list: true });
      if (now.current.all.some(({ id }) => id === one.id)) return;
      setGone((before) => before ?? { words: goneWords(one.display_code), unsent: null });
    }
  }

  // A colleague was here first, or a run marked what it came from. Theirs is
  // shown and nothing was sent.
  function showTheirs(
    before: RequirementResponse,
    theirs: RequirementResponse,
    draft: Draft | null,
  ) {
    const words = changedMeanwhile(before, theirs, now.current.myId, draft !== null);
    now.current.onChanged();
    if (draft === null || !isLive(theirs)) {
      // With a form, "Bring it back" opens it again as it was typed.
      if (draft !== null) {
        setDraft(theirs.id, { ...draft, base: { ...theirs, rejected_at: null }, moved: null });
      }
      setTrouble({ id: theirs.id, words: draft === null ? `${words} ${READ_AGAIN}` : words });
      return;
    }
    const { requirement_text, mandatory, category } = draft.typed;
    const typed: Edit = {
      ...(requirement_text !== undefined &&
        requirement_text !== theirs.requirement_text && { requirement_text }),
      ...(mandatory !== undefined && mandatory !== theirs.mandatory && { mandatory }),
      ...(category !== undefined && category !== theirs.category && { category }),
    };
    setDraft(theirs.id, {
      ...draft,
      base: theirs,
      typed,
      moved: { words, theirs: theirChanges(before, theirs), at: performance.now() },
    });
  }

  function settle(
    one: RequirementResponse,
    change: Change,
    act: RowAct | "save",
    draft: Draft | null,
    end: ChangeEnd,
  ) {
    const { reads, focus, onOpen, mode, order, all } = now.current;
    going.current = false;
    const { id } = one;
    switch (end.kind) {
      case "refused":
        setSending(null);
        setTrouble({ id, words: end.refusal.words, toBid: end.refusal.toBid });
        void catchUp(one, end.refusal);
        return;
      case "unknown":
        setSending(null);
        setTrouble({
          id,
          words: end.words,
          onCheckAgain: () => {
            void (async () => {
              setTrouble((last) => (last === null ? null : { ...last, checking: true }));
              settle(one, change, act, draft, await whatCameOf(one, change));
            })();
          },
        });
        return;
      case "not_saved":
        setSending(null);
        reads.putOne(end.one);
        setTrouble({ id, words: end.words });
        return;
      case "moved":
        flushSync(() => {
          setSending(null);
          reads.putOne(end.one);
          showTheirs(one, end.one, draft);
        });
        // The button that was pressed may not be right for it any more.
        if (here.current && document.activeElement === document.body) {
          focus(...firstButtons(end.one), rowId(id));
        }
        return;
      case "saved": {
        const after = all.map((each) => (each.id === id ? end.one : each));
        const looks = new Set(after.filter(needsLook).map((each) => each.id));
        const asks = mode === "change";
        const wasAsked = asks && needsLook(one) && !needsLook(end.one);
        const next =
          act === "aside" || act === "restore"
            ? null
            : wasAsked
              ? nextAfter(order, id, (each) => looks.has(each))
              : act === "confirm"
                ? (order[order.indexOf(id) + 1] ?? null)
                : null;
        flushSync(() => {
          setSending(null);
          setTrouble(null);
          reads.putOne(end.one);
          if (act === "save") setDraft(id, null);
          if (next !== null) onOpen(next);
        });
        now.current.onChanged();
        announce(didWords(DID[act]!, end.one, asks ? looks.size : null));
        if (!here.current) return;
        if (next !== null) focus(rowId(next));
        else if (act === "aside") focus(actId(id, "restore"), rowId(id));
        else if (act === "restore") focus(...firstButtons(end.one), rowId(id));
        else if (wasAsked && looks.size === 0) focus();
        else focus(rowId(id));
      }
    }
  }

  const firstButtons = (one: RequirementResponse) =>
    rowButtons(one, now.current.mode)
      .slice(0, 1)
      .map(({ act }) => actId(one.id, act));

  function send(
    one: RequirementResponse,
    change: Change,
    act: RowAct | "save",
    draft: Draft | null = null,
  ) {
    if (going.current) return;
    going.current = true;
    setSending({ id: one.id, act });
    setTrouble(null);
    setGone(null);
    facts.checks.forget(one.id);
    const read = facts.reads.detailOf(one);
    const isFresh = read !== null && Date.now() - read.at < FRESH_MS;
    void changeRequirement(one, change, isFresh).then((end) =>
      settle(one, change, act, draft, end),
    );
  }

  // ---------------------------------------- what the rows call

  function leave(id: string) {
    const from = drafts.get(id)?.from ?? "change";
    const one = facts.all.find((each) => each.id === id);
    flushSync(() => {
      setDraft(id, null);
      setTrouble(null);
    });
    facts.onChanged();
    facts.focus(actId(id, from), ...(one === undefined ? [] : firstButtons(one)), rowId(id));
  }

  function act(one: RequirementResponse, which: RowAct) {
    if (going.current) return;
    setGone(null);
    switch (which) {
      case "correct":
      case "change":
        setTrouble(null);
        facts.checks.forget(one.id);
        setDraft(one.id, { base: one, typed: {}, from: which, moved: null });
        return;
      case "confirm":
        return send(one, { act: "confirm" }, which);
      case "aside":
        return send(one, { act: "aside" }, which);
      case "restore":
        return send(one, { act: "restore" }, which);
      case "optional":
        return send(one, { act: "edit", fields: { mandatory: false } }, which);
      case "check":
      case "compliance": {
        setTrouble(null);
        let asked: Promise<Refusal | null> | null = null;
        flushSync(() => {
          asked = facts.checks.start(
            one.id,
            which === "check" ? "requirement_check" : "compliance_check",
          );
        });
        // Its buttons go while it is checked.
        facts.onChanged();
        facts.focus(rowId(one.id));
        void asked!.then((refusal: Refusal | null) => {
          if (refusal !== null) void catchUp(one, refusal);
        });
      }
    }
  }

  function save(one: RequirementResponse) {
    const draft = drafts.get(one.id);
    if (draft === undefined || going.current) return;
    // The row has moved on already, by a read since the form opened.
    if (hasMoved(draft.base, one)) {
      setTrouble(null);
      showTheirs(draft.base, one, draft);
      return;
    }
    if (draft.moved !== null) setDraft(one.id, { ...draft, moved: null });
    send(one, { act: "edit", fields: draft.typed }, "save", { ...draft, moved: null });
  }

  return {
    draftOf: (id) => drafts.get(id) ?? null,
    type: (id, typed) => {
      const draft = drafts.get(id);
      if (draft !== undefined) setDraft(id, { ...draft, typed });
    },
    save,
    leave,
    act,
    sending,
    troubleOf: (id) => {
      if (trouble?.id === id) return trouble;
      const refusal = facts.checks.of(id)?.refusal ?? null;
      return refusal === null ? null : { words: refusal.words, toBid: refusal.toBid };
    },
    tidy: (but) =>
      setDrafts((before) => {
        const kept = [...before].filter(([id, { typed }]) => id === but || isTouched(typed));
        return kept.length === before.size ? before : new Map(kept);
      }),
    unsaved: [...drafts.values()]
      .filter(({ typed }) => isTouched(typed))
      .map(({ base }) => base.display_code),
    gone,
  };
}
