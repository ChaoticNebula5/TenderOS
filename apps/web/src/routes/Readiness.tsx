import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  ApiError,
  CLAIMS_NOT_REGROUNDED,
  generateReadiness,
  getReadiness,
  requestClaimRegrounding,
} from "../api/client";
import type { OperationResponse, ReadinessBlocker, ReadinessReportResponse } from "../api/client";
import { BlockerText } from "../components/BlockerText";
import { GateDecisionPanel } from "../components/GateDecisionPanel";
import { SubmissionPackPanel } from "../components/SubmissionPackPanel";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { StatusIcon } from "../components/ui/icons";
import { Notice } from "../components/ui/Notice";
import { formatDate } from "../format/date";
import { humanize } from "../format/humanize";
import { useLatestRunGate } from "../hooks/useLatestRunGate";
import { useTenderOperation } from "../hooks/useTenderOperation";
import { useReportRunStatus } from "../shell/runStatus";
import { describeReadiness } from "../status/statusMap";
import "./Readiness.css";

// The readiness counts (_evaluate_readiness_once in readiness_service.py) in words.
// chosen, not in DESIGN: hand-written so each says what is counted - e.g.
// critical_major_redteam_findings counts open critical AND major findings
// (_OPEN_REDTEAM_SEVERITIES in readiness_service.py). A key not listed here falls back
// to humanize(), so a count the backend adds later still shows.
const COUNT_LABELS: Readonly<Record<string, string>> = {
  requirements_total: "Requirements",
  requirements_completed: "Requirements completed",
  mandatory_requirements_unresolved: "Mandatory requirements unresolved",
  compliance_decisions_awaiting_approval: "Compliance decisions awaiting approval",
  requirements_lacking_valid_evidence: "Compliant decisions without valid evidence",
  critical_major_redteam_findings: "Open critical or major red-team findings",
  missing_submission_artefacts: "Missing mandatory submission items",
  submission_items_need_review: "Mandatory submission items needing another look",
  commercial_findings_open: "Open commercial findings",
  resource_gaps: "Roles without a selected candidate",
  selected_employees_removed: "Selected employees removed from roster",
  documents_not_parsed: "Documents not parsed",
  documents_not_extracted: "Documents not read by extraction",
  // PR 55: live requirements with no compliance entry, mandatory or not.
  requirements_not_checked: "Requirements not checked for compliance yet",
  proposal_claims_needing_review: "Proposal claims needing review",
  open_clarifications: "Open clarifications",
};

function countLabel(key: string): string {
  return Object.hasOwn(COUNT_LABELS, key) ? COUNT_LABELS[key] : humanize(key);
}

// PR 55 (decision 0151): a blocker's title and sentence are the server's
// (schemas/readiness.py), shown as they are through BlockerText. The table of
// category labels that used to be here is gone: with it the page showed its
// own label beside the server's words.
//
// Blockers that read the same, as one line with a count (polish pass): three
// distinct critical findings can carry one identical sentence, and three
// identical lines read as a glitch. "The same" is the category and every
// word shown (the sentence and the two who-and-when lines), so no line a
// blocker carries is hidden behind another's. Order is the report's own, by
// first appearance.
interface BlockerGroup {
  key: string;
  blocker: ReadinessBlocker;
  count: number;
}

function groupBlockers(blockers: ReadinessBlocker[]): BlockerGroup[] {
  const groups = new Map<string, BlockerGroup>();
  for (const b of blockers) {
    const key = [b.category, b.message, b.decided_line ?? "", b.added_line ?? ""].join("\u0000");
    const group = groups.get(key);
    if (group) group.count += 1;
    else groups.set(key, { key, blocker: b, count: 1 });
  }
  return [...groups.values()];
}

function blockerCount(n: number): string {
  if (n === 0) return "no blockers";
  return `${n} ${n === 1 ? "blocker" : "blockers"}`;
}

// The word and its colour are the status map's, as on the gate panel below it.
function Verdict({ ready }: { ready: boolean }) {
  const { tone, label } = describeReadiness(ready);
  return (
    <p className={`readiness__verdict-line readiness__verdict-line--${tone}`}>
      <StatusIcon tone={tone} className="readiness__verdict-icon" />
      <strong>{label}</strong>
    </p>
  );
}

