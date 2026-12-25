import { useEffect, useState } from "react";
import type { GateResponse, SignOffStep } from "../api/client";
import { getGate } from "../api/client";
import { formatDate } from "../format/date";
import { formatUsd } from "../format/usd";
import { closedWhileWriting, endWords } from "../gates/decisionWords";
import { privateNote } from "../gates/privateNote";
import type { Decision } from "../gates/settleDecision";
import { SIGN_OFF_STEP_LABELS, signOffStepLabel } from "../gates/signOffSteps";
import { useGateDecision } from "../gates/useGateDecision";
import { describeReadiness, describeStatus } from "../status/statusMap";
import type { StatusDescriptor } from "../status/statusMap";
import { BlockerText } from "./BlockerText";
import { Button } from "./ui/Button";
import type { ButtonVariant } from "./ui/buttonClassName";
import { Field } from "./ui/Field";
import { Notice } from "./ui/Notice";
import { StatusBadge } from "./ui/StatusBadge";
import { StatusIcon } from "./ui/icons";
import "./GateDecisionPanel.css";

interface GateDecisionPanelProps {
  gate: GateResponse;
  onDecided: (updated: GateResponse) => void;
  // Plan item 73: one sentence on why the run paused here and what deciding
  // does, shown while the gate is pending (the finding-resolution and
  // cost-budget gates, whose screens have no table explaining them).
  description?: string;
  // PR 63: the bid's claims are being grounded again after a compliance
  // answer changed (a claim_regrounding operation is queued or running, as
  // the Readiness page follows it). The sign-off's Approve waits: the server
  // refuses it meanwhile (409 CLAIMS_REGROUNDING).
  claimsRegrounding?: boolean;
}

// Plan item 72: a cancel closes the run's pending gate as "rejected" with
// decision_payload {"decision": null, "closed_by": "run_cancelled"}
// (db/repositories/gates.py, CLOSED_BY_CANCEL_PAYLOAD). Nobody rejected
// it, so it reads "Closed by cancel", Neutral like a cancelled run.
function isClosedByCancel(gate: GateResponse): boolean {
  return gate.decision_payload?.closed_by === "run_cancelled";
}

function describeGate(gate: GateResponse): StatusDescriptor {
  return isClosedByCancel(gate)
    ? { tone: "neutral", label: "Closed by cancel" }
    : describeStatus("gate", gate.status);
}

// Plan item 71: a decided gate shows what the reviewer wrote, and whether
// an approval waived outstanding readiness blockers (routes/gates.py
// records both in decision_payload). Before, a decided panel showed only
// its badge and date, so a Request changes' reason and a waiver were
// invisible after the fact.
function decisionNotes(gate: GateResponse): string | null {
  const notes = gate.decision_payload?.notes;
  return typeof notes === "string" && notes.trim() !== "" ? notes : null;
}

// PR 55 (decision 0151): the final gate's approval refuses a waiver with no
// reason (422 WAIVER_REASON_REQUIRED, routes/gates.py). The panel does not
// send one: it says this, the server's own sentence, and waits for the
// reason. If a waiver is refused anyway, the server's message is shown.
const WAIVER_NEEDS_A_REASON =
  "A waiver needs a reason. Say in the notes why this bid goes ahead with open blockers.";

// PR 59 (B10): the reviews whose Request changes sends the run back to
// their step with the note (orchestration/gates.py SEND_BACK_GATE_TYPES).
// PR 60: the sign-off's too, to the step picked below. The cost budget gate
// offers no Request changes (its allowed_decisions omits it).
const SEND_BACK_GATE_TYPES: ReadonlySet<string> = new Set([
  "commercial_approval",
  "compliance_review",
  "final_readiness",
  "finding_resolution",
  "requirement_review",
  "resource_selection",
]);
// The same sentence the server answers SEND_BACK_STEP_REQUIRED with; the
// panel does not send the sign-off back without a step.
const SEND_BACK_NEEDS_A_STEP = "Sending the sign-off back needs a step. Pick the step to do again.";
// The server's own limit on a note (NOTE_TOO_LONG, routes/gates.py).
const NOTE_MAX_LENGTH = 2000;
// The same sentence the server answers SEND_BACK_NOTE_REQUIRED with. The
// panel does not send a send-back with no note, as for a waiver above.
const SEND_BACK_NEEDS_A_NOTE = "Sending a review back needs a note. Say what to look at again.";

