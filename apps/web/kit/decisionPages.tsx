import { useState } from "react";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import type { GateDecider } from "../src/api/client";
import { Button } from "../src/components/ui/Button";
import { DecisionPanel } from "../src/components/ui/DecisionPanel";
import type { Answer, AnswerNote } from "../src/components/ui/DecisionPanel";
import { SelectField } from "../src/components/ui/FormFields";
import { Outcome } from "../src/components/ui/Outcome";
import { OutcomeLine, OutcomeLines } from "../src/components/ui/OutcomeLine";
import { ReviewBar } from "../src/components/ui/ReviewBar";
import { Sample } from "./Sample";

// The gallery's pages for deciding: one item, a whole review, what came of it,
// and the line for a person who has left. Everything on them is made up.

// What a screen does when an answer comes back.
const SOON_MS = 700;

type Verdict = "met" | "partly" | "not" | "none" | "reply";
const VERDICTS: readonly Answer<Verdict>[] = [
  { value: "met", label: "Met", tone: "amber" },
  { value: "partly", label: "Partly met", tone: "slate" },
  { value: "not", label: "Not met", tone: "alarm" },
  { value: "none", label: "No evidence", tone: "alarm" },
  { value: "reply", label: "Needs a pre-bid reply", tone: "neutral" },
];
const reasonFor = (verdict: Verdict): AnswerNote | null =>
  verdict === "partly"
    ? null
    : {
        label: "Your reason",
        help: "Shown as the reason for this answer.",
        missing: "Add your reason to change TenderOS's answer.",
      };

type Finding = "fix" | "accept" | "leave";
const FINDINGS: readonly Answer<Finding>[] = [
  { value: "fix", label: "Fix it", tone: "neutral", hint: "TenderOS drafts the section again." },
  {
    value: "accept",
    label: "Accept it",
    tone: "neutral",
    hint: "It stays as it is, with your reason.",
    confirm: {
      question: "Accept this finding?",
      consequence: "It cannot be opened again in this run.",
      tone: "neutral",
      confirmLabel: "Accept it",
      busyLabel: "Accepting...",
      keepLabel: "Not yet",
    },
  },
  {
    value: "leave",
    label: "Leave it open",
    tone: "neutral",
    hint: "A critical finding cannot be left open.",
    unavailable: true,
  },
];

// Confirm works here: it saves for a moment, then says so.
function LivePanel() {
  const [recorded, setRecorded] = useState<Verdict>();
  const [saving, setSaving] = useState(false);
  return (
    <DecisionPanel
      answers={VERDICTS}
      suggested="partly"
      noteFor={reasonFor}
      recorded={recorded}
      recordedWords="Confirmed. You can change it later."
      saving={saving}
      onDecide={(verdict) => {
        setSaving(true);
        setTimeout(() => {
          setRecorded(verdict);
          setSaving(false);
        }, SOON_MS);
      }}
    />
  );
}

const nothing = () => {};

export function DecisionPage() {
  return (
    <>
      <Sample name="A suggestion, and an answer that needs a reason">
        <div className="kit__rail">
          <LivePanel />
        </div>
      </Sample>
      <Sample name="One that asks first, and one that cannot be given">
        <div className="kit__rail">
          <DecisionPanel
            question="What to do with this finding"
            answers={FINDINGS}
            confirmLabel="Record it"
            onDecide={nothing}
          />
        </div>
      </Sample>
      <Sample name="Saving">
        <div className="kit__rail">
          <DecisionPanel
            answers={VERDICTS}
            suggested="partly"
            recorded="not"
            note="The renewal audit is after the deadline."
            noteFor={reasonFor}
            saving
            onDecide={nothing}
          />
        </div>
      </Sample>
      <Sample name="Refused">
        <div className="kit__rail">
          <DecisionPanel
            answers={VERDICTS.slice(0, 3)}
            suggested="met"
            error="Your decision has not been saved. Try again."
            onDecide={nothing}
          />
        </div>
      </Sample>
      <Sample name="Only reading: decided, and not decided yet">
        <div className="kit__rail">
          <DecisionPanel
            answers={VERDICTS}
            recorded="met"
            onDecide={nothing}
            viewOnly="Asha Rao, Vikram Menon or Meera Iyer can."
          />
        </div>
        <div className="kit__rail">
          <DecisionPanel
            answers={VERDICTS}
            onDecide={nothing}
            viewOnly="Asha Rao, Vikram Menon or Meera Iyer can."
          />
        </div>
      </Sample>
    </>
  );
}

