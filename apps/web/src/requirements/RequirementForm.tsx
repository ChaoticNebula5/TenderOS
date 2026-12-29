import { useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { RequirementResponse } from "../api/client";
import { Button } from "../components/ui/Button";
import { SelectField, TextAreaField } from "../components/ui/FormFields";
import { Notice } from "../components/ui/Notice";
import { useGrown } from "../components/ui/useGrown";
import { Trouble } from "../documents/page/Question";
import type { Edit } from "./changeRequirement";
import { whatFollows } from "./followWords";
import { FIELD, MUST, isTouched } from "./formWords";
import type { Moved } from "./formWords";
import { RichWords } from "./RichWords";
import { CATEGORIES, groupOf } from "./rowWords";
import "./RequirementForm.css";

// Changing one requirement, in the place of its buttons: what it says, whether
// it is a must, and what it is about. It opens with today's words, because
// TenderOS suggests none, and the page it came from is beside it.
//
// It holds nothing: what was typed is the page's (routes/Requirements.tsx), so
// another row can be opened and this one found again as it was. What a save
// will do is said over Save, and only when it will.

interface RequirementFormProps {
  // As it was when the form opened, or as a colleague has left it since.
  one: RequirementResponse;
  // What this person touched, and nothing else.
  typed: Edit;
  onType: (typed: Edit) => void;
  moved: Moved | null;
  // A run has begun to read the tender while this was open.
  isRead: boolean;
  saving: boolean;
  // Why the last save did not go through.
  trouble: ReactNode;
  onSave: () => void;
  onUseTheirs: () => void;
  onLeave: () => void;
}

const EMPTY = "Write what you have to meet.";
const NOTHING = "Nothing has changed.";

export function RequirementForm({
  one,
  typed,
  onType,
  moved,
  isRead,
  saving,
  trouble,
  onSave,
  onUseTheirs,
  onLeave,
}: RequirementFormProps) {
  const id = useId();
  const words = typed.requirement_text ?? one.requirement_text;
  const mandatory = typed.mandatory ?? one.mandatory;
  const category = groupOf(typed.category ?? one.category);
  const touched = isTouched(typed);

  const field = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useGrown(field, words);
  const [problem, setProblem] = useState<"empty" | "nothing" | null>(null);

  // Into the words, at their end.
  useLayoutEffect(() => {
    const area = field.current;
    area?.focus();
    area?.setSelectionRange(area.value.length, area.value.length);
  }, []);
  const appeared = moved?.at ?? null;
  useLayoutEffect(() => {
    if (appeared !== null) box.current?.focus();
  }, [appeared]);

  // A field set back to what it was is not a change.
  function type(next: Edit) {
    setProblem(null);
    const kept = { ...typed, ...next };
    if (kept.requirement_text === one.requirement_text) delete kept.requirement_text;
    if (kept.mandatory === one.mandatory) delete kept.mandatory;
    if (kept.category === groupOf(one.category)) delete kept.category;
    onType(kept);
  }

  function save() {
    if (words.trim() === "") {
      setProblem("empty");
      field.current?.focus();
    } else if (!touched) setProblem("nothing");
    else onSave();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || saving || touched) return;
    event.stopPropagation();
    onLeave();
  }

  const follows = whatFollows(one, { requirement_text: words, mandatory });

  return (
    <div
      role="group"
      aria-label={`Change ${one.display_code}`}
      className="requirement-form"
      onKeyDown={onKeyDown}
    >
      {isRead && (
        <Notice variant="warning" status>
          TenderOS has started reading the tender. You can save this now, or wait until it is done.
        </Notice>
      )}
      <TextAreaField
        ref={field}
        label={FIELD.words}
        rows={2}
        value={words}
        disabled={saving}
        error={problem === "empty" ? EMPTY : null}
        onChange={(event) => type({ requirement_text: event.target.value })}
      />
      <fieldset className="requirement-form__must" disabled={saving}>
        <legend className="form-field__label">{FIELD.must}</legend>
        {([true, false] as const).map((is) => (
          <label key={String(is)} className="docs-choice">
            <input
              type="radio"
              name={`${id}-must`}
              checked={mandatory === is}
              onChange={() => type({ mandatory: is })}
            />
            <span className="docs-choice__words">{is ? MUST.yes : MUST.no}</span>
          </label>
        ))}
      </fieldset>
      <div className="requirement-form__about">
        <SelectField
          label={FIELD.about}
          value={category}
          disabled={saving}
          onChange={(event) => type({ category: event.target.value })}
        >
          {CATEGORIES.map((one) => (
            <option key={one.value} value={one.value}>
              {one.words}
            </option>
          ))}
        </SelectField>
      </div>
      {/* There from the start, so that what appears in it is read out. */}
      <div className="requirement-form__follows" aria-live="polite">
        {follows.map((words, at) => (
          <p key={at}>
            <RichWords words={words} />
          </p>
        ))}
      </div>
      {moved === null ? (
        <>
          {problem === "nothing" && <Trouble>{NOTHING}</Trouble>}
          {trouble}
          <div className="requirement-form__buttons">
            <Button variant="primary" busy={saving} busyLabel="Saving..." onClick={save}>
              Save
            </Button>
            <Button variant="text" disabled={saving} onClick={onLeave}>
              Leave it as it was
            </Button>
          </div>
        </>
      ) : (
        <div
          ref={box}
          tabIndex={-1}
          role="group"
          aria-labelledby={`${id}-moved`}
          className="requirement-form__moved"
        >
          <p id={`${id}-moved`}>
            <b>{moved.words}</b>
          </p>
          {moved.theirs.length > 0 && (
            <dl>
              {moved.theirs.map(({ label, words }) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{words}</dd>
                </div>
              ))}
            </dl>
          )}
          {trouble}
          <div className="requirement-form__buttons">
            {/* With nothing of mine that differs from theirs, there is nothing
                to keep. */}
            {touched && (
              <Button variant="primary" busy={saving} busyLabel="Saving..." onClick={save}>
                Keep mine and save
              </Button>
            )}
            <Button
              variant={touched ? "text" : "secondary"}
              disabled={saving}
              onClick={onUseTheirs}
            >
              {moved.theirs.length > 0 ? "Use theirs" : "Leave it as it was"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