// Restyle batch 3 (DESIGN.md Components, "Gate panel"): one action
// vocabulary for every gate. Approve is the region's primary action,
// Request changes secondary, Reject danger (a rejected gate fails the run).
const DECISIONS: readonly (readonly [Decision, string, ButtonVariant])[] = [
  ["approve", "Approve", "primary"],
  ["request_changes", "Request changes", "secondary"],
  ["reject", "Reject", "danger"],
];

// The panel decides the gate as a whole: approve, reject or request changes,
// the notes, and the final gate's waive box. Per-item decisions are made on
// each screen's rows, through each item's own route (verify a requirement,
// approve a compliance entry, select a candidate, resolve a finding). A gate
// decision carries no per-item changes: the API refuses target_updates on
// every gate (PR 16), and this panel never sent any.
//
// Keyed by the gate's id (plan item 102): the notes, the waive box and an
// error belong to the gate they were typed for. A screen can replace the gate
// it shows with a newer one while this panel stays mounted (useLatestRunGate
// expects it), and a waive ticked for one gate's blockers must never carry
// over to another gate's. A fresher read of the same gate keeps them. The key
// adds no element, so the panel's <section> stays the h2's next sibling.
//
// A decision's answer can arrive after the screen has moved on to a newer
// gate. It describes the gate that was decided, so onDecided is called only by
// that gate's own panel; otherwise it would put the old, decided gate back on
// screen over the newer one. The shell's line tells the person instead.
export function GateDecisionPanel(props: GateDecisionPanelProps) {
  return <GateDecisionPanelForGate key={props.gate.gate_id} {...props} />;
}

