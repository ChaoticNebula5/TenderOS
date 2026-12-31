import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ComplianceResponse, ComplianceTraceResponse } from "../api/client";
import { Button } from "../components/ui/Button";
import { noteTooLong } from "../components/ui/note";
import { NoteField } from "../components/ui/NoteField";
import { useGrown } from "../components/ui/useGrown";
import { RichWords } from "../requirementList/RichWords";
import { TheirChange } from "../requirementList/TheirChange";
import type { Moved } from "../requirementList/TheirChange";
import { CHANGE } from "./answerButtons";
import type { AnswerRow } from "./answers";
import { pickedWords } from "./consequence";
import { ANSWERS, isTouched, savedAs, tenderosSays } from "./formRules";
import type { Typed } from "./formRules";
import "../documents/page/Question.css";
import "../requirementList/RowForm.css";
import "./AnswerForm.css";

// Another answer to one requirement, or another reason for the same one, in the
// place of the row's buttons. What the answer would mean for the sign-off stands
// under the five of them and changes with the one that is picked, so nobody saves
// "met" without proof and learns afterwards that it still blocks.
//
// It holds nothing: what was typed is the page's (useAnswerWork.ts), so another row
// can be opened and this one found again as it was. What can be picked, and what a
// save does, is formRules.ts's.
//
// Escape does not close it: a reason that was written would be lost with one key.

interface AnswerFormProps {
  row: AnswerRow & { entry: ComplianceResponse };
  // Its proof: null until it is read, and when it could not be (`failed`).
  trace: ComplianceTraceResponse | null;
  failed: boolean;
  typed: Typed;
  onType: (typed: Typed) => void;
  // What a colleague or TenderOS did while this was open.
  moved: Moved | null;
  saving: boolean;
  // Another change is on its way.
  held: boolean;
  // Why the last save did not go through, and what is wrong with the reason.
  trouble: ReactNode;
  whyTrouble: string | null;
  onSave: () => void;
  onLeave: () => void;
}

const STAYS = "Your reason and your name stay beside TenderOS's answer.";
const LEAVE_EMPTY = "Leave it empty to use TenderOS's answer and its proof.";

export function AnswerForm({
  row,
  trace,
  failed,
  typed,
  onType,
  moved,
  saving,
  held,
  trouble,
  whyTrouble,
  onSave,
  onLeave,
}: AnswerFormProps) {
  const id = useId();
  const { entry } = row;
  const { act, change, missing, asksWhy } = savedAs(row, typed, trace);
  const [isAsked, setIsAsked] = useState(false);
  const why = useRef<HTMLTextAreaElement>(null);
  // Its words are given only while the box is there to measure.
  useGrown(why, asksWhy ? typed.reason : "");

  // To the answer that is picked. What was done meanwhile comes first
  // (TheirChange.tsx).
  const picked = useRef<HTMLInputElement>(null);
  const [toPicked] = useState(moved === null);
  useLayoutEffect(() => {
    if (toPicked) picked.current?.focus();
  }, [toPicked]);

  const problem = whyTrouble ?? (isAsked ? missing : null);
  // The box can come with the refusal, and the person goes where it is.
  useLayoutEffect(() => {
    if (whyTrouble !== null) why.current?.focus();
  }, [whyTrouble]);

  function type(next: Partial<Typed>) {
    setIsAsked(false);
    onType({ ...typed, ...next });
  }

  function save() {
    if (change !== null && noteTooLong(asksWhy ? typed.reason : "") === null) {
      onSave();
      return;
    }
    setIsAsked(true);
    why.current?.focus();
  }

  const touched = isTouched(entry, typed);
  const saveButton = (words: string) => (
    <Button variant="primary" busy={saving} busyLabel="Saving..." disabled={held} onClick={save}>
      {words}
    </Button>
  );
  return (
    // As the button that opened it is called: "What is the answer?" is the five's.
    <div role="group" aria-label={CHANGE} className="requirement-form answer-form">
      <fieldset className="requirement-form__must" disabled={saving}>
        <legend className="answer-form__title">What is the answer?</legend>
        {ANSWERS.map(({ status, words }) => (
          <label key={status} className="docs-choice">
            <input
              ref={typed.status === status ? picked : undefined}
              type="radio"
              name={`${id}-answer`}
              checked={typed.status === status}
              onChange={() => type({ status })}
            />
            <span className="docs-choice__words">
              {words}
              {tenderosSays(entry, status) && ", as TenderOS says"}
            </span>
          </label>
        ))}
      </fieldset>
      {/* There from the start, so that what changes in it is read out. */}
      <div className="requirement-form__follows" aria-live="polite">
        <p>
          <RichWords words={pickedWords(row, act, { trace, failed })} />
        </p>
      </div>
      {asksWhy ? (
        <NoteField
          ref={why}
          label="Why?"
          rows={1}
          value={typed.reason}
          onChange={(reason) => type({ reason })}
          disabled={saving}
          help={act.act === "take" ? LEAVE_EMPTY : STAYS}
          error={problem}
        />
      ) : (
        <p>TenderOS's own reason stands beside it again.</p>
      )}
      {moved === null ? (
        <>
          {trouble}
          <div className="requirement-form__buttons">
            {saveButton("Save the answer")}
            <Button disabled={saving} onClick={onLeave}>
              Leave it as it was
            </Button>
          </div>
        </>
      ) : (
        <TheirChange moved={moved} trouble={trouble}>
          {/* With nothing of mine that differs from what is there, there is nothing
              to keep. */}
          {touched && saveButton("Keep mine and save")}
          <Button disabled={saving} onClick={onLeave}>
            Leave it as it was
          </Button>
        </TheirChange>
      )}
    </div>
  );
}