const NOTE = "The Delhi telecom works are similar works.\nVikram has the client's certificate.";

export function OutcomePage() {
  return (
    <>
      <Sample name="Finished">
        <Outcome
          words={{ title: { plain: "Compliance", italic: "confirmed." }, by: null, note: null }}
          actions={
            <>
              <Button variant="primary">Confirm the team</Button>
              <Button>Back to the bid</Button>
            </>
          }
        >
          <p>All 41 requirements have an answer. The team review is ready.</p>
        </Outcome>
      </Sample>
      <Sample name="Sent back, with the note">
        <Outcome
          words={{
            title: { plain: "Sent back to", italic: "TenderOS." },
            by: null,
            note: { label: "Your note:", text: NOTE },
          }}
          actions={<Button variant="primary">Back to the bid</Button>}
        >
          <p>It is checking compliance again with your note. This review opens again after that.</p>
        </Outcome>
      </Sample>
      <Sample name="Stopped">
        <Outcome
          words={{ title: { plain: "This bid is stopped.", italic: null }, by: null, note: null }}
          actions={<Button variant="primary">Back to Home</Button>}
        >
          <p>It was rejected at the compliance review. Everything found so far stays on the bid.</p>
        </Outcome>
      </Sample>
      <Sample name="Decided by somebody else">
        <Outcome
          words={{
            title: { plain: "Pricing", italic: "approved." },
            by: "Asha Rao finished this review, 16 Dec, 08:25.",
            note: null,
          }}
        />
      </Sample>
      <Sample name="Decided by somebody else, while you were writing">
        <Outcome
          words={{
            title: { plain: "Team", italic: "confirmed." },
            by: "Asha Rao finished this review, 16 Dec, 08:25.",
            note: null,
          }}
          late="Asha Rao had already approved this review, 16 Dec, 08:25. Your decision was not saved."
          unsentNote={NOTE}
        />
      </Sample>
      <Sample name="Closed, because the run was cancelled">
        <Outcome
          words={{
            title: { plain: "This review is closed.", italic: null },
            by: "Its run was cancelled, 16 Dec, 08:25.",
            note: null,
          }}
        />
      </Sample>
    </>
  );
}

const LINES: readonly {
  id: string;
  tone: "done" | "failed";
  text: string;
  open?: true;
}[] = [
  { id: "saved", tone: "done", text: "Compliance review approved on Kaveri Metro signalling." },
  {
    id: "late",
    tone: "failed",
    text: "Final readiness on Port operations platform: Asha Rao had already approved this review, 16 Dec, 08:25. Your decision was not saved.",
  },
  {
    id: "unknown",
    tone: "failed",
    text: "Resource selection on Depot works: Could not reach the server, so it is not known whether your decision was saved.",
    open: true,
  },
];

// The lines stay at the top of the window, so the page is long enough to scroll.
export function OutcomeLinePage() {
  const [shown, setShown] = useState(LINES);
  const [checking, setChecking] = useState(false);
  return (
    <MemoryRouter>
      {shown.length > 0 && (
        <OutcomeLines>
          {shown.map(({ id, tone, text, open }) => (
            <OutcomeLine
              key={id}
              tone={tone}
              to="/"
              onDismiss={() => setShown((was) => was.filter((one) => one.id !== id))}
              onCheckAgain={
                open &&
                (() => {
                  setChecking(true);
                  setTimeout(() => setChecking(false), SOON_MS);
                })
              }
              checking={checking}
            >
              {text}
            </OutcomeLine>
          ))}
        </OutcomeLines>
      )}
      <div className="kit__under-line">
        <Button onClick={() => setTimeout(() => setShown(LINES), SOON_MS)}>
          Say them again in a moment
        </Button>
        {Array.from({ length: 14 }, (_, i) => (
          <Button key={i}>Item {i + 1} on the page</Button>
        ))}
      </div>
    </MemoryRouter>
  );
}