function GateDecisionPanelForGate({
  gate,
  onDecided,
  description,
  claimsRegrounding = false,
}: GateDecisionPanelProps) {
  // Sending it, and what came of it, outlive this panel (gates/
  // useGateDecision.ts): the note, the waive box and the step start as the
  // last panel for this gate left them.
  const { held, myId, decide, checkAgain, draft, keepDraft } = useGateDecision(
    gate,
    onDecided,
    () => setNotes(""),
  );
  const [notes, setNotes] = useState(draft);
  const [waive, setWaive] = useState(held?.body.waive ?? false);
  // The decision in flight, or null. All three buttons are disabled while
  // one is submitting (as before); only the clicked one is aria-busy. No
  // "Approving..." participle: none existed before, and a restyle does not
  // invent copy (DESIGN.md Buttons, busy state).
  const pendingDecision: Decision | null =
    held !== null && held.end === null ? held.body.decision : null;
  const submitting = pendingDecision !== null;
  // What is missing before a decision is sent, else how the last one ended.
  const [missing, setMissing] = useState<string | null>(null);
  const error = missing ?? (held?.end ? endWords(held.end) : null);

  // The waive box only shows on a final gate that is not ready, and only an
  // approval waives; the server ignores it on anything else.
  const waiving = gate.gate_type === "final_readiness" && waive;
  const sendsBack = SEND_BACK_GATE_TYPES.has(gate.gate_type);
  // PR 60: the sign-off's Request changes picks a step, from the steps the
  // server offers (only while Request changes is offered).
  const isSignOff = gate.gate_type === "final_readiness";
  const steps: SignOffStep[] = isSignOff ? (gate.send_back_steps ?? []) : [];
  const [step, setStep] = useState<SignOffStep | null>(held?.body.send_back_to ?? null);

  // What is missing before this can be sent, or null. The server would refuse
  // each of these, and the sentences are its own.
  function whatIsMissing(decision: Decision): string | null {
    const noNote = notes.trim() === "";
    if (decision === "approve" && waiving && noNote) return WAIVER_NEEDS_A_REASON;
    // PR 60: the step before the note, in the server's own order.
    if (decision === "request_changes" && isSignOff && step === null) return SEND_BACK_NEEDS_A_STEP;
    if (decision === "request_changes" && sendsBack && noNote) return SEND_BACK_NEEDS_A_NOTE;
    return null;
  }

  function handleDecide(decision: Decision) {
    const problem = whatIsMissing(decision);
    setMissing(problem);
    if (problem !== null) return;
    decide({
      decision,
      notes: notes.trim() === "" ? null : notes,
      waive: waiving,
      // PR 60: only the sign-off's Request changes names a step; the server
      // refuses one anywhere else (SEND_BACK_STEP_NOT_OFFERED).
      ...(decision === "request_changes" && isSignOff ? { send_back_to: step } : {}),
    });
  }

  // The panel's root stays a <section>: every gate screen renders its <h2>
  // and then this <section> as siblings, and full-flow.spec.ts (gatePanel()) finds the
  // panel that way (following-sibling::section[1]). Nothing may wrap it.
  //
  // Header: the gate's own status as a badge, decided or not, then its
  // counts. Plan item 73, decision 3 (user, 2026-11-13): a pending gate
  // shows its counts as they are now first (live_summary, which the screen
  // re-reads after each row change, gates/refreshGate.ts), then the
  // snapshot taken when the gate opened, labelled so. When the two agree,
  // one line says so instead of a second identical grid. A decided gate
  // shows only its snapshot: the record of what was decided on. Before,
  // the snapshot alone sat beside live tables ("Pending approval 2" next to
  // two approved rows; DESIGN.md "Summary honesty").
  const openedAt = formatDate(gate.requested_at);
  const live = liveItems(gate);
  const snapshot = summaryItems(gate, "snapshot");
  const header = (
    <>
      <div className="gate-panel__header">
        <StatusBadge {...describeGate(gate)} />
      </div>
      {/* PR 59: a review a send-back reopened says so, and who sent it back
          with what note (SentBackNote, read from the sent-back gate). A
          screen shows one gate, the newest, so the sent-back one is not on
          screen beside it. */}
      {typeof gate.send_back_number === "number" && (
        <p className="gate-panel__reopened">
          Sent back for changes and opened again (send-back {gate.send_back_number}).
        </p>
      )}
      {gate.reopened_from_gate_id && <SentBackNote sentBackGateId={gate.reopened_from_gate_id} />}
      {live !== null ? (
        <>
          <p className="gate-panel__asof">Now</p>
          <SummaryGrid items={live} />
          {snapshot !== null && sameItems(live, snapshot) ? (
            <p className="gate-panel__asof gate-panel__asof--unchanged">
              Unchanged since this gate opened, {openedAt}
            </p>
          ) : (
            <>
              <p className="gate-panel__asof">When this gate opened, {openedAt}</p>
              <GateSummary gate={gate} />
            </>
          )}
        </>
      ) : (
        <>
          <p className="gate-panel__asof">When this gate opened, {openedAt}</p>
          <GateSummary gate={gate} />
        </>
      )}
    </>
  );

  if (gate.status !== "pending") {
    // Decided: the badge above plus when, in the shared date format. No
    // <strong> (full-flow.spec.ts (step 13, readiness) is a strict-mode check on the
    // readiness page's only <strong>, and this panel renders there too),
    // no raw ISO string, and no "who": decided_by is a user id, and a name
    // would need a fetch a restyle does not add. The one place a name shows
    // is the message to a person whose own decision, or the note they were
    // still writing, came too late.
    const recorded = decisionNotes(gate);
    const withheld = privateNote(gate);
    const unsent = !submitting && notes.trim() !== "" ? notes : null;
    const late = error ?? (unsent !== null ? closedWhileWriting(gate, myId) : null);
    // PR 60: a sign-off sent back names the step it was sent back to.
    const sentBackTo =
      gate.gate_type === "final_readiness" && gate.status === "changes_requested"
        ? signOffStepLabel(gate.decision_payload?.send_back_to)
        : null;
    return (
      <section className="gate-panel">
        {header}
        {late !== null && (
          <Notice variant="warning" alert>
            {late}
          </Notice>
        )}
        {unsent !== null && (
          <p className="gate-panel__notes">
            <span className="gate-panel__notes-label">Your note was not sent:</span> {unsent}
          </p>
        )}
        {gate.decided_at && (
          <p className="gate-panel__decided">
            {isClosedByCancel(gate) ? "Closed" : "Decided"} {formatDate(gate.decided_at)}
          </p>
        )}
        {sentBackTo !== null && <p className="gate-panel__decided">Sent back to {sentBackTo}</p>}
        {gate.decision_payload?.waived === true && (
          <p className="gate-panel__waived">Approved with outstanding blockers waived.</p>
        )}
        {recorded !== null && (
          <p className="gate-panel__notes">
            <span className="gate-panel__notes-label">Reviewer&apos;s notes:</span> {recorded}
          </p>
        )}
        {withheld !== null && <p className="gate-panel__notes">{withheld}</p>}
      </section>
    );
  }

  const needsWaiver = gate.gate_type === "final_readiness" && !gate.summary.ready;
  // PR 63: a blocker the waiver cannot pass, as the gate's snapshot holds
  // it (the server checks the report it computes at the approval).
  const hasUnwaivable =
    gate.gate_type === "final_readiness" && gate.summary.blockers.some((b) => b.waivable === false);
  const approveWaits = isSignOff && claimsRegrounding;

  return (
    <section className="gate-panel">
      {header}
      {description && <p className="gate-panel__description">{description}</p>}
      {error && (
        <Notice variant="failed" alert>
          {error}
        </Notice>
      )}
      {missing === null && held?.end?.kind === "unknown" && (
        <div className="action-row">
          <Button variant="quiet" onClick={checkAgain} busy={held.checking} busyLabel="Checking...">
            Check again
          </Button>
        </div>
      )}
      {approveWaits && (
        <p className="gate-panel__hint">
          Claims are being checked again after a compliance change. Approve when the check has
          finished.
        </p>
      )}
      {hasUnwaivable && (
        <p className="gate-panel__hint">
          Some blockers cannot be waived. Resolve them first; each says how.
        </p>
      )}
      {needsWaiver && (
        <label className="gate-panel__waive">
          <input type="checkbox" checked={waive} onChange={(e) => setWaive(e.target.checked)} />
          Waive outstanding blockers
        </label>
      )}
      {/* PR 55: with the waive box ticked the notes are the waiver's reason,
          and an approval is not sent without one. */}
      <Field label={waiving ? "Reason for the waiver (required to approve)" : "Notes (optional)"}>
        <textarea
          value={notes}
          onChange={(e) => {
            setNotes(e.target.value);
            keepDraft(e.target.value);
          }}
          rows={3}
          maxLength={NOTE_MAX_LENGTH}
        />
      </Field>
      {steps.length > 0 && (
        // PR 60: the sign-off's Request changes picks the step to do again.
        <fieldset className="gate-panel__steps">
          <legend>Send the bid back to</legend>
          {steps.map((s) => (
            <label key={s} className="gate-panel__step">
              <input
                type="radio"
                name={`send-back-step-${gate.gate_id}`}
                value={s}
                checked={step === s}
                onChange={() => setStep(s)}
              />
              {SIGN_OFF_STEP_LABELS[s]}
            </label>
          ))}
        </fieldset>
      )}
      {steps.length > 0 && (
        <p className="gate-panel__hint">
          Request changes needs a step and a note. The step you pick runs again with your note, and
          the steps that use its results run again after it. Their reviews open again, then the
          sign-off.
          {step === "proposal" &&
            " Sections a person edited or approved are kept; edit them directly."}
        </p>
      )}
      {!isSignOff && sendsBack && gate.allowed_decisions.includes("request_changes") && (
        <p className="gate-panel__hint">
          Request changes sends this review back to be done again with your note, so it needs one.
        </p>
      )}
      <div className="action-row">
        {DECISIONS
          // PR 59: gate.allowed_decisions now varies. The cost budget gate
          // offers Approve and Reject only, and a review whose run is at
          // its send-back limit drops Request changes (the server computes
          // it on every read, orchestration/gates.py allowed_decisions_for).
          // Rendering a decision the backend would refuse is a dead end for
          // whoever clicks it.
          .filter(([decision]) => gate.allowed_decisions.includes(decision))
          .map(([decision, label, variant]) => (
            <Button
              key={decision}
              variant={variant}
              onClick={() => handleDecide(decision)}
              disabled={submitting || (decision === "approve" && approveWaits)}
              busy={pendingDecision === decision}
            >
              {label}
            </Button>
          ))}
      </div>
    </section>
  );
}

