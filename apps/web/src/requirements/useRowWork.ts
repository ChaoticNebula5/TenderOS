import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { RequirementResponse } from "../api/client";
import type { Refusal } from "../requirementList/checkWords";
import { actId, rowId } from "../requirementList/rowIds";
import type { RowTrouble } from "../requirementList/RowSays";
import type { Checks } from "../requirementList/useChecks";
import { useAnnounce } from "../shell/announce";
import { changeRequirement, hasMoved, whatCameOf } from "./changeRequirement";
import type { Change, ChangeEnd, Edit } from "./changeRequirement";
import { draftWords, isDraftTouched, joinedWords, startParts } from "./drafts";
import type { Draft, JoinDraft, SplitDraft } from "./drafts";
import { READ_AGAIN, changedMeanwhile, didWords, goneWords } from "./followWords";
import type { Did } from "./followWords";
import { theirChanges } from "./formWords";
import { joinRequirements, whatCameOfJoin } from "./joinRequirements";
import type { Join, JoinEnd } from "./joinRequirements";
import { whyNotJoin } from "./joinWith";
import type { WhyNot } from "./joinWith";
import { isLive, needsLook, rowButtons } from "./rowWords";
import type { RowAct, RowMode } from "./rowWords";
import { crossedWords, joinSaid, lookFirst, otherWords, readBoth, splitSaid } from "./shapeWords";
import { splitRequirement, whatCameOfSplit } from "./splitRequirement";
import type { Split, SplitEnd } from "./splitRequirement";
import type { RequirementsReads } from "./useRequirementsPage";

// What a person is doing to the rows: the forms that are open, the one change
// being sent, and why the last did not go through. One change goes at a time,
// a split and a join too.
//
// It also says where focus goes after each, because only what came of a change
// decides that: to the next that needs a look, to "Bring it back", or to the
// title after the last. After a split or a join the row they made it of stays
// open: a person wants to see what they made.
//
// What each is made of is in changeRequirement.ts, splitRequirement.ts and
// joinRequirements.ts, and what is said of it in followWords.ts and
// shapeWords.ts. This keeps the state between them.

interface WorkFacts {
  reads: Pick<
    RequirementsReads,
    "detailOf" | "putOne" | "putSplit" | "putJoined" | "readDetail" | "now"
  >;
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
  // Other rows can have come under it: a form over them has gone, or is shorter
  // now. This holds the whole list, the open row in it too.
  onMoved: () => void;
  // Before a split or a join is written into the list. `ids` are the rows it
  // makes: they stay on the page under a chip and a search.
  onMade: (ids: readonly string[]) => void;
  // To the first of these that is on the page, else to the title.
  focus: (...ids: string[]) => void;
  // Before the row's form is written again, or goes, and the button they pressed
  // with it. The row stays where it is on the screen and takes the focus, or
  // that would go to the title, and the page to its top.
  holdRow: (id: string) => void;
  // They went on to the search while this was sent. Focus stays there, and no
  // other row opens under their hands.
  isSearching: () => boolean;
}

export interface RowWork {
  draftOf: (id: string) => Draft | null;
  type: (id: string, typed: Edit) => void;
  // The parts of a split, all of them.
  cut: (id: string, parts: readonly string[]) => void;
  // The one to join it with.
  choose: (id: string, other: RequirementResponse) => void;
  // What the joined one says; null for both sentences again.
  word: (id: string, words: string | null) => void;
  // Sends the form, whichever it is.
  save: (one: RequirementResponse) => void;
  // A colleague's words in place of what was typed over the old ones.
  startAgain: (id: string) => void;
  // Closes the form and lets go of what was typed.
  leave: (id: string) => void;
  act: (one: RequirementResponse, act: RowAct) => void;
  // The change being sent.
  sending: { id: string; act: RowAct | "save" } | null;
  troubleOf: (id: string) => RowTrouble | null;
  // Why this one cannot be joined with another now, or null.
  whyNot: (one: RequirementResponse) => WhyNot | null;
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

  function whyNot(one: RequirementResponse): WhyNot | null {
    const draft = drafts.get(one.id);
    return whyNotJoin(one, {
      isBusy: (facts.checks.of(one.id)?.now ?? null) !== null || sending?.id === one.id,
      isUnsaved: draft !== undefined && isDraftTouched(draft),
    });
  }

