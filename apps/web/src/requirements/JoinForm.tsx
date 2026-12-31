import { useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { flushSync } from "react-dom";
import type { RequirementResponse } from "../api/client";
import { Button } from "../components/ui/Button";
import { TextAreaField, TextField } from "../components/ui/FormFields";
import { Notice } from "../components/ui/Notice";
import { useGrown } from "../components/ui/useGrown";
import { Trouble } from "../documents/page/Question";
import { whereWords } from "../requirementList/places";
import { RichWords } from "../requirementList/RichWords";
import { TheirChange } from "../requirementList/TheirChange";
import type { Moved } from "../requirementList/TheirChange";
import { offered } from "./joinWith";
import {
  CHOOSE_ONE,
  JOIN_TITLE,
  NONE_MATCH,
  STILL_YOURS,
  WAITS,
  WRITE_ONE,
  bothWords,
  joinFollows,
  moreMatch,
} from "./shapeWords";
import "../requirementList/RowForm.css";
import "./ShapeForms.css";

// "Join it": this requirement and another become one, in the place of its
// buttons. The other is deleted and nothing brings it back, so none is chosen
// as it opens, and what will happen is said once one is.
//
// The choice and the words are the page's (useRowWork.ts). Only what is typed
// in "Find another" is kept here.

interface JoinFormProps {
  // As it was when the form opened, or as a colleague has left it since.
  one: RequirementResponse;
  // Every requirement of the bid, and those of them that can be joined.
  all: readonly RequirementResponse[];
  free: readonly RequirementResponse[];
  other: RequirementResponse | null;
  onChoose: (other: RequirementResponse) => void;
  // What the one will say, and whether the person wrote it.
  words: string;
  touched: boolean;
  // They wrote it for another choice than this one.
  forAnother: boolean;
  // Null: both sentences, as they stand.
  onWords: (words: string | null) => void;
  // What is under the hand has moved.
  onShifted: () => void;
  moved: Moved | null;
  // A run has begun to read the tender while this was open.
  isRead: boolean;
  saving: boolean;
  // Why the last one did not go through.
  trouble: ReactNode;
  onJoin: () => void;
  onStartAgain: () => void;
  onLeave: () => void;
}

export function JoinForm({
  one,
  all,
  free,
  other,
  onChoose,
  words,
  touched,
  forAnother,
  onWords,
  onShifted,
  moved,
  isRead,
  saving,
  trouble,
  onJoin,
  onStartAgain,
  onLeave,
}: JoinFormProps) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<"choose" | "empty" | null>(null);
  const choices = useRef<HTMLDivElement>(null);
  const find = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useGrown(field, words);
  // The one that was chosen as this was typed. It stays in the list when another
  // is chosen, or every line would move up under the second press of a double
  // click, and that would choose a third.
  const [chosenBefore, setChosenBefore] = useState(other?.id ?? null);
  const { rows, more, hasOthers } = offered(one, all, free, typed, [
    chosenBefore,
    other?.id ?? null,
  ]);
  function type(next: string) {
    setTyped(next);
    setChosenBefore(other?.id ?? null);
  }

  // To the choices, and none is chosen by it.
  function toChoices() {
    const inputs = choices.current?.querySelectorAll("input") ?? [];
    ([...inputs].find((input) => input.checked) ?? inputs[0] ?? find.current)?.focus();
  }
  const [toList] = useState(moved === null);
  useLayoutEffect(() => {
    if (toList) toChoices();
  }, [toList]);

  function join() {
    if (other !== null && words.trim() !== "") {
      onJoin();
      return;
    }
    // What is wrong takes room, and focus can move the page: a second press
    // would choose one that nobody meant.
    onShifted();
    if (other === null) {
      setProblem("choose");
      toChoices();
    } else {
      setProblem("empty");
      field.current?.focus();
    }
  }

  // The button they press goes with it.
  function startAgain() {
    flushSync(() => {
      setProblem(null);
      onStartAgain();
    });
    (field.current ?? choices.current?.querySelector("input"))?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
    if (event.target === find.current && typed !== "") {
      event.preventDefault();
      event.stopPropagation();
      type("");
      return;
    }
    if (saving || touched) return;
    event.stopPropagation();
    onLeave();
  }

  const chooseError = problem === "choose" && other === null;
  const send = (label: string) =>
    !isRead && (
      <Button variant="primary" busy={saving} busyLabel="Joining..." onClick={join}>
        {label}
      </Button>
    );
  const apart = (
    <Button disabled={saving} onClick={onLeave}>
      Keep them apart
    </Button>
  );

  return (
    <div
      role="group"
      aria-labelledby={`${id}-ask`}
      className="requirement-form"
      onKeyDown={onKeyDown}
    >
      <div className="shape-form__head">
        <h3 id={`${id}-ask`}>{JOIN_TITLE}</h3>
      </div>
      {isRead && (
        <Notice variant="warning" status>
          {WAITS.join}
        </Notice>
      )}
      <div className="shape-form__which">
        <div
          ref={choices}
          role="radiogroup"
          aria-labelledby={`${id}-ask`}
          aria-describedby={chooseError ? `${id}-choose` : undefined}
          aria-invalid={chooseError || undefined}
          className="shape-form__choices"
        >
          {rows.map((each) => (
            <label key={each.id} className="docs-choice">
              <input
                type="radio"
                name={`${id}-other`}
                checked={each.id === other?.id}
                disabled={saving}
                onChange={() => {
                  setProblem(null);
                  onChoose(each);
                }}
              />
              <span className="docs-choice__words">
                {each.requirement_text}{" "}
                <span className="docs-choice__note">
                  {[whereWords(each), each.display_code].filter(Boolean).join(" · ")}
                </span>
              </span>
            </label>
          ))}
        </div>
        {hasOthers && (
          <div className="shape-form__find">
            <TextField
              ref={find}
              label="Find another"
              type="search"
              maxLength={100}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={typed}
              disabled={saving}
              onChange={(event) => type(event.target.value)}
            />
          </div>
        )}
        {/* There from the start, so that what appears in it is read out. */}
        <p className="shape-form__more" aria-live="polite">
          {rows.length === 0 && typed.trim() !== "" ? NONE_MATCH : more > 0 ? moreMatch(more) : ""}
        </p>
        {chooseError && (
          <div id={`${id}-choose`}>
            <Trouble>{CHOOSE_ONE}</Trouble>
          </div>
        )}
      </div>
      {(other !== null || touched) && (
        <TextAreaField
          ref={field}
          label="What the one requirement says"
          rows={3}
          value={words}
          disabled={saving}
          error={problem === "empty" ? WRITE_ONE : null}
          onChange={(event) => {
            const { value } = event.target;
            setProblem(null);
            // Set back to both sentences it is nothing that was written.
            onWords(other !== null && value === bothWords(one, other) ? null : value);
          }}
        />
      )}
      {other !== null && forAnother && (
        <div className="shape-form__yours">
          <p>{STILL_YOURS}</p>
          <Button
            variant="text"
            disabled={saving}
            onClick={() => {
              setProblem(null);
              onWords(null);
              // This goes, and "Join them" can come up under the hand.
              onShifted();
              field.current?.focus();
            }}
          >
            Start from these two
          </Button>
        </div>
      )}
      <div className="requirement-form__follows" aria-live="polite">
        {other !== null &&
          joinFollows(one, other, words).map((each, at) => (
            <p key={at}>
              <RichWords words={each} />
            </p>
          ))}
      </div>
      {moved === null ? (
        <>
          {trouble}
          <div className="requirement-form__buttons">
            {apart}
            {send("Join them")}
          </div>
        </>
      ) : (
        <TheirChange moved={moved} trouble={trouble}>
          {!touched ? (
            <>
              {apart}
              {send("Join them")}
            </>
          ) : (
            <>
              {send("Keep my words and join")}
              {moved.theirs.length > 0 ? (
                <Button variant="text" disabled={saving} onClick={startAgain}>
                  Start again from theirs
                </Button>
              ) : (
                apart
              )}
            </>
          )}
        </TheirChange>
      )}
    </div>
  );
}