// PR 59: a reopened review says who sent it back and with what note. Both
// are on the gate that was sent back (its decider's name and its
// decision_payload.notes, as every gate response carries them), so the
// panel reads that gate once. While the read is out, or if it fails, the
// line above still says the review was sent back; nothing more is guessed.
// A note the api left out for this role is said to be private in its place.
function SentBackNote({ sentBackGateId }: { sentBackGateId: string }) {
  const [sentBack, setSentBack] = useState<GateResponse | null>(null);
  useEffect(() => {
    let current = true;
    getGate(sentBackGateId).then(
      (gate) => {
        if (current && gate) setSentBack(gate);
      },
      () => {
        // The line above already says it was sent back.
      },
    );
    return () => {
      current = false;
    };
  }, [sentBackGateId]);
  if (sentBack === null) return null;
  const notes = decisionNotes(sentBack);
  const withheld = privateNote(sentBack);
  if (notes === null && withheld === null) return null;
  const by = sentBack.decided_by_name ? ` by ${sentBack.decided_by_name}` : "";
  // PR 60: a review a sign-off redo reopened reads the sign-off, which
  // names the step it was sent back to; the review itself may be one that
  // only uses that step's results.
  const step =
    sentBack.gate_type === "final_readiness"
      ? signOffStepLabel(sentBack.decision_payload?.send_back_to)
      : null;
  const what = step !== null ? `The sign-off was sent back to ${step}${by}` : `Sent back${by}`;
  return (
    <p className="gate-panel__notes">
      <span className="gate-panel__notes-label">
        {withheld !== null ? `${what}.` : `${what} with this note:`}
      </span>{" "}
      {withheld ?? notes}
    </p>
  );
}

