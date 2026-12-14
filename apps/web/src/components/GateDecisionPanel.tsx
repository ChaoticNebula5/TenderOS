import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { GateResponse, SignOffStep } from "../api/client";
import { ApiError, decideGate, getGate } from "../api/client";
import { formatErrorDetail, readEnvelopeDetail } from "../api/formatErrorDetail";
import { retryTransient } from "../api/retryTransient";
import { formatDate } from "../format/date";
import { formatUsd } from "../format/usd";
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

type Decision = "approve" | "reject" | "request_changes";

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

// The `code` from the API's {"error": {"code", "message"}} envelope, or null
// for any other body shape.
function errorCode(err: ApiError): string | null {
  const body = err.body;
  if (typeof body !== "object" || body === null || !("error" in body)) return null;
  const error = (body as { error: unknown }).error;
  if (typeof error !== "object" || error === null || !("code" in error)) return null;
  const code = (error as { code: unknown }).code;
  return typeof code === "string" ? code : null;
}

// Q7 (PR 20): GATE_ALREADY_DECIDED says who decided first and when
// (routes/gates.py), so the panel can say it instead of the envelope's
// generic message. A gate a cancel closed has no decider.
function alreadyDecidedMessage(err: ApiError): string {
  const name = readEnvelopeDetail(err.body, "decided_by_name");
  const decidedAt = readEnvelopeDetail(err.body, "decided_at");
  const when = decidedAt !== null ? ` on ${formatDate(decidedAt)}` : "";
  return name !== null
    ? `This gate was already decided by ${name}${when}.`
    : `This gate was already closed${when}.`;
}

// PR 55 (decision 0151): the final gate's approval refuses a waiver with no
// reason (422 WAIVER_REASON_REQUIRED, routes/gates.py). The panel does not
// send one: it says this, the server's own sentence, and waits for the
// reason. If a waiver is refused anyway, the server's message is shown.
const WAIVER_REASON_REQUIRED = "WAIVER_REASON_REQUIRED";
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
// PR 60: the steps the sign-off can send the bid back to, as the picker
// names them (the server sends them in run order, send_back_steps).
const SIGN_OFF_STEP_LABELS: Record<SignOffStep, string> = {
  requirements: "Requirements",
  compliance: "Compliance",
  team: "Team",
  pricing: "Pricing",
  proposal: "Proposal",
};
function signOffStepLabel(step: unknown): string | null {
  return typeof step === "string" && step in SIGN_OFF_STEP_LABELS
    ? SIGN_OFF_STEP_LABELS[step as SignOffStep]
    : null;
}
// The same sentence the server answers SEND_BACK_STEP_REQUIRED with; the
// panel does not send the sign-off back without a step.
const SEND_BACK_NEEDS_A_STEP = "Sending the sign-off back needs a step. Pick the step to do again.";
// The server's own limit on a note (NOTE_TOO_LONG, routes/gates.py).
const NOTE_MAX_LENGTH = 2000;
// The same sentence the server answers SEND_BACK_NOTE_REQUIRED with. The
// panel does not send a send-back with no note, as for a waiver above.
const SEND_BACK_NEEDS_A_NOTE = "Sending a review back needs a note. Say what to look at again.";
// PR 59: refusals whose server message says what to do; shown as is.
const SEND_BACK_CODES: ReadonlySet<string> = new Set([
  "SEND_BACK_NOTE_REQUIRED",
  "NOTE_TOO_LONG",
  "SEND_BACK_NOT_OFFERED",
  "SEND_BACK_LIMIT_REACHED",
  // PR 60: the sign-off's step missing, or named where none is offered.
  "SEND_BACK_STEP_REQUIRED",
  "SEND_BACK_STEP_NOT_OFFERED",
]);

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
// gate. It describes the gate that was decided, so it is dropped unless that
// gate is still the one shown; otherwise onDecided would put the old, decided
// gate back on screen over the newer one. This wrapper outlives the keyed
// panel, so it holds the id of the gate shown now.
export function GateDecisionPanel(props: GateDecisionPanelProps) {
  const shownGateId = useRef(props.gate.gate_id);
  shownGateId.current = props.gate.gate_id;
  return <GateDecisionPanelForGate key={props.gate.gate_id} {...props} shownGateId={shownGateId} />;
}