const person = (user_id: string, display_name: string): GateDecider => ({
  user_id,
  display_name,
  role: "bid_manager",
});
const ME = "me";
const THREE = [
  person("asha", "Asha Rao"),
  person("vikram", "Vikram Menon"),
  person("meera", "Meera Iyer"),
];
const WITH_ME = [person("vikram", "Vikram Menon"), person(ME, "Asha Rao")];
const MANY = [
  ...THREE,
  person("priya", "Priya Nair"),
  person("karan", "Karan Bhatia"),
  person("farah", "Farah Khan"),
  person("dev", "Dev Patel"),
];

type BarProps = ComponentProps<typeof ReviewBar>;

const DECIDING: Omit<BarProps, "onDecide"> = {
  review: "compliance review",
  children: (
    <>
      <b>4 of 4 reviewed.</b> Nothing is open.
    </>
  ),
  canDecide: true,
  allowed: ["approve", "reject", "request_changes"],
  deciders: WITH_ME,
  myId: ME,
  sendBacks: { used: 1, most: 3 },
  finish: { consequence: "The team review is next. You cannot change these answers after that." },
  sendBack: {
    question: "Send back for another check?",
    consequence: "TenderOS checks compliance again with your note, then reopens this review.",
  },
};

const BARS = {
  deciding: { label: "Deciding", more: {} },
  step: {
    label: "A sign-off, which goes back to a step",
    more: {
      review: "sign-off",
      children: <b>Nothing is open.</b>,
      finish: { consequence: "The bid is ready to submit.", label: "Sign off" },
      sendBack: {
        question: "Send the bid back to a step?",
        consequence: "That step and every step after it run again with your note.",
        steps: [
          { value: "requirements", label: "Requirements" },
          { value: "compliance", label: "Compliance" },
          { value: "team", label: "Team" },
          { value: "pricing", label: "Pricing" },
          { value: "proposal", label: "Proposal", hint: "Your own edits are kept." },
        ],
      },
    },
  },
  saving: {
    label: "Saving",
    more: { sent: { decision: "request_changes" }, saving: true, draft: NOTE },
  },
  refused: {
    label: "Refused",
    more: {
      sent: { decision: "approve" },
      error: "Your role cannot decide this review. Asha Rao or Meera Iyer can.",
    },
  },
  unknown: {
    label: "Not known",
    more: {
      sent: { decision: "reject" },
      error: "Could not reach the server, so it is not known whether your decision was saved.",
      onCheckAgain: nothing,
    },
  },
  limit: {
    label: "No send-backs left",
    more: { allowed: ["approve", "reject"], sendBacks: { used: 3, most: 3 } },
  },
  many: { label: "Many people can decide", more: { deciders: [...MANY, person(ME, "Nila Das")] } },
  reading: { label: "Only reading", more: { canDecide: false, allowed: [], deciders: THREE } },
  "reading-many": {
    label: "Only reading, and many can decide",
    more: { canDecide: false, allowed: [], deciders: MANY },
  },
} satisfies Record<string, { label: string; more: Partial<BarProps> }>;

// Its buttons work: it saves for a moment, then the server refuses.
function LiveBar(props: Omit<BarProps, "onDecide">) {
  const [sent, setSent] = useState<BarProps["sent"]>(props.sent);
  const [saving, setSaving] = useState(props.saving ?? false);
  const [error, setError] = useState(props.error ?? null);
  return (
    <ReviewBar
      {...props}
      sent={sent}
      saving={saving}
      error={error}
      onDecide={(body) => {
        setSent(body);
        setSaving(true);
        setTimeout(() => {
          setSaving(false);
          setError("Your decision has not been saved. Try again.");
        }, SOON_MS);
      }}
    />
  );
}

// One bar, because a page has one. The choice above it is what the bar shows.
export function FinishPage() {
  const [shown, setShown] = useState<keyof typeof BARS>("deciding");
  return (
    <>
      <div className="kit__above-bar">
        <SelectField
          label="The bar for"
          value={shown}
          onChange={(event) => setShown(event.target.value as keyof typeof BARS)}
        >
          {Object.entries(BARS).map(([value, { label }]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </SelectField>
      </div>
      <LiveBar key={shown} {...DECIDING} {...BARS[shown].more} />
    </>
  );
}