type SummaryItem = [term: string, value: string];

// The count gates' terms and values, from the snapshot or the live counts.
// Switches on gate_type - the same discriminant Pydantic uses on the
// backend - so TypeScript narrows `summary` to the matching interface in
// each branch. Each branch names its own real fields (from schemas/gates.py)
// rather than iterating Object.entries generically, since a reader benefits
// from seeing "unverified_mandatory_count" as a real label, not a
// formatted-from-a-key guess. null for final_readiness, which is not a list
// of counts, and for live counts the response does not carry.
function summaryItems(gate: GateResponse, which: "snapshot" | "live"): SummaryItem[] | null {
  const pick = <T,>(snapshot: T, live: T | null | undefined): T | null =>
    which === "snapshot" ? snapshot : (live ?? null);
  switch (gate.gate_type) {
    case "requirement_review": {
      const c = pick(gate.summary, gate.live_summary);
      if (c === null) return null;
      const items: SummaryItem[] = [
        ["Requirements", String(c.requirement_count)],
        ["Mandatory", String(c.mandatory_count)],
        ["Unverified mandatory", String(c.unverified_mandatory_count)],
      ];
      // Plan item 59, Q5: the total's two parts. A snapshot taken before
      // they existed has neither, and then no line, as for item 86's count.
      if (typeof c.mandatory_not_verified_yet_count === "number") {
        items.push(["Not verified yet", String(c.mandatory_not_verified_yet_count)]);
      }
      if (typeof c.mandatory_verification_failed_count === "number") {
        items.push(["Verification failed", String(c.mandatory_verification_failed_count)]);
      }
      items.push(
        ["Submission items", String(c.submission_item_count)],
        ["Clarifications", String(c.clarification_count)],
      );
      return items;
    }
    case "compliance_review": {
      const c = pick(gate.summary, gate.live_summary);
      return (
        c && [
          ["Compliance entries", String(c.compliance_entry_count)],
          ["Pending approval", String(c.pending_count)],
          ["High risk", String(c.high_risk_count)],
        ]
      );
    }
    case "resource_selection": {
      // Plan item 73 (item 79's C3): candidate_count counts (role,
      // candidate) matches, so it is "Candidate matches", and the
      // unselected figure is roles with no pick. The old unselected_count
      // (matches) is no longer shown; a snapshot from before
      // unselected_role_count existed shows no such line.
      const c = pick(gate.summary, gate.live_summary);
      if (c === null) return null;
      const items: SummaryItem[] = [
        ["Roles", String(c.role_count)],
        ["Candidate matches", String(c.candidate_count)],
      ];
      if (typeof c.unselected_role_count === "number") {
        items.push(["Roles without a pick", String(c.unselected_role_count)]);
      }
      // Plan item 86: selections whose employee was removed from the roster
      // after being picked. Absent from a snapshot taken before the count
      // existed, and then no line, as for unselected_role_count above.
      if (typeof c.archived_selected_count === "number") {
        items.push(["Selected but removed from roster", String(c.archived_selected_count)]);
      }
      return items;
    }
    case "commercial_approval": {
      const c = pick(gate.summary, gate.live_summary);
      return (
        c && [
          ["Findings", String(c.finding_count)],
          ["Pending", String(c.pending_count)],
          ["Critical", String(c.critical_count)],
        ]
      );
    }
    case "finding_resolution": {
      const c = pick(gate.summary, gate.live_summary);
      return (
        c && [
          ["Open findings", String(c.open_finding_count)],
          ["Critical", String(c.critical_count)],
        ]
      );
    }
    case "cost_budget": {
      // Plan item 73: this run's LLM spend against its budget, in USD
      // (format/usd.ts); not a count of objects like the gates above.
      const c = pick(gate.summary, gate.live_summary);
      return (
        c && [
          ["Spent", formatUsd(c.accumulated_cost_usd)],
          ["Budget", formatUsd(c.budget_usd)],
          ["Over budget by", formatUsd(c.overage_usd)],
        ]
      );
    }
    case "final_readiness":
      return null;
  }
}

