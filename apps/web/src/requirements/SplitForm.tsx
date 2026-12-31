import { useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode, Ref } from "react";
import { flushSync } from "react-dom";
import type { RequirementResponse } from "../api/client";
import { Button } from "../components/ui/Button";
import { TextAreaField } from "../components/ui/FormFields";
import { Notice } from "../components/ui/Notice";
import { focusAtEnd, useGrown } from "../components/ui/useGrown";
import { RichWords } from "../requirementList/RichWords";
import { TheirChange } from "../requirementList/TheirChange";
import type { Moved } from "../requirementList/TheirChange";
import {
  MOST_PARTS,
  WAITS,
  partName,
  partProblems,
  splitFollows,
  splitSays,
  splitTitle,
  takeAwayName,
} from "./shapeWords";
import "../requirementList/RowForm.css";
import "./ShapeForms.css";

// "Split it": one requirement becomes two or more, in the place of its buttons.
// Each box opens with all of its words, so a person only deletes.
//
// It holds nothing that was typed: the parts are the page's (useRowWork.ts). A
// split in which a part still says all of it, or two say the same, is not sent.

interface SplitFormProps {
  // As it was when the form opened, or as a colleague has left it since.
  one: RequirementResponse;
  parts: readonly string[];
  onParts: (parts: readonly string[]) => void;
  // A part differs from what it opened with, or one was added.
  touched: boolean;
  // What is under the hand has moved: a part came or went, or was refused.
  onShifted: () => void;
  moved: Moved | null;
  // Compliance has been checked on this run.
  isChecked: boolean;
  // A run has begun to read the tender while this was open.
  isRead: boolean;
  saving: boolean;
  // Why the last one did not go through.
  trouble: ReactNode;
  onSplit: () => void;
  onStartAgain: () => void;
  onLeave: () => void;
}

export function SplitForm({
  one,
  parts,
  onParts,
  touched,
  onShifted,
  moved,
  isChecked,
  isRead,
  saving,
  trouble,
  onSplit,
  onStartAgain,
  onLeave,
}: SplitFormProps) {
  const id = useId();
  const fields = useRef<(HTMLTextAreaElement | null)[]>([]);
  const toPart = (at: number) => focusAtEnd(fields.current[at]);

  const [toFirst] = useState(moved === null);
  useLayoutEffect(() => {
    if (toFirst) focusAtEnd(fields.current[0]);
  }, [toFirst]);

  // Once it was asked for, each problem goes as it is put right.
  const [asked, setAsked] = useState(false);
  const problems = partProblems(one, parts);

  function split() {
    const wrong = problems.findIndex((problem) => problem !== null);
    if (wrong === -1) {
      onSplit();
      return;
    }
    // What is wrong takes room, and focus can move the page.
    onShifted();
    setAsked(true);
    toPart(wrong);
  }

  // Written at once, so that focus can go to a part that is new. The button they
  // pressed can go with it, and focus must not be on it then: the page would
  // give it to its title, and go to its top.
  function shape(next: readonly string[], focusOn: number) {
    fields.current[Math.min(focusOn, parts.length - 1)]?.focus({ preventScroll: true });
    flushSync(() => {
      setAsked(false);
      onParts(next);
    });
    onShifted();
    toPart(focusOn);
  }

  function startAgain() {
    flushSync(() => {
      setAsked(false);
      onStartAgain();
    });
    toPart(0);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || saving || touched) return;
    event.stopPropagation();
    onLeave();
  }

  return (
    <div
      role="group"
      aria-labelledby={`${id}-ask`}
      aria-describedby={`${id}-says`}
      className="requirement-form"
      onKeyDown={onKeyDown}
    >
      <div className="shape-form__head">
        <h3 id={`${id}-ask`}>{splitTitle(parts.length)}</h3>
        <p id={`${id}-says`}>{splitSays(one)}</p>
      </div>
      {isRead && (
        <Notice variant="warning" status>
          {WAITS.split}
        </Notice>
      )}
      {parts.map((part, at) => (
        <PartField
          // A part has nothing to know it by but its place.
          key={at}
          ref={(area) => {
            fields.current[at] = area;
          }}
          at={at}
          words={part}
          saving={saving}
          error={asked ? problems[at] : null}
          onWords={(words) => onParts(parts.map((each, n) => (n === at ? words : each)))}
          // Two are what a split is.
          onTakeAway={
            at < 2
              ? null
              : () =>
                  shape(
                    parts.filter((_, n) => n !== at),
                    at - 1,
                  )
          }
        />
      ))}
      <div className="requirement-form__follows" aria-live="polite">
        {splitFollows(one, parts.length, isChecked).map((words, at) => (
          <p key={at}>
            <RichWords words={words} />
          </p>
        ))}
      </div>
      {moved === null ? (
        <>
          {trouble}
          <div className="requirement-form__buttons">
            {!isRead && (
              <Button variant="primary" busy={saving} busyLabel="Splitting..." onClick={split}>
                Split it
              </Button>
            )}
            {parts.length < MOST_PARTS && (
              <Button
                variant="text"
                disabled={saving}
                onClick={() => shape([...parts, one.requirement_text], parts.length)}
              >
                Add a part
              </Button>
            )}
            <Button variant="text" disabled={saving} onClick={onLeave}>
              Keep it as one
            </Button>
          </div>
        </>
      ) : (
        <TheirChange moved={moved} trouble={trouble}>
          {!isRead && (
            <Button variant="primary" busy={saving} busyLabel="Splitting..." onClick={split}>
              Keep my parts and split
            </Button>
          )}
          {moved.theirs.length > 0 ? (
            <Button variant="text" disabled={saving} onClick={startAgain}>
              Start again from theirs
            </Button>
          ) : (
            <Button variant="text" disabled={saving} onClick={onLeave}>
              Keep it as one
            </Button>
          )}
        </TheirChange>
      )}
    </div>
  );
}

interface PartFieldProps {
  ref: Ref<HTMLTextAreaElement>;
  at: number;
  words: string;
  saving: boolean;
  error: string | null;
  onWords: (words: string) => void;
  onTakeAway: (() => void) | null;
}

// One part: its own component, because each box grows with its own words.
function PartField({ ref, at, words, saving, error, onWords, onTakeAway }: PartFieldProps) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  useGrown(own, words);
  return (
    <div className="shape-form__part">
      <TextAreaField
        ref={(area) => {
          own.current = area;
          if (typeof ref === "function") ref(area);
        }}
        label={partName(at)}
        rows={2}
        value={words}
        disabled={saving}
        error={error}
        onChange={(event) => onWords(event.target.value)}
      />
      {onTakeAway !== null && (
        <Button variant="text" disabled={saving} aria-label={takeAwayName(at)} onClick={onTakeAway}>
          Take it away
        </Button>
      )}
    </div>
  );
}