  // A run that read the tender again, or a colleague's join, can take a
  // requirement away under its form. What was typed is still this person's.
  const lost = [...drafts].find(([id]) => !facts.all.some((one) => one.id === id));
  if (lost !== undefined) {
    const [id, draft] = lost;
    setDraft(id, null);
    if (isDraftTouched(draft)) {
      setGone({ words: goneWords(draft.base.display_code), unsent: draftWords(draft) });
    }
  }

  // The one that was chosen can go too, or get a doubt on it, while nothing is
  // sent. The words stay and none is chosen.
  if (lost === undefined && sending === null) {
    for (const [id, draft] of drafts) {
      if (draft.kind !== "join" || draft.other === null) continue;
      // It may have gone because they were joined: "Check again" finds that out.
      if (trouble?.id === id && trouble.onCheckAgain !== undefined) continue;
      const { other } = draft;
      const is = facts.all.find((one) => one.id === other.id);
      const why = is === undefined ? "gone" : whyNot(is);
      if (why === null) continue;
      setDraft(id, { ...draft, other: null });
      setTrouble({ id, words: otherWords(other.display_code, why) });
      break;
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
    // Their words can be fewer, and the form of one that was set aside goes.
    now.current.onMoved();
    if (draft === null || !isLive(theirs)) {
      // With a form, "Bring it back" opens it again as it was typed.
      if (draft !== null) {
        setDraft(theirs.id, { ...draft, base: { ...theirs, rejected_at: null }, moved: null });
      }
      setTrouble({ id: theirs.id, words: draft === null ? `${words} ${READ_AGAIN}` : words });
      return;
    }
    const moved = { words, theirs: theirChanges(before, theirs), at: performance.now() };
    if (draft.kind !== "change") {
      setDraft(theirs.id, { ...draft, base: theirs, moved });
      return;
    }
    const { requirement_text, mandatory, category } = draft.typed;
    const typed: Edit = {
      ...(requirement_text !== undefined &&
        requirement_text !== theirs.requirement_text && { requirement_text }),
      ...(mandatory !== undefined && mandatory !== theirs.mandatory && { mandatory }),
      ...(category !== undefined && category !== theirs.category && { category }),
    };
    setDraft(theirs.id, { ...draft, base: theirs, typed, moved });
  }

  function showMoved(one: RequirementResponse, theirs: RequirementResponse, draft: Draft | null) {
    flushSync(() => {
      setSending(null);
      now.current.reads.putOne(theirs);
      showTheirs(one, theirs, draft);
    });
    // The button that was pressed may not be right for it any more.
    if (here.current && document.activeElement === document.body) {
      now.current.focus(...firstButtons(theirs), rowId(one.id));
    }
  }

  // Nobody can say. `again` reads once more, and only reads.
  function showUnknown(id: string, words: string, again: () => Promise<void>) {
    setSending(null);
    setTrouble({
      id,
      words,
      onCheckAgain: () => {
        setTrouble((last) => (last === null ? null : { ...last, checking: true }));
        void again();
      },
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
        showWhy(id, { words: end.refusal.words, toBid: end.refusal.toBid });
        void catchUp(one, end.refusal);
        return;
      case "unknown":
        showUnknown(id, end.words, async () => {
          const found = await whatCameOf(one, change);
          // One that was saved is held below, unless another row opens.
          if (draft !== null && found.kind !== "saved") settledAfter(id, found);
          settle(one, change, act, draft, found);
        });
        return;
      case "not_saved":
        reads.putOne(end.one);
        showWhy(id, { words: end.words });
        return;
      case "moved":
        showMoved(one, end.one, draft);
        return;
      case "saved": {
        const after = all.map((each) => (each.id === id ? end.one : each));
        const looks = new Set(after.filter(needsLook).map((each) => each.id));
        const asks = mode === "change";
        const wasAsked = asks && needsLook(one) && !needsLook(end.one);
        const isElsewhere = now.current.isSearching();
        const next =
          isElsewhere || act === "aside" || act === "restore"
            ? null
            : wasAsked
              ? nextAfter(order, id, (each) => looks.has(each))
              : act === "confirm"
                ? (order[order.indexOf(id) + 1] ?? null)
                : null;
        // What they changed stays under their eyes, unless another row opens.
        const stays = act === "save" && next === null && !isElsewhere;
        if (stays) now.current.holdRow(id);
        flushSync(() => {
          setSending(null);
          setTrouble(null);
          reads.putOne(end.one);
          if (act === "save") setDraft(id, null);
          if (next !== null) onOpen(next);
        });
        now.current.onChanged();
        if (act === "save") now.current.onMoved();
        announce(didWords(DID[act]!, end.one, asks ? looks.size : null));
        // holdRow gave it the focus.
        if (!here.current || isElsewhere || stays) return;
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

  // ---------------------------------------- a split and a join

  // It is on the bid: `write` puts it in the list. The row they made it of stays
  // open and where it is, and no other opens.
  function showMade(id: string, ids: readonly string[], write: () => void, words: string) {
    now.current.holdRow(id);
    flushSync(() => {
      now.current.onMade(ids);
      setSending(null);
      setTrouble(null);
      setDraft(id, null);
      write();
    });
    now.current.onMoved();
    announce(words);
  }

  // Why it did not go through. The hand is where the button was: a second press
  // must not send it again, nor open the next row, which can have come up there.
  // A choice that has gone takes what followed from it out of the form.
  function showWhy(id: string, why: Omit<RowTrouble, "checking">) {
    setSending(null);
    setTrouble({ id, ...why });
    now.current.onMoved();
  }

  // "Check again" goes once it is known.
  function settledAfter(id: string, end: ChangeEnd | SplitEnd | JoinEnd) {
    if (end.kind !== "unknown") now.current.holdRow(id);
  }

  function settleSplit(split: Split, draft: SplitDraft, end: SplitEnd) {
    const { shown } = split;
    const { id } = shown;
    going.current = false;
    switch (end.kind) {
      case "saved":
        showMade(
          id,
          end.all.map((part) => part.id),
          () => now.current.reads.putSplit(end.all),
          splitSaid(end.all.slice(1)),
        );
        return;
      case "moved":
        showMoved(shown, end.one, draft);
        return;
      case "refused":
        showWhy(id, { words: end.refusal.words });
        void catchUp(shown, end.refusal);
        return;
      case "not_saved":
        now.current.reads.putOne(end.one);
        showWhy(id, { words: end.words });
        return;
      case "unknown":
        showUnknown(id, end.words, async () => {
          const found = await whatCameOfSplit(split);
          settledAfter(id, found);
          settleSplit(split, draft, found);
        });
        now.current.onMoved();
    }
  }

  function settleJoin(join: Join, draft: JoinDraft, end: JoinEnd) {
    const { shown, other, words } = join;
    const { id, display_code: code } = shown;
    const { reads } = now.current;
    going.current = false;
    switch (end.kind) {
      case "saved":
        showMade(
          id,
          [id],
          () => reads.putJoined(end.one, other),
          joinSaid(end.one.display_code, other.display_code),
        );
        return;
      case "moved":
        showMoved(shown, end.one, draft);
        return;
      case "look_first":
        reads.putOne(end.one);
        showWhy(id, { words: lookFirst(code) });
        return;
      case "other":
        if (end.other === null) void reads.now({ list: true });
        else reads.putOne(end.other);
        if (end.why === "changed") {
          setDraft(id, { ...draft, other: end.other });
          const { myId } = now.current;
          const did = changedMeanwhile(other, end.other!, myId, true, other.display_code);
          showWhy(id, { words: readBoth(did) });
        } else {
          setDraft(id, { ...draft, other: null });
          showWhy(id, { words: otherWords(other.display_code, end.why) });
        }
        return;
      case "crossed":
        // What the box had is kept, and written over what stands there now.
        reads.putOne(end.one);
        setDraft(id, { ...draft, base: end.one, other: null, words, wordsOf: null });
        showWhy(id, { words: crossedWords(code, other.display_code) });
        void reads.now({ list: true });
        return;
      case "conflict":
        showWhy(id, { words: end.words, more: end.more, toCompliance: true });
        return;
      case "refused":
        showWhy(id, { words: end.refusal.words });
        void catchUp(shown, end.refusal);
        return;
      case "not_saved":
        reads.putOne(end.one);
        reads.putOne(end.other);
        showWhy(id, { words: end.words });
        return;
      case "unknown":
        showUnknown(id, end.words, async () => {
          const found = await whatCameOfJoin(join);
          settledAfter(id, found);
          settleJoin(join, draft, found);
        });
        now.current.onMoved();
    }
  }

  // ---------------------------------------- sending

  function troubleOf(id: string): RowTrouble | null {
    if (trouble?.id === id) return trouble;
    const refusal = facts.checks.of(id)?.refusal ?? null;
    return refusal === null ? null : { words: refusal.words, toBid: refusal.toBid };
  }

  // False when another is on its way.
  function begin(id: string, act: RowAct | "save"): boolean {
    if (going.current) return false;
    going.current = true;
    // Why the last one did not go through goes, and the rows under it come up.
    if (troubleOf(id) !== null) facts.onMoved();
    setSending({ id, act });
    setTrouble(null);
    setGone(null);
    facts.checks.forget(id);
    return true;
  }

  function isFresh(one: RequirementResponse): boolean {
    const read = facts.reads.detailOf(one);
    return read !== null && Date.now() - read.at < FRESH_MS;
  }

  function send(
    one: RequirementResponse,
    change: Change,
    act: RowAct | "save",
    draft: Draft | null = null,
  ) {
    if (!begin(one.id, act)) return;
    void changeRequirement(one, change, isFresh(one)).then((end) =>
      settle(one, change, act, draft, end),
    );
  }

  // ---------------------------------------- what the rows call

  function leave(id: string) {
    const draft = drafts.get(id);
    const from = draft?.from ?? "change";
    const one = facts.all.find((each) => each.id === id);
    facts.holdRow(id);
    flushSync(() => {
      setDraft(id, null);
      setTrouble(null);
    });
    facts.onMoved();
    facts.focus(actId(id, from), ...(one === undefined ? [] : firstButtons(one)), rowId(id));
  }

  function openForm(draft: Draft) {
    setTrouble(null);
    facts.checks.forget(draft.base.id);
    setDraft(draft.base.id, draft);
  }

  function act(one: RequirementResponse, which: RowAct) {
    if (going.current) return;
    setGone(null);
    switch (which) {
      case "correct":
      case "change":
        openForm({ kind: "change", base: one, typed: {}, from: which, moved: null });
        return;
      case "split":
        openForm({ kind: "split", base: one, parts: startParts(one), from: which, moved: null });
        // The form's own button says "Split it" too.
        facts.onChanged();
        return;
      case "join":
        openForm({
          kind: "join",
          base: one,
          other: null,
          words: null,
          wordsOf: null,
          from: which,
          moved: null,
        });
        facts.onChanged();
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
    const sent = { ...draft, moved: null };
    if (draft.moved !== null) {
      // What the colleague did goes from the form, with the button they pressed.
      facts.holdRow(one.id);
      facts.onMoved();
      setDraft(one.id, sent);
    }
    switch (sent.kind) {
      case "change":
        return send(one, { act: "edit", fields: sent.typed }, "save", sent);
      case "split": {
        const split: Split = {
          shown: one,
          parts: sent.parts,
          fresh: isFresh(one),
          known: new Set(facts.all.map(({ id }) => id)),
        };
        if (!begin(one.id, "split")) return;
        void splitRequirement(split).then((end) => settleSplit(split, sent, end));
        return;
      }
      case "join": {
        if (sent.other === null || !begin(one.id, "join")) return;
        const words = joinedWords(sent);
        const join: Join = { shown: one, other: sent.other, words, myId: facts.myId };
        void joinRequirements(join).then((end) => settleJoin(join, sent, end));
      }
    }
  }

  // Of the form that is open, when it is this kind.
  function write<Kind extends Draft["kind"]>(
    id: string,
    kind: Kind,
    next: (draft: Extract<Draft, { kind: Kind }>) => Partial<Extract<Draft, { kind: Kind }>>,
  ) {
    const draft = drafts.get(id);
    if (draft === undefined || draft.kind !== kind) return;
    const own = draft as Extract<Draft, { kind: Kind }>;
    setDraft(id, { ...own, ...next(own) });
  }

  return {
    draftOf: (id) => drafts.get(id) ?? null,
    type: (id, typed) => write(id, "change", () => ({ typed })),
    cut: (id, parts) => write(id, "split", () => ({ parts })),
    choose: (id, other) => {
      setTrouble(null);
      write(id, "join", () => ({ other }));
    },
    word: (id, words) =>
      write(id, "join", ({ other }) => ({
        words,
        wordsOf: words === null ? null : (other?.id ?? null),
      })),
    save,
    startAgain: (id) => {
      setTrouble(null);
      facts.onMoved();
      facts.holdRow(id);
      write(id, "split", ({ base }) => ({ parts: startParts(base), moved: null }));
      write(id, "join", () => ({ words: null, wordsOf: null, moved: null }));
    },
    leave,
    act,
    sending,
    troubleOf,
    whyNot,
    tidy: (but) =>
      setDrafts((before) => {
        const kept = [...before].filter(([id, draft]) => id === but || isDraftTouched(draft));
        return kept.length === before.size ? before : new Map(kept);
      }),
    unsaved: [...drafts.values()].filter(isDraftTouched).map(({ base }) => base.display_code),
    gone,
  };
}
