import type { ReactNode } from "react";
import type { RequirementResponse } from "../api/client";
import { isDraftTouched, joinedWords } from "./drafts";
import type { Draft } from "./drafts";
import { JoinForm } from "./JoinForm";
import { RequirementForm } from "./RequirementForm";
import { SplitForm } from "./SplitForm";
import type { RowWork } from "./useRowWork";

// The form in the place of a row's buttons, whichever was asked for. It ties
// what a person has begun (drafts.ts) to the form that shows it, so that the
// page (routes/Requirements.tsx) only says where a form stands.

interface RowFormProps {
  // As it is on the page now. The form shows it as the person last saw it.
  one: RequirementResponse;
  draft: Draft;
  work: RowWork;
  // Every requirement of the bid, those set aside too.
  all: readonly RequirementResponse[];
  // Compliance has been checked on this run.
  isChecked: boolean;
  // A run is reading the tender.
  isRead: boolean;
  // What is under the hand has moved.
  onShifted: () => void;
  trouble: ReactNode;
}

export function RowForm({
  one,
  draft,
  work,
  all,
  isChecked,
  isRead,
  onShifted,
  trouble,
}: RowFormProps) {
  const { id } = one;
  const shared = {
    one: draft.base,
    moved: draft.moved,
    isRead,
    saving: work.sending?.id === id,
    trouble,
    onLeave: () => work.leave(id),
  };
  const send = () => work.save(one);
  const startAgain = () => work.startAgain(id);
  switch (draft.kind) {
    case "change":
      return (
        <RequirementForm
          {...shared}
          typed={draft.typed}
          onType={(typed) => work.type(id, typed)}
          onSave={send}
          onUseTheirs={shared.onLeave}
        />
      );
    case "split":
      return (
        <SplitForm
          {...shared}
          parts={draft.parts}
          onParts={(parts) => work.cut(id, parts)}
          touched={isDraftTouched(draft)}
          onShifted={onShifted}
          isChecked={isChecked}
          onSplit={send}
          onStartAgain={startAgain}
        />
      );
    case "join":
      return (
        <JoinForm
          {...shared}
          all={all}
          free={all.filter((each) => each.id !== id && work.whyNot(each) === null)}
          other={draft.other}
          onChoose={(other) => work.choose(id, other)}
          words={joinedWords(draft)}
          touched={isDraftTouched(draft)}
          forAnother={draft.words !== null && draft.wordsOf !== draft.other?.id}
          onWords={(words) => work.word(id, words)}
          onShifted={onShifted}
          onJoin={send}
          onStartAgain={startAgain}
        />
      );
  }
}
