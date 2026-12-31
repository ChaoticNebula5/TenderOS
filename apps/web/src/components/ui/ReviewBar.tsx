import { useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import type { GateDecider, SignOffStep } from "../../api/client";
import { nameDeciders } from "../../gates/people";
import type { Decision, DecisionBody } from "../../gates/settleDecision";
import { holdPointer } from "../../hooks/holdPointer";
import { useHeldStill } from "../../hooks/useHeldStill";
import { Button } from "./Button";
import { DecisionOption } from "./DecisionOption";
import { FinishBar } from "./FinishBar";
import type { FinishBarWidth } from "./FinishBar";
import { noteProblem, noteToSend } from "./note";
import { NoteField } from "./NoteField";
import { Notice } from "./Notice";
import { useGrown } from "./useGrown";
import "./ReviewBar.css";

// A review's finish bar (DESIGN.md, "Finish bar"): finish it, send it back or
// stop the bid. None of them can be undone, so a press opens a question in the
// bar, in the place of the buttons, and only its answer is sent. For half a
// second after it opens nothing in the bar can be pressed (useHeldStill.ts), and
// after it closes nothing on the page takes the mouse or a finger
// (holdPointer.ts). Sending back asks for a note.
//
// What may be done comes from the review itself (can_decide, allowed_decisions
// and deciders), not from the person's role: the role says nothing about a
// review that is over, or a run that has no send-backs left.

export interface SendBackStep {
  value: SignOffStep;
  label: string;
  hint?: string;
}

// One thing that can be done with the finishing, in its question: "Confirm the 34
// met ones too."
export interface FinishBox {
  words: string;
  ticked: boolean;
  onTick: (ticked: boolean) => void;
}

interface ReviewBarProps {
  // In the question: "Finish the compliance review?"
  review: string;
  // What is done and what is left.
  children: ReactNode;
  canDecide: boolean;
  allowed: readonly string[];
  deciders: readonly GateDecider[];
  myId: string | null;
  // How many send-backs the run has had, and how many it may have.
  sendBacks?: { used: number; most: number };
  finish: { consequence: ReactNode; label?: string; box?: FinishBox | null };
  // steps: the sign-off goes back to one of them. The last is proposed.
  sendBack?: { question: string; consequence: ReactNode; steps?: readonly SendBackStep[] };
  stopConsequence?: ReactNode;
  // What the person last sent, while it is being saved and after a refusal. A
  // page they come back to opens on its question.
  sent?: Pick<DecisionBody, "decision" | "send_back_to"> | null;
  saving?: boolean;
  // Why it did not go through.
  error?: string | null;
  // Given when nobody can say yet whether it did.
  onCheckAgain?: () => void;
  checking?: boolean;
  // The note as it was last written here.
  draft?: string;
  onDraft?: (note: string) => void;
  // A question has just been opened: a page may read again what it counts, so
  // that a person says yes to a number that is still so.
  onAsk?: (decision: Decision) => void;
  // How wide the page over it is (FinishBar.tsx).
  width?: FinishBarWidth;
  onDecide: (body: DecisionBody) => void;
}

const NO_NOTE = "Say what to look at again.";

const limitWords = (most: number) =>
  most === 0
    ? "This run allows no send-backs."
    : most === 1
      ? "This run has used its one send-back."
      : `This run has used all ${most} send-backs.`;

export function ReviewBar({
  review,
  children,
  canDecide,
  allowed,
  deciders,
  myId,
  sendBacks,
  finish,
  sendBack,
  stopConsequence = "This rejects it at this review and ends the run. Everything TenderOS found stays on the bid.",
  sent = null,
  saving = false,
  error = null,
  onCheckAgain,
  checking,
  draft = "",
  onDraft,
  onAsk,
  width,
  onDecide,
}: ReviewBarProps) {
  const id = useId();
  const [asking, setAsking] = useState<Decision | null>(sent?.decision ?? null);
  const [note, setNote] = useState(draft);
  const [noteMissing, setNoteMissing] = useState(false);
  const [picked, setPicked] = useState<SignOffStep | null>(sent?.send_back_to ?? null);

  // Focus goes into the question when it opens: to the safe button, or to what
  // sending back asks for. When it closes, it goes back to the button that
  // opened it, which the question had replaced.
  const question = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  // Its words are given only while the field is there to measure.
  useGrown(field, asking === "request_changes" ? note : "");
  const safe = useRef<HTMLButtonElement>(null);
  const openers = useRef<Partial<Record<Decision, HTMLButtonElement | null>>>({});
  const before = useRef(asking);
  // The question stands where the button was, and its answer cannot be undone:
  // a double click on "Finish review" must not be a yes. As it closes the buttons
  // come back under the hand, or the page does, because the bar is lower now: one
  // on "Not yet" must not ask to stop the bid, nor answer a row behind it.
  const { changed, letGo, handlers: still } = useHeldStill();
  useLayoutEffect(() => {
    const closed = before.current;
    if (asking === closed) return;
    before.current = asking;
    if (asking === null) {
      letGo();
      holdPointer();
    } else {
      changed();
    }
    if (asking === "request_changes") {
      (question.current?.querySelector<HTMLElement>(".option") ?? field.current)?.focus();
    } else if (asking !== null) {
      safe.current?.focus();
    } else if (closed !== null) {
      (openers.current[closed] ?? openers.current.approve)?.focus();
    }
  }, [asking, changed, letGo]);
  const opens = (decision: Decision) => ({
    ref: (button: HTMLButtonElement | null) => {
      openers.current[decision] = button;
    },
    onClick: () => {
      setAsking(decision);
      onAsk?.(decision);
    },
  });

  const people = nameDeciders(deciders, myId);
  if (!canDecide) {
    // A person whose role changed as they decided: the bar they pressed in is
    // gone, and why, and what they had written, still have to be told.
    const refusal = saving ? null : error;
    return (
      <FinishBar width={width} still={still}>
        <div className="review-bar__words">
          <p>
            {children}{" "}
            {people ? `Waiting on ${people}.` : "You can follow this review but not finish it."}
          </p>
          {refusal !== null && (
            <Notice variant="failed" alert>
              {refusal}
            </Notice>
          )}
          {!saving && note.trim() !== "" && (
            <p className="review-bar__unsent">
              <b>Your note was not sent:</b> {note}
            </p>
          )}
        </div>
      </FinishBar>
    );
  }

  if (asking === null) {
    const mayReturn = sendBack !== undefined && allowed.includes("request_changes");
    const atLimit = !mayReturn && sendBacks !== undefined && sendBacks.used >= sendBacks.most;
    return (
      <FinishBar
        width={width}
        still={still}
        actions={
          <>
            {allowed.includes("reject") && (
              <Button variant="text-alarm" {...opens("reject")}>
                Stop the bid
              </Button>
            )}
            {mayReturn && <Button {...opens("request_changes")}>Send back</Button>}
            {allowed.includes("approve") && (
              <Button variant="primary" {...opens("approve")}>
                Finish review
              </Button>
            )}
          </>
        }
      >
        <p>
          {children} {people && `${people} can finish this review.`}
          {atLimit && ` ${limitWords(sendBacks.most)} You can finish the review or stop the bid.`}
        </p>
      </FinishBar>
    );
  }

  const steps = asking === "request_changes" ? (sendBack?.steps ?? []) : [];
  const step = steps.find(({ value }) => value === picked) ?? steps[steps.length - 1];

  function keep() {
    setNoteMissing(false);
    setAsking(null);
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key !== "Escape" || saving) return;
    event.stopPropagation();
    keep();
  }

  function send(decision: Decision) {
    if (decision !== "request_changes") {
      onDecide({ decision, notes: null, waive: false });
      return;
    }
    const problem = noteProblem(note, NO_NOTE) !== null;
    setNoteMissing(problem);
    if (problem) {
      field.current?.focus();
      return;
    }
    onDecide({
      decision,
      notes: noteToSend(note),
      waive: false,
      ...(step && { send_back_to: step.value }),
    });
  }

  const ask = {
    approve: {
      question: `Finish the ${review}?`,
      consequence: finish.consequence,
      keep: "Not yet",
      yes: finish.label ?? "Finish and move on",
      busy: "Finishing...",
      variant: "primary" as const,
    },
    request_changes: {
      question: sendBack?.question ?? "Send this back?",
      consequence: sendBack?.consequence,
      keep: "Keep working",
      yes: step ? `Send back to ${step.label}` : "Send back",
      busy: "Sending back...",
      variant: "primary" as const,
    },
    reject: {
      question: "Stop this bid?",
      consequence: stopConsequence,
      keep: "Keep working",
      yes: "Stop the bid",
      busy: "Stopping...",
      variant: "destructive" as const,
    },
  }[asking];
  const box = asking === "approve" ? (finish.box ?? null) : null;
  // A refusal is about the question it answered, not about the next one.
  const refused = !saving && sent?.decision === asking ? error : null;

  return (
    <FinishBar width={width} still={still}>
      <div
        ref={question}
        role="group"
        className="review-bar"
        aria-labelledby={`${id}-question`}
        aria-describedby={`${id}-consequence`}
        onKeyDown={handleKeyDown}
      >
        <div className="review-bar__words">
          <div>
            <p id={`${id}-question`} className="review-bar__question">
              {ask.question}
            </p>
            <p id={`${id}-consequence`} className="review-bar__consequence">
              {ask.consequence}
            </p>
          </div>
          {box !== null && (
            <label className="review-bar__box">
              <input
                type="checkbox"
                checked={box.ticked}
                disabled={saving}
                onChange={(event) => box.onTick(event.target.checked)}
              />
              <span>{box.words}</span>
            </label>
          )}
          {steps.length > 0 && (
            <fieldset className="review-bar__steps">
              <legend>Send the bid back to</legend>
              {steps.map(({ value, label, hint }) => (
                <DecisionOption
                  key={value}
                  tone="neutral"
                  chosen={value === step.value}
                  disabled={saving}
                  hint={hint}
                  onChoose={() => setPicked(value)}
                >
                  {label}
                </DecisionOption>
              ))}
            </fieldset>
          )}
          {asking === "request_changes" && (
            <NoteField
              ref={field}
              label="What to look at again"
              rows={2}
              value={note}
              onChange={(next) => {
                setNote(next);
                onDraft?.(next);
              }}
              disabled={saving}
              error={noteMissing ? noteProblem(note, NO_NOTE) : null}
            />
          )}
          {refused !== null && (
            <Notice variant="failed" alert>
              {refused}
            </Notice>
          )}
        </div>
        <div className="review-bar__actions">
          {refused !== null && onCheckAgain && (
            <Button variant="text" busy={checking} busyLabel="Checking..." onClick={onCheckAgain}>
              Check again
            </Button>
          )}
          <Button ref={safe} disabled={saving} onClick={keep}>
            {ask.keep}
          </Button>
          <Button
            variant={ask.variant}
            busy={saving}
            busyLabel={ask.busy}
            onClick={() => send(asking)}
          >
            {ask.yes}
          </Button>
        </div>
      </div>
    </FinishBar>
  );
}
