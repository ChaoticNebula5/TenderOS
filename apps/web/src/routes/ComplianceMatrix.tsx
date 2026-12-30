import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import {
  ApiError,
  approveCompliance,
  getCompliance,
  listCompliance,
  patchCompliance,
} from "../api/client";
import type { ComplianceResponse } from "../api/client";
import { readEnvelopeCode } from "../api/formatErrorDetail";
import { GateDecisionPanel } from "../components/GateDecisionPanel";
import { refreshPendingGate } from "../gates/refreshGate";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { Notice } from "../components/ui/Notice";
import { StatusBadge } from "../components/ui/StatusBadge";
import { TableScroll } from "../components/ui/TableScroll";
import { formatPercent } from "../format/percent";
import { useLatestRunGate } from "../hooks/useLatestRunGate";
import { useReportRunStatus } from "../shell/runStatus";
import {
  describeApproved,
  describeReopened,
  describeStatus,
  describeTextChanged,
} from "../status/statusMap";
import "./ComplianceMatrix.css";

// Plan item 121: a changed analysis answer reopened a reviewer's decision.
// The api says so, by the rule readiness blocks on.
function isReopened(entry: ComplianceResponse): boolean {
  return entry.needs_look === "opened_again";
}

// Plan item 127: the Approved column's badge. A decision made before the
// requirement's words changed reads Text changed, whoever made it, in
// place of Reopened (readiness gives it one blocker, this reason's).
function approvalBadge(entry: ComplianceResponse) {
  if (entry.requirement_changed_at !== null) return describeTextChanged();
  return isReopened(entry) ? describeReopened() : describeApproved(entry.human_approved);
}

// The override select's choices, in the order the screen has always listed
// them - db/models/compliance.py:53-56. Each <option>'s VALUE stays the
// backend word: full-flow.spec.ts (step 6, compliance) compares select.inputValue() against
// "fully_compliant" and step 6, compliance calls selectOption("fully_compliant"), which
// matches by value. Only the visible text goes through the label map
// (DESIGN.md "The No Raw Enum Rule"). "Not reviewed" is no answer a person can
// give, and the api refuses it.
const COMPLIANCE_STATUSES: readonly string[] = [
  "fully_compliant",
  "partially_compliant",
  "non_compliant",
  "clarification_required",
  "evidence_unavailable",
];

// The page showed an answer that has changed since, so the api refused the
// act (409 COMPLIANCE_ENTRY_CHANGED) and wrote nothing.
const entryChanged = (err: unknown): boolean =>
  err instanceof ApiError && readEnvelopeCode(err.body) === "COMPLIANCE_ENTRY_CHANGED";

// What to say of it, once the entry has been read again. The status is named
// only when it is another one: the words, the reason or the proof can change
// under the same status.
function changedWords(
  shown: ComplianceResponse,
  current: ComplianceResponse,
  act: "approve" | "change",
): string {
  const to =
    current.status === shown.status
      ? ""
      : ` to ${describeStatus("compliance", current.status).label}`;
  const changed = `This entry changed${to} after the page loaded`;
  if (act === "change") {
    return `${changed}, so your change was not saved. Review it before you change it.`;
  }
  // A colleague's approval, or this person's own second click.
  if (current.human_approved) return `${changed}, and it is approved now.`;
  return `${changed}, so it was not approved. Review it, then approve again.`;
}