// A pending gate's live counts, or null to show the snapshot alone.
function liveItems(gate: GateResponse): SummaryItem[] | null {
  return gate.status === "pending" ? summaryItems(gate, "live") : null;
}

function sameItems(a: SummaryItem[], b: SummaryItem[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

// The snapshot taken when the gate opened. A definition grid (DESIGN.md
// Gate panel), not a <ul>: each count is a term and a value, and the
// values are tabular. No E2E locator reads these counts, and the pages
// whose spec lines count <li> page-wide (proposal :971/:974, knowledge
// selections :1253/:1258) render no gate panel.
function GateSummary({ gate }: { gate: GateResponse }) {
  if (gate.gate_type === "final_readiness") {
    // The readiness verdict - the one place "Ready" may appear
    // (describeReadiness). Blockers stay a list, each with the blocked
    // icon. This <ul> sits inside the panel's <section>, so it is never
    // the "Blockers" <h2>'s following sibling that full-flow.spec.ts (step 13, readiness)
    // reads on the readiness page (that <ul> is Readiness.tsx's own).
    //
    // PR 55: each blocker in the server's words (title, sentence, who and
    // when), as the Readiness page shows it (BlockerText).
    return (
      <div className="gate-summary__readiness">
        <StatusBadge {...describeReadiness(gate.summary.ready)} />
        {gate.summary.blockers.length > 0 && (
          <ul className="gate-blockers">
            {gate.summary.blockers.map((blocker, i) => (
              <li key={i}>
                <StatusIcon tone="blocked" className="gate-blockers__icon" />
                <BlockerText blocker={blocker} />
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return <SummaryGrid items={summaryItems(gate, "snapshot") ?? []} />;
}

function SummaryGrid({ items }: { items: SummaryItem[] }) {
  return (
    <dl className="gate-summary">
      {items.map(([term, value]) => (
        <div key={term} className="gate-summary__item">
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