// Screen 15 (Part J). Same "most recent workflow run -> its gate" lookup
// shape as screens 8/9/11/12, this time for the final_readiness gate -
// the Approver's actual decision point. The readiness report itself
// (counts/blockers) is fetched separately from GET /readiness, not
// derived from the gate - the gate only carries a ready/blockers
// snapshot as of when it opened; this screen shows the current report.
//
// Restyle batch 5 - which report is "current" (DESIGN.md Batch 5):
// GET /readiness on mount returns the latest STORED report
// (get_latest_readiness in readiness_service.py), which may predate later changes to the
// tender, and nothing this screen fetches says the tender's current state
// version. So a stored report is shown as exactly that - "Last stored
// report: state version N ..." - with no <strong> and never the word
// "Ready". Only a report generated in this visit (POST, computed now)
// gets the verdict: <strong>Ready</strong> or <strong>Not ready</strong>,
// text unchanged. full-flow.spec.ts (step 13, readiness) waits for that page's only
// <strong> (strict mode) and reads its exact text, so the verdict
// can only be read from a report the click just generated. Mount
// behaviour and fetch order are unchanged.
//
// :1454-1456 read the "Blockers" <h2> and its following-sibling <ul> of
// <li>, each holding the blocker message verbatim (step 13, readiness). The gate stays
// BELOW the report (a recorded deviation from DESIGN.md's Gates pattern):
// its request-time snapshot must not sit above the report being read.
export function Readiness() {
  const { tenderId } = useParams<{ tenderId: string }>();
  const [report, setReport] = useState<ReadinessReportResponse | null>(null);
  // True only for a report generated in this visit (handleGenerate).
  const [reportIsFresh, setReportIsFresh] = useState(false);
  // Set as soon as Generate succeeds, and reset when the tender changes.
  // The mount GET is not cancelled by a Generate click, and Generate is not
  // disabled while it is in flight; if Generate answers first, the late GET
  // must not overwrite the fresh report with the stored one (that would
  // drop the verdict <strong> the spec reads, full-flow.spec.ts (step 13, readiness)).
  const generatedThisVisit = useRef(false);
  // Set once GET /readiness has answered (a report or a 404), so the empty
  // state only claims "none yet" after the response says so.
  const [reportLoaded, setReportLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  // Plan item 78: bumped when this screen's gate opens while it is shown,
  // so the rows that gate covers are read again (useLatestRunGate.ts).
  const [rowsVersion, setRowsVersion] = useState(0);
  // Plan item 78: the gate, kept current from the run's event stream
  // while the run is active (useLatestRunGate.ts).
  const {
    gate,
    runStatus,
    onDecided: handleGateDecided,
  } = useLatestRunGate(
    tenderId,
    "final_readiness",
    () => setError("Failed to load the final readiness gate"),
    () => setRowsVersion((n) => n + 1),
  );
  useReportRunStatus(runStatus);

  // PR 63: the bid's claim_regrounding operation, followed from load (a
  // compliance change may have queued one) and after Check again. While it
  // is queued or running the sign-off's Approve waits (the server refuses it,
  // CLAIMS_REGROUNDING). When it ends, the stored report still shows what it
  // showed, so the page says to generate one rather than generating itself.
  const [regroundingNotice, setRegroundingNotice] = useState<string | null>(null);
  const regrounding = useTenderOperation(
    tenderId,
    "claim_regrounding",
    async (operation: OperationResponse) => {
      setRegroundingNotice(
        operation.status === "failed"
          ? (operation.error_message ?? "Checking the claims again failed.")
          : "Claims checked again. Generate a report to see the current state.",
      );
    },
  );

  async function handleCheckAgain() {
    if (!tenderId) return;
    setError(null);
    setRegroundingNotice(null);
    try {
      await regrounding.start(() => requestClaimRegrounding(tenderId));
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 403
          ? "Only a bid manager or an admin can check the claims again."
          : err instanceof ApiError
            ? `Check again failed (${err.status})`
            : "Check again failed",
      );
    }
  }

  async function refreshReport() {
    if (!tenderId) return;
    try {
      const stored = await getReadiness(tenderId);
      if (generatedThisVisit.current) return;
      setReport(stored);
      setReportIsFresh(false);
    } catch (err) {
      if (generatedThisVisit.current) return;
      if (err instanceof ApiError && err.status === 404) {
        setReport(null);
      } else {
        throw err;
      }
    }
    setReportLoaded(true);
  }

  useEffect(() => {
    generatedThisVisit.current = false;
    setReportLoaded(false);
    refreshReport().catch(() => setError("Failed to load the readiness report"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenderId]);

  // Plan item 78: the final gate opens once the run has written its report;
  // read it again then, without the first load's resets.
  useEffect(() => {
    if (rowsVersion === 0) return;
    refreshReport().catch(() => setError("Failed to load the readiness report"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowsVersion]);

  async function handleGenerate() {
    if (!tenderId) return;
    setError(null);
    setGenerating(true);
    try {
      const generated = await generateReadiness(tenderId);
      generatedThisVisit.current = true;
      setReport(generated);
      setReportIsFresh(true);
      setReportLoaded(true);
    } catch (err) {
      setError(err instanceof ApiError ? `Generate failed (${err.status})` : "Generate failed");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <main className="old-density">
      <h1>Readiness</h1>

      {error && (
        <Notice variant="failed" alert>
          {error}
        </Notice>
      )}
      {regroundingNotice && <Notice variant="info">{regroundingNotice}</Notice>}

      <div className="action-row readiness__actions">
        <Button
          variant="primary"
          onClick={handleGenerate}
          busy={generating}
          busyLabel="Generating..."
        >
          Generate readiness report
        </Button>
      </div>

      {reportLoaded && report === null && (
        <EmptyState title="No readiness report yet">
          Generate a report to check this tender against every readiness rule.
        </EmptyState>
      )}

      {report !== null && (
        <>
          {reportIsFresh ? (
            <div className="readiness__verdict">
              <Verdict ready={report.ready} />
              <p className="readiness__meta">
                Report for state version {report.tender_state_version}, generated{" "}
                {formatDate(report.generated_at)}.
              </p>
            </div>
          ) : (
            <p className="readiness__stored">
              Last stored report: state version {report.tender_state_version}, generated{" "}
              {formatDate(report.generated_at)}, {blockerCount(report.blockers.length)} at that
              version. Generate a report to check the current state.
            </p>
          )}

          <h2>Blockers</h2>
          {report.blockers.length === 0 ? (
            <p className="readiness__none">No blockers.</p>
          ) : (
            // Polish pass (P7): one <li> per distinct blocker, the server's
            // sentence verbatim (step 13, readiness, looks for the D6 sentence
            // inside an <li> and needs at least one), and how many blockers
            // it stands for.
            <ul className="readiness__blockers">
              {groupBlockers(report.blockers).map((group) => (
                <li key={group.key}>
                  <StatusIcon tone="blocked" className="readiness__blocker-icon" />
                  <BlockerText blocker={group.blocker}>
                    {/* The space sits outside the count, so the line can still
                        break before it; the count itself never splits
                        (.readiness__blocker-count). */}
                    {group.count > 1 && " "}
                    {group.count > 1 && (
                      <span className="readiness__blocker-category readiness__blocker-count">
                        ({group.count} blockers)
                      </span>
                    )}
                  </BlockerText>
                  {/* PR 63: this blocker's remedy, which the waiver cannot
                      replace. */}
                  {group.blocker.category === CLAIMS_NOT_REGROUNDED && (
                    <Button
                      variant="secondary"
                      onClick={handleCheckAgain}
                      busy={regrounding.busy}
                      busyLabel="Checking..."
                    >
                      Check again
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}

          <h2>Counts</h2>
          <dl className="readiness__counts">
            {/* A count added after a report was stored comes back null on
                that report (plan item 86): it was never counted, so no row. */}
            {Object.entries(report.counts)
              .filter(([, value]) => value !== null && value !== undefined)
              .map(([key, value]) => (
                <div key={key}>
                  <dt>{countLabel(key)}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
          </dl>
        </>
      )}

      <h2>Final readiness gate</h2>
      {gate ? (
        <GateDecisionPanel
          gate={gate}
          onDecided={handleGateDecided}
          claimsRegrounding={regrounding.busy}
        />
      ) : (
        <p>No open final readiness gate for this tender yet.</p>
      )}

      <SubmissionPackPanel tenderId={tenderId} />
    </main>
  );
}