// Screen 9 (Part J): most recent workflow run -> its compliance_review gate.
// Per-entry approve/override goes through this module's own dedicated
// routes; a gate decision carries no per-item changes (GateDecisionPanel's
// note).
export function ComplianceMatrix() {
  const { tenderId } = useParams<{ tenderId: string }>();
  const [entries, setEntries] = useState<ComplianceResponse[]>([]);
  // Set once listCompliance answers, so the empty state only claims "no
  // entries" after the response says so (DESIGN.md Copy rules).
  const [entriesLoaded, setEntriesLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Plan item 78: bumped when this screen's gate opens while it is shown,
  // so the rows that gate covers are read again (useLatestRunGate.ts).
  const [rowsVersion, setRowsVersion] = useState(0);
  // Plan item 78: the gate, kept current from the run's event stream
  // while the run is active (useLatestRunGate.ts).
  const {
    gate,
    setGate,
    runStatus,
    onDecided: handleGateDecided,
  } = useLatestRunGate(
    tenderId,
    "compliance_review",
    () => setError("Failed to load the compliance review gate"),
    () => setRowsVersion((n) => n + 1),
  );
  useReportRunStatus(runStatus);

  useEffect(() => {
    if (!tenderId) return;
    let cancelled = false;
    setEntriesLoaded(false);
    listCompliance(tenderId)
      .then((result) => {
        if (cancelled) return;
        setEntries(result);
        setEntriesLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load compliance entries");
      });
    return () => {
      cancelled = true;
    };
  }, [tenderId, rowsVersion]);

  function showRow(row: ComplianceResponse) {
    setEntries((prev) => prev.map((e) => (e.id === row.id ? row : e)));
  }

  // An approval and a change both name the answer this row shows. When it
  // changed since the page loaded, nothing was written: the entry is read
  // again, so the row shows what it is now before the person acts again.
  async function readChanged(shown: ComplianceResponse, act: "approve" | "change") {
    try {
      const current = await getCompliance(shown.id);
      showRow(current);
      setError(changedWords(shown, current, act));
    } catch {
      setError(
        `This entry changed after the page loaded, so ${
          act === "approve" ? "it was not approved" : "your change was not saved"
        }. Reload the page to see it.`,
      );
    }
  }

  async function handleApprove(entry: ComplianceResponse) {
    setError(null);
    try {
      showRow(await approveCompliance(entry.id, entry.updated_at));
      // Plan item 73: the gate's live counts follow this change.
      void refreshPendingGate(gate, setGate);
    } catch (err) {
      if (entryChanged(err)) return readChanged(entry, "approve");
      setError(err instanceof ApiError ? `Approve failed (${err.status})` : "Approve failed");
    }
  }

  async function handleOverride(entry: ComplianceResponse, status: string) {
    setError(null);
    try {
      const updated = await patchCompliance(entry.id, {
        updated_at: entry.updated_at,
        status,
        reasoning_summary: "Overridden by reviewer.",
      });
      showRow(updated);
      // Plan item 73: the gate's live counts follow this change.
      void refreshPendingGate(gate, setGate);
    } catch (err) {
      if (entryChanged(err)) return readChanged(entry, "change");
      setError(err instanceof ApiError ? `Override failed (${err.status})` : "Override failed");
    }
  }

  const approvedCount = entries.filter((e) => e.human_approved).length;

  // Heading and panel always render together, as siblings:
  // full-flow.spec.ts (gatePanel()) finds the panel as the heading's following
  // <section>. Above the table while pending (DESIGN.md Screen patterns,
  // "Gates"), below it once decided or not yet open. The panel holds no
  // <table>, so the matrix stays page.locator("table").first() (step 6, compliance).
  const gateBlock = (
    <>
      <h2>Compliance review gate</h2>
      {gate ? (
        <GateDecisionPanel gate={gate} onDecided={handleGateDecided} />
      ) : (
        <p>No open compliance review gate for this tender yet.</p>
      )}
    </>
  );
  const gateFirst = gate?.status === "pending";

  return (
    <main className="old-density">
      <h1>Compliance matrix</h1>

      {error && (
        <Notice variant="failed" alert>
          {error}
        </Notice>
      )}

      {gateFirst && gateBlock}

      {entries.length > 0 && (
        <p className="count-line">
          {entries.length} {entries.length === 1 ? "entry" : "entries"}, {approvedCount} approved
        </p>
      )}

      {/* E2E contract (full-flow.spec.ts (step 6, compliance)): this is the page's first
          table; tbody holds only data rows (no skeleton or empty-state row -
          step 6, compliance counts them as "loaded"); the first cell is the requirement id
          (step 6, compliance); each row has one <select> whose option values are backend
          words (step 6, compliance); the row's Approve button is REMOVED, not
          disabled, once approved (step 6, compliance wait for it to hide). */}
      {/* No stickyLastColumn (measured at 390px, batch 4): pinning the
          actions column left less room between the two sticky columns than
          the Status column (badge plus select) needs, so it could never be
          seen whole. The actions scroll instead. */}
      <TableScroll label="Compliance entries">
        <table className="compliance" aria-busy={!entriesLoaded || undefined}>
          <thead>
            <tr>
              <th>Requirement</th>
              <th>Status</th>
              <th className="cell-num">Confidence</th>
              <th>Approved</th>
              <th>
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                {/* The requirement's display code needs listRequirements, a
                    fetch this screen does not make (DESIGN.md Tables). */}
                <td className="cell-id">{entry.requirement_id}</td>
                <td>
                  <div className="compliance__status">
                    <StatusBadge {...describeStatus("compliance", entry.status)} />
                    <select
                      aria-label="Change status"
                      value={entry.status}
                      onChange={(e) => handleOverride(entry, e.target.value)}
                    >
                      {/* A status that cannot be chosen is still what the row
                          is: without it the select would show the first. */}
                      {!COMPLIANCE_STATUSES.includes(entry.status) && (
                        <option value={entry.status} disabled>
                          {describeStatus("compliance", entry.status).label}
                        </option>
                      )}
                      {COMPLIANCE_STATUSES.map((value) => (
                        <option key={value} value={value}>
                          {describeStatus("compliance", value).label}
                        </option>
                      ))}
                    </select>
                  </div>
                  {/* Plan item 121: whose decision this is, and the analysis's
                      own answer where it differs. Text only: the E2E spec
                      finds this row's one select and its Approve button. */}
                  {entry.decided_by === "reviewer" && (
                    <p className="compliance__note">
                      Reviewer&apos;s decision
                      {entry.automated_status !== entry.status &&
                        `. The analysis says: ${describeStatus("compliance", entry.automated_status).label}`}
                    </p>
                  )}
                  {entry.requirement_changed_at !== null && (
                    <p className="compliance__note">
                      The requirement&apos;s text changed after this decision was made
                    </p>
                  )}
                </td>
                <td className="cell-num">{formatPercent(entry.confidence) ?? "Not scored"}</td>
                <td>
                  <StatusBadge {...approvalBadge(entry)} />
                </td>
                <td>
                  {!entry.human_approved && (
                    <Button variant="quiet" onClick={() => handleApprove(entry)}>
                      Approve
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>

      {entriesLoaded && entries.length === 0 && (
        <EmptyState title="No compliance entries yet">
          Entries appear here when compliance analysis runs, after the requirement review gate is
          approved.
        </EmptyState>
      )}

      {!gateFirst && gateBlock}
    </main>
  );
}
