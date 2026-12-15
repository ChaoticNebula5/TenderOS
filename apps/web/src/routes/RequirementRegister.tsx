import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import type { RequirementResponse } from "../api/client";
import { ApiError, listRequirements, patchRequirement, verifyRequirement } from "../api/client";
import { GateDecisionPanel } from "../components/GateDecisionPanel";
import { refreshPendingGate } from "../gates/refreshGate";
import { Button } from "../components/ui/Button";
import { Notice } from "../components/ui/Notice";
import { StatusBadge } from "../components/ui/StatusBadge";
import { TableScroll } from "../components/ui/TableScroll";
import { useListReads } from "../hooks/useListReads";
import { useLatestRunGate } from "../hooks/useLatestRunGate";
import { useReportRunStatus } from "../shell/runStatus";
import { formatDate } from "../format/date";
import { describeRequirementVerification } from "../status/statusMap";
import "./RequirementRegister.css";

// Screen 8 (Part J). Routes: GET /tenders/{id}/requirements (G5, already
// fully covered by tests/integration/test_requirements_api.py - no new
// route tests needed for this screen, per the corrected §3a inventory)
// plus GET /workflow-runs/{id}/gates (G4, this step's own new coverage).
// merge/split (G5) have no UI here yet - real routes, no screen consumes
// them (§3a's own inventory marks both "screen-only," not E2E-scenario-
// reached), left for a later pass rather than built speculatively now.
export function RequirementRegister() {
  const { tenderId } = useParams<{ tenderId: string }>();
  const [requirements, setRequirements] = useState<RequirementResponse[]>([]);
  // Verify re-reads the whole list; a confirm or reject on another row can
  // land while that read is in flight, and its answer must not undo it
  // (useListReads.ts).
  const requirementReads = useListReads();
  const tenderIdRef = useRef(tenderId);
  tenderIdRef.current = tenderId;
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
    "requirement_review",
    () => setError("Failed to load the requirement review gate"),
    () => setRowsVersion((n) => n + 1),
  );
  useReportRunStatus(runStatus);

  useEffect(() => {
    if (!tenderId) return;
    let cancelled = false;
    const startedAt = requirementReads.start();
    listRequirements(tenderId)
      .then((result) => {
        if (!cancelled) {
          setRequirements((current) => requirementReads.merge(startedAt, result, current));
        }
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load requirements");
      });
    return () => {
      cancelled = true;
    };
  }, [tenderId, requirementReads, rowsVersion]);

  async function handleConfirm(requirementId: string) {
    setError(null);
    try {
      const updated = await patchRequirement(requirementId, { action: "confirm" });
      requirementReads.changed(requirementId);
      setRequirements((prev) => prev.map((r) => (r.id === requirementId ? updated : r)));
      // Plan item 73: the gate's live counts follow this change.
      void refreshPendingGate(gate, setGate);
    } catch (err) {
      setError(err instanceof ApiError ? `Confirm failed (${err.status})` : "Confirm failed");
    }
  }

  async function handleReject(requirementId: string) {
    setError(null);
    try {
      const updated = await patchRequirement(requirementId, { action: "reject" });
      requirementReads.changed(requirementId);
      setRequirements((prev) => prev.map((r) => (r.id === requirementId ? updated : r)));
      // Plan item 73: the gate's live counts follow this change.
      void refreshPendingGate(gate, setGate);
    } catch (err) {
      setError(err instanceof ApiError ? `Reject failed (${err.status})` : "Reject failed");
    }
  }

  async function handleVerify(requirementId: string) {
    setError(null);
    try {
      // 202: the real re-check runs on the worker - this response is the
      // requirement's state at request time, not the verified one yet.
      // Re-fetching the list is what actually shows the outcome.
      await verifyRequirement(requirementId);
      if (tenderId) {
        const forTenderId = tenderId;
        const startedAt = requirementReads.start();
        const result = await listRequirements(forTenderId);
        if (tenderIdRef.current === forTenderId) {
          setRequirements((current) => requirementReads.merge(startedAt, result, current));
        }
      }
    } catch (err) {
      setError(err instanceof ApiError ? `Verify failed (${err.status})` : "Verify failed");
    }
  }

  const unverified = requirements.filter((r) => r.mandatory && !r.verified && !r.rejected_at);
  const unverifiedMandatory = unverified.length;
  // Plan item 59, Q5: the two unverified states apart - not checked yet (no
  // check time) and verification failed (a time).
  const notVerifiedYet = unverified.filter((r) => r.verification_checked_at === null).length;
  const verificationFailed = unverifiedMandatory - notVerifiedYet;

  // The gate heading and its panel always render together, as siblings:
  // full-flow.spec.ts (gatePanel()) finds the panel as the heading's following
  // <section>. While the gate is pending the pair sits above the table - the
  // decision an operator came for is the first thing on screen (DESIGN.md
  // Screen patterns, "Gates") - and below it once decided or not yet open.
  const gateBlock = (
    <>
      <h2>Requirement review gate</h2>
      {gate ? (
        <GateDecisionPanel gate={gate} onDecided={handleGateDecided} />
      ) : (
        <p>No open requirement review gate for this tender yet.</p>
      )}
    </>
  );
  const gateFirst = gate?.status === "pending";

  return (
    <main className="old-density">
      <h1>Requirement register</h1>

      {error && (
        <Notice variant="failed" alert>
          {error}
        </Notice>
      )}

      {gateFirst && gateBlock}

      {requirements.length > 0 && (
        <p className="count-line">
          {requirements.length} {requirements.length === 1 ? "requirement" : "requirements"},{" "}
          {unverifiedMandatory} unverified mandatory
          {/* Plan item 59, Q5: the total's two parts, only when there is one
              to split, so a fully verified register reads as before. */}
          {unverifiedMandatory > 0 &&
            ` (${notVerifiedYet} not verified yet, ${verificationFailed} failed)`}
        </p>
      )}

      {/* Column order is fixed by the E2E: full-flow.spec.ts (step 5, requirements) reads the
          sixth cell (td index 5, Reviewed) and expects exactly "yes". So no
          column is added before it, and Reviewed stays a plain word even
          though it is a state (DESIGN.md Status badge would make it a
          badge) - a spec-forced deviation. Mandatory is a fact, a plain word
          by DESIGN.md's own rule. Only Verified becomes a badge. No skeleton
          rows: :629-638 waits for this table's first <tr> as its "data has
          loaded" signal, which placeholder rows would satisfy early. */}
      <TableScroll label="Requirements" stickyLastColumn>
        <table className="requirements">
          <thead>
            <tr>
              <th>Code</th>
              <th>Requirement</th>
              <th>Category</th>
              <th>Mandatory</th>
              <th>Verified</th>
              <th>Reviewed</th>
              <th>
                <span className="visually-hidden">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {requirements.map((r) => (
              <tr key={r.id} className={r.rejected_at ? "requirements__row--rejected" : undefined}>
                <td>{r.display_code}</td>
                <td>{r.requirement_text}</td>
                <td>{r.category}</td>
                <td>{r.mandatory ? "yes" : "no"}</td>
                <td>
                  {/* Plan item 59, Q5: the state and, once checked, when -
                      inside this one cell, so the spec's Reviewed cell keeps
                      its index. */}
                  <StatusBadge
                    {...describeRequirementVerification(
                      r.verified,
                      r.verification_checked_at,
                      r.mandatory,
                    )}
                  />
                  {r.verification_checked_at !== null && (
                    <span className="requirements__checked">
                      Checked {formatDate(r.verification_checked_at)}
                    </span>
                  )}
                </td>
                <td>{r.human_reviewed ? "yes" : "no"}</td>
                <td>
                  {!r.rejected_at && (
                    <div className="action-row">
                      <Button variant="quiet" onClick={() => handleConfirm(r.id)}>
                        Confirm
                      </Button>
                      <Button variant="danger" onClick={() => handleReject(r.id)}>
                        Reject
                      </Button>
                      <Button variant="quiet" onClick={() => handleVerify(r.id)}>
                        Re-verify
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>

      {!gateFirst && gateBlock}
    </main>
  );
}