function GateDecisionPanelForGate({
  gate,
  onDecided,
  description,
  claimsRegrounding = false,
  shownGateId,
}: GateDecisionPanelProps & { shownGateId: RefObject<string> }) {
  const [notes, setNotes] = useState("");
  const [waive, setWaive] = useState(false);
  // The decision in flight, or null. All three buttons are disabled while
  // one is submitting (as before); only the clicked one is aria-busy. No
  // "Approving..." participle: none existed before, and a restyle does not
  // invent copy (DESIGN.md Buttons, busy state).
  const [pendingDecision, setPendingDecision] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const submitting = pendingDecision !== null;

  // The waive box only shows on a final gate that is not ready, and only an
  // approval waives; the server ignores it on anything else.
  const waiving = gate.gate_type === "final_readiness" && waive;
  const sendsBack = SEND_BACK_GATE_TYPES.has(gate.gate_type);
  // PR 60: the sign-off's Request changes picks a step, from the steps the
  // server offers (only while Request changes is offered).
  const isSignOff = gate.gate_type === "final_readiness";
  const steps: SignOffStep[] = isSignOff ? (gate.send_back_steps ?? []) : [];
  const [step, setStep] = useState<SignOffStep | null>(null);

  async function handleDecide(decision: Decision) {
    setError(null);
    if (decision === "approve" && waiving && notes.trim() === "") {
      // Not sent: the server would refuse it (WAIVER_REASON_REQUIRED).
      setError(WAIVER_NEEDS_A_REASON);
      return;
    }
    // PR 60: the step before the note, in the server's own order (the
    // route checks the step first), so the panel names the same refusal.
    if (decision === "request_changes" && isSignOff && step === null) {
      // Not sent: the server would refuse it (SEND_BACK_STEP_REQUIRED).
      setError(SEND_BACK_NEEDS_A_STEP);
      return;
    }
    if (decision === "request_changes" && sendsBack && notes.trim() === "") {
      // Not sent: the server would refuse it (SEND_BACK_NOTE_REQUIRED).
      setError(SEND_BACK_NEEDS_A_NOTE);
      return;
    }
    setPendingDecision(decision);
    // Generated once, outside retryTransient's own loop, and reused across
    // every retry of THIS decision - the backend's idempotency middleware
    // (apps/api/src/tenderos_api/idempotency.py) keys a stored response on
    // (organization_id, operation, idempotency_key) and replays it on a
    // repeat rather than re-running the decision. A fresh key per attempt
    // would defeat that: a first attempt that actually succeeded server-
    // side but timed out on the response would let a retry re-decide the
    // gate under a new key instead of safely replaying the first outcome.
    const idempotencyKey = crypto.randomUUID();
    try {
      const updated = await retryTransient(() =>
        decideGate(
          gate.gate_id,
          {
            decision,
            notes: notes.trim() === "" ? null : notes,
            waive: waiving,
            // PR 60: only the sign-off's Request changes names a step; the
            // server refuses one anywhere else (SEND_BACK_STEP_NOT_OFFERED).
            ...(decision === "request_changes" && isSignOff ? { send_back_to: step } : {}),
          },
          idempotencyKey,
        ),
      );
      if (updated.gate_id !== shownGateId.current) return;
      onDecided(updated);
    } catch (err) {
      if (err instanceof ApiError && errorCode(err) === "GATE_ALREADY_DECIDED") {
        // Q7: someone else decided (or a cancel closed) this gate first.
        // Say who and when, then reload it so the panel shows the decision
        // that stands, with this message kept above it. A reload that fails
        // leaves the message on the pending panel.
        setError(alreadyDecidedMessage(err));
        try {
          const fresh = await getGate(gate.gate_id);
          if (fresh.gate_id === shownGateId.current) onDecided(fresh);
        } catch {
          // The message already says what happened.
        }
      } else if (err instanceof ApiError && SEND_BACK_CODES.has(errorCode(err) ?? "")) {
        // PR 59: a send-back refused (no note, a note over the limit, a
        // review that cannot be sent back, or the run at its limit). The
        // server's sentence says which and what to do instead.
        setError(formatErrorDetail(err));
      } else if (err instanceof ApiError && err.status === 409) {
        // Phase 4 blocker 2: a 409 from this route is not always about
        // readiness. Only READINESS_NOT_WAIVED is (errors.py's
        // ReadinessNotWaivedError, raised by routes/gates.py's decide_gate
        // for a final_readiness approval with unresolved or stale blockers
        // and no waiver). The others - IDEMPOTENCY_IN_PROGRESS,
        // IDEMPOTENCY_CONFLICT - carry their own message in the API's error
        // envelope, shown as is (GATE_ALREADY_DECIDED has its own branch
        // above since Q7). So do PR 63's CLAIMS_REGROUNDING (wait, then
        // approve) and READINESS_NOT_WAIVABLE (resolve the blocker first).
        setError(
          errorCode(err) === "READINESS_NOT_WAIVED"
            ? "This gate's readiness is stale or unresolved blockers block approval."
            : formatErrorDetail(err),
        );
      } else if (err instanceof ApiError && errorCode(err) === WAIVER_REASON_REQUIRED) {
        // PR 55: refused although the check above passed (the server's rule
        // is the one that counts). Its message says what is missing.
        setError(formatErrorDetail(err));
      } else {
        setError("Failed to record the decision.");
      }
    } finally {
      setPendingDecision(null);
    }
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
              Unchanged since this gate opened · {openedAt}
            </p>
          ) : (
            <>
              <p className="gate-panel__asof">When this gate opened · {openedAt}</p>
              <GateSummary gate={gate} />
            </>
          )}
        </>
      ) : (
        <>
          <p className="gate-panel__asof">When this gate opened · {openedAt}</p>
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
    // is the GATE_ALREADY_DECIDED message (Q7), whose answer carries it;
    // it stays above the reloaded, decided panel.
    const notes = decisionNotes(gate);
    // PR 60: a sign-off sent back names the step it was sent back to.
    const sentBackTo =
      gate.gate_type === "final_readiness" && gate.status === "changes_requested"
        ? signOffStepLabel(gate.decision_payload?.send_back_to)
        : null;
    return (
      <section className="gate-panel">
        {header}
        {error && (
          <Notice variant="warning" alert>
            {error}
          </Notice>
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
        {notes !== null && (
          <p className="gate-panel__notes">
            <span className="gate-panel__notes-label">Reviewer&apos;s notes:</span> {notes}
          </p>
        )}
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
          onChange={(e) => setNotes(e.target.value)}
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
  if (notes === null) return null;
  const by = sentBack.decided_by_name ? ` by ${sentBack.decided_by_name}` : "";
  // PR 60: a review a sign-off redo reopened reads the sign-off, which
  // names the step it was sent back to; the review itself may be one that
  // only uses that step's results.
  const step =
    sentBack.gate_type === "final_readiness"
      ? signOffStepLabel(sentBack.decision_payload?.send_back_to)
      : null;
  const label =
    step !== null
      ? `The sign-off was sent back to ${step}${by} with this note:`
      : `Sent back${by} with this note:`;
  return (
    <p className="gate-panel__notes">
      <span className="gate-panel__notes-label">{label}</span> {notes}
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
