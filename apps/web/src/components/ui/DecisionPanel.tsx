import { useEffect, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { Button } from "./Button";
import { Confirm } from "./Confirm";
import { DecisionOption } from "./DecisionOption";
import { LockIcon } from "./icons";
import { noteProblem, noteToSend } from "./note";
import { NoteField } from "./NoteField";
import { Notice } from "./Notice";
import "./DecisionPanel.css";

// One decision on one item, in the rail (DESIGN.md, "Decision panel"): the
// answers, the note an answer needs, and the button that records it. The caller
// keys it by the item, so nothing chosen for one is there for the next.
//
// Finishing the whole review is ReviewBar's.

export interface Answer<Value extends string> {
  value: Value;
  label: string;
  tone: ComponentProps<typeof DecisionOption>["tone"];
  // What it leads to.
  hint?: string;
  // Cannot be given now. The hint says why.
  unavailable?: boolean;
  // Asked before it is recorded, for an answer that cannot be taken back.
  confirm?: Pick<
    ComponentProps<typeof Confirm>,
    "question" | "tone" | "confirmLabel" | "busyLabel" | "keepLabel"
  > & { consequence: ReactNode };
}

export interface AnswerNote {
  label: string;
  help?: string;
  // What to say when it is left empty, or null when it may be.
  missing: string | null;
}

interface DecisionPanelProps<Value extends string> {
  question?: string;
  answers: readonly Answer<Value>[];
  // What TenderOS suggests. It starts chosen until something is recorded.
  suggested?: Value;
  // What is recorded, and what to say about it while it is the one chosen. Saying
  // it aloud when it happens is the caller's, who also moves on to the next item.
  recorded?: Value;
  recordedWords?: string;
  // The note this answer takes, or null for none.
  noteFor?: (answer: Value) => AnswerNote | null;
  // The note that is recorded.
  note?: string;
  confirmLabel?: string;
  busyLabel?: string;
  saving?: boolean;
  error?: string | null;
  onDecide: (answer: Value, note: string | null) => void;
  // For a person who may not decide it: who may. No answers are offered then.
  viewOnly?: ReactNode;
}

const PICK_FIRST = "Pick an answer first.";

export function DecisionPanel<Value extends string>({
  question = "Your decision",
  answers,
  suggested,
  recorded,
  recordedWords,
  noteFor = () => null,
  note: recordedNote = "",
  confirmLabel = "Confirm",
  busyLabel = "Confirming...",
  saving = false,
  error = null,
  onDecide,
  viewOnly,
}: DecisionPanelProps<Value>) {
  const [chosen, setChosen] = useState(recorded ?? suggested ?? null);
  const [note, setNote] = useState(recordedNote);
  const [problem, setProblem] = useState<"answer" | "note" | null>(null);
  const [asking, setAsking] = useState(false);
  const options = useRef<HTMLFieldSetElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  // Recorded: the question has been answered. A refusal leaves it open.
  useEffect(() => {
    if (!saving && error === null) setAsking(false);
  }, [saving, error]);

  if (viewOnly !== undefined) {
    const given = answers.find(({ value }) => value === recorded);
    return (
      <div className="decision">
        {given && (
          <p className="decision__given">
            <span className="decision__question">Decided</span> {given.label}
          </p>
        )}
        <p className="decision__locked">
          <LockIcon />
          <span>
            <b>You can follow this review but not decide it.</b> {viewOnly}
          </span>
        </p>
      </div>
    );
  }

  const answer = answers.find(({ value }) => value === chosen);
  const noteRule = chosen === null ? null : noteFor(chosen);
  const missing = noteRule?.missing ?? null;

  function send() {
    if (chosen !== null) onDecide(chosen, noteRule === null ? null : noteToSend(note));
  }

  function press() {
    if (chosen === null) {
      setProblem("answer");
      options.current?.querySelector<HTMLElement>("button:enabled")?.focus();
      return;
    }
    if (noteRule !== null && noteProblem(note, missing) !== null) {
      setProblem("note");
      field.current?.focus();
      return;
    }
    setProblem(null);
    if (answer?.confirm) setAsking(true);
    else send();
  }

  const refused = problem === "answer" ? PICK_FIRST : error;
  // Many short answers go two to a row.
  const pairs = answers.length > 3 && answers.every(({ hint }) => hint === undefined);
  return (
    <div className="decision">
      <fieldset
        ref={options}
        className={pairs ? "decision__options decision__options--pairs" : "decision__options"}
      >
        <legend className="decision__question">{question}</legend>
        {answers.map(({ value, label, tone, hint, unavailable }) => (
          <DecisionOption
            key={value}
            tone={tone}
            chosen={value === chosen}
            disabled={saving || unavailable}
            hint={
              [value === suggested && "Suggested", hint].filter(Boolean).join(". ") || undefined
            }
            onChoose={() => {
              setChosen(value);
              setProblem(null);
              setAsking(false);
            }}
          >
            {label}
          </DecisionOption>
        ))}
      </fieldset>
      {noteRule !== null && (
        <NoteField
          ref={field}
          label={noteRule.label}
          help={noteRule.help}
          value={note}
          onChange={setNote}
          disabled={saving}
          error={problem === "note" ? noteProblem(note, missing) : null}
        />
      )}
      {refused !== null && !asking && (
        <Notice variant="failed" alert>
          {refused}
        </Notice>
      )}
      <Button
        variant="primary"
        className="decision__button"
        busy={saving && !asking}
        busyLabel={busyLabel}
        onClick={press}
      >
        {confirmLabel}
      </Button>
      {asking && answer?.confirm && (
        <Confirm
          question={answer.confirm.question}
          tone={answer.confirm.tone}
          confirmLabel={answer.confirm.confirmLabel}
          busyLabel={answer.confirm.busyLabel}
          keepLabel={answer.confirm.keepLabel}
          busy={saving}
          error={error}
          onConfirm={send}
          onKeep={() => setAsking(false)}
        >
          {answer.confirm.consequence}
        </Confirm>
      )}
      {chosen === recorded && recordedWords && !saving && (
        <p className="decision__recorded">{recordedWords}</p>
      )}
    </div>
  );
}
