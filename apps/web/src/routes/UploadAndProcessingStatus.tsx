import { useEffect, useId, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import {
  ApiError,
  createWorkflowRun,
  getWorkflowRun,
  listDocuments,
  listGates,
  listWorkflowRuns,
  listWorkflowTasks,
  reprocessDocument,
  uploadDocument,
} from "../api/client";
import type {
  DocumentResponse,
  GateResponse,
  WorkflowRunResponse,
  WorkflowTaskResponse,
} from "../api/client";
import { formatErrorDetail, readEnvelopeCode, readEnvelopeDetail } from "../api/formatErrorDetail";
import { CancelRunControl } from "../components/CancelRunControl";
import { GateDecisionPanel } from "../components/GateDecisionPanel";
import { PollStoppedNotice } from "../components/PollStoppedNotice";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { Field } from "../components/ui/Field";
import { Notice } from "../components/ui/Notice";
import { StatusBadge } from "../components/ui/StatusBadge";
import { TableScroll } from "../components/ui/TableScroll";
import { formatDate } from "../format/date";
import { humanize } from "../format/humanize";
import { useBoundedPoll } from "../hooks/useBoundedPoll";
import { useEventStream } from "../hooks/useEventStream";
import { useListReads } from "../hooks/useListReads";
import { useAnnounce } from "../shell/announce";
import { useReportRunStatus } from "../shell/runStatus";
import { isActiveRunStatus } from "../status/runStatuses";
import { describeStatus } from "../status/statusMap";
import { useUploads } from "../uploads/uploadsContext";
import type { UploadFile } from "../uploads/uploadStore";
import { arrivingSoon, isFinished, startHeld, startWithout } from "../uploads/uploadWords";
import "./UploadAndProcessingStatus.css";

// A bid with no files of this tab's: one list, so nothing reads as changed.
const NO_FILES: readonly UploadFile[] = [];

// Plan item 78: a document in one of these is still being parsed, so the
// page keeps reading the list (useBoundedPoll) until none is. "parsed" and
// "failed" are final (db/models/document.py's ck_document_parse_status).
const UNFINISHED_PARSE_STATUSES = new Set(["uploaded", "queued", "parsing"]);

// Plan item 19: the sentence under "Last run" for each reason the backend
// records on a failed run (WorkflowRunResponse.error_code). Each says only
// what the code knows (DESIGN.md, Copy rules): the reaper knows the job is
// gone, not why; DISPATCH_FAILED covers a run that never started and a
// decided gate that was never resumed; a timeout is one step's, not the
// run's. A new run always starts from the beginning (no resume route).
const RUN_ERROR_SENTENCES: Record<string, string> = {
  WORKER_LOST:
    "The last run stopped because the background job processing it was lost. Start processing again to run it from the beginning.",
  DISPATCH_FAILED:
    "The last run stopped before its next step could start. Start processing again to run it from the beginning.",
  JOB_TIMEOUT:
    "The last run stopped because one step ran past its time limit. Start processing again to run it from the beginning.",
};

// Plan item 123a: the line beside a task whose scheduled retry is waiting
// (WorkflowTaskResponse.retrying). Says what is known: whether the AI
// provider failed it, and roughly when the retry is due (the scheduler may
// start it a little later).
function retrySentence(task: WorkflowTaskResponse): string {
  const when = task.retry_due_at ? ` Retries at about ${formatDate(task.retry_due_at)}.` : "";
  return task.waiting_on_provider
    ? `Waiting on the AI provider.${when}`
    : `Waiting to retry.${when}`;
}

// Plan item 73: the cost-budget gate is decided here. It opens before a
// run's next expensive stage once the run's LLM spend has reached
// MAX_TENDER_COST_USD (cost_budget.py); there is no domain screen for
// spend, and this page is where a run is watched. Before, no screen showed
// it. Deciding it is for bid manager, approver and admin
// (approve_cost_budget).
const COST_GATE_DESCRIPTION =
  "The run paused before its next stage because its LLM spend has reached the budget. Approve to let it continue and spend more; reject to stop it.";

// Plan item 71: the gate whose Request changes ended the last run, read
// from that run's gates (GET /workflow-runs/{id}/gates; the notes live on
// the gate's decision_payload, not on the run). The newest such gate, in
// case a run ever records more than one.
interface ChangesRequestedAt {
  gateType: string;
  notes: string | null;
}

async function findChangesRequestedGate(runId: string): Promise<ChangesRequestedAt | null> {
  const gates = await listGates(runId);
  const ended = gates.filter((gate) => gate.status === "changes_requested").at(-1);
  if (!ended) return null;
  const notes = ended.decision_payload?.notes;
  return {
    gateType: ended.gate_type,
    notes: typeof notes === "string" && notes.trim() !== "" ? notes : null,
  };
}

// Screen 7 (Part J). Functional requirement 5: progress via SSE
// (useEventStream, B14) - was usePolling; that hook's own docstring
// promised this swap wouldn't need this component to change, and it
// didn't, beyond the import and the two call sites below.
export function UploadAndProcessingStatus() {
  const { tenderId } = useParams<{ tenderId: string }>();
  const [documents, setDocuments] = useState<DocumentResponse[]>([]);
  // documents starts as [] - the same value as "this tender has none". The
  // empty state waits for the first response so it never claims "no
  // documents" while the list is still loading. Set from the existing
  // listDocuments call below; no extra fetch.
  const [documentsLoaded, setDocumentsLoaded] = useState(false);
  // The file input works before the first documents read has answered, so
  // an upload can land while that read is in flight; its late answer must
  // not remove the uploaded row (useListReads.ts, CI run 39983426118).
  const documentReads = useListReads();
  const tenderIdRef = useRef(tenderId);
  tenderIdRef.current = tenderId;
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [startingRun, setStartingRun] = useState(false);

  const [workflowRunId, setWorkflowRunId] = useState<string | null>(null);
  // The run followed now, for answers that arrive late (handleRunCancelled).
  const followedRunIdRef = useRef(workflowRunId);
  followedRunIdRef.current = workflowRunId;
  // Set only when the newest run is terminal (completed/failed/cancelled)
  // and there's no active run to poll instead - the "here's what happened
  // last time" note, shown next to the "Start processing" button rather
  // than instead of it.
  const [lastRunStatus, setLastRunStatus] = useState<string | null>(null);
  // Plan item 19: why that last run failed, when the backend recorded a
  // reason (RUN_ERROR_SENTENCES); null for any other outcome.
  const [lastRunErrorCode, setLastRunErrorCode] = useState<string | null>(null);
  // Plan item 71: the last run's id, so a changes_requested outcome can
  // name its gate and show the reviewer's notes (findChangesRequestedGate).
  const [lastRunId, setLastRunId] = useState<string | null>(null);
  const [changesRequestedAt, setChangesRequestedAt] = useState<ChangesRequestedAt | null>(null);
  // Plan item 73: the active run's cost-budget gate, while it waits there.
  const [costGate, setCostGate] = useState<GateResponse | null>(null);
  // The active run's status as the run list reported it on load: the cost
  // gate's lookup uses it until the run stream answers, so a stream that
  // fails (observed: a 429 on its first read) does not hide the gate.
  const [listedRunStatus, setListedRunStatus] = useState<string | null>(null);

  useEffect(() => {
    // workflowRunId/lastRunStatus otherwise carry over from whichever
    // tender was previously showing - React Router keeps this component
    // instance mounted across a tenderId-only route change, and the
    // lookup effect below skips itself whenever workflowRunId is
    // already set. Without this reset, navigating tender A -> tender B
    // would keep polling and displaying tender A's run.
    setListedRunStatus(null);
    setWorkflowRunId(null);
    setLastRunStatus(null);
    setLastRunErrorCode(null);
    setLastRunId(null);
  }, [tenderId]);

  useEffect(() => {
    if (!tenderId || workflowRunId !== null) return;
    let cancelled = false;
    listWorkflowRuns(tenderId)
      .then((runs) => {
        if (cancelled) return;
        // Newest-first (the API's own ordering) - find the first one that's
        // still in progress, if any. A cancelled run followed by a real
        // retry has its retry earlier in this list than the cancelled run,
        // so this picks the retry, not the dead run behind it.
        const active = runs.find((run) => isActiveRunStatus(run.status));
        if (active) {
          setListedRunStatus(active.status);
          setWorkflowRunId(active.id);
        } else if (runs.length > 0) {
          // Every run so far is terminal - runs[0] is the most recent
          // outcome (completed/failed/cancelled), worth showing, but not
          // worth polling since nothing about it will change.
          setLastRunStatus(runs[0].status);
          setLastRunErrorCode(runs[0].error_code ?? null);
          setLastRunId(runs[0].id);
        }
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load workflow run status");
      });
    return () => {
      cancelled = true;
    };
  }, [tenderId, workflowRunId]);

  useEffect(() => {
    if (!tenderId) return;
    let cancelled = false;
    setDocumentsLoaded(false);
    const startedAt = documentReads.start();
    listDocuments(tenderId)
      .then((result) => {
        if (cancelled) return;
        setDocuments((current) => documentReads.merge(startedAt, result, current));
        setDocumentsLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setError("Failed to load documents");
      });
    return () => {
      cancelled = true;
    };
  }, [tenderId, documentReads]);

  // After a change: the server's list, so the screen does not rest on the
  // upload's own answer alone. Dropped if the user has moved to another
  // tender meanwhile; a failure keeps the rows already shown. Plan item 78:
  // also the parse poll's read below, which is `quiet`: a failed poll read
  // shows no error (the rows stay, and the next read tries again).
  async function rereadDocuments(forTenderId: string, quiet = false): Promise<void> {
    const startedAt = documentReads.start();
    try {
      const result = await listDocuments(forTenderId);
      if (tenderIdRef.current !== forTenderId) return;
      setDocuments((current) => documentReads.merge(startedAt, result, current));
    } catch {
      if (!quiet && tenderIdRef.current === forTenderId) setError("Failed to load documents");
    }
  }

  // Plan item 78: parse status updates on its own. Observed in the item 66
  // walk: 20 s after upload every row still said "Uploaded" until a reload.
  // No event stream covers documents, so the list is read again, bounded
  // (useBoundedPoll.ts), while any row is still being parsed. This page
  // opens no new event stream: full-flow.spec.ts's step 8 counts this
  // page's workflow stream requests.
  const parsePoll = useBoundedPoll(
    async () => {
      if (tenderId) await rereadDocuments(tenderId, true);
    },
    documents.some((doc) => UNFINISHED_PARSE_STATUSES.has(doc.parse_status)),
    documents.map((doc) => `${doc.id}:${doc.parse_status}`).join(","),
  );

  // This tab's files to this bid, sent by the shell's upload store (New bid
  // gives it the files and opens this page while they go; Home's card sends
  // through it too). Files sent from another tab or by another person are
  // not known here (KNOWN_LIMITATIONS.md).
  const uploads = useUploads();
  const announce = useAnnounce();
  const tabFiles = uploads?.batches.find((batch) => batch.tenderId === tenderId)?.files ?? NO_FILES;
  // Waiting, being sent, being checked, or being settled after a lost answer.
  const arriving = tabFiles.filter((file) => !isFinished(file));
  const notAdded = tabFiles.filter((file) => file.at.step === "failed");

  // The list is read again as each of those files ends, so a file that has
  // arrived shows without a reload. A file has ended when it is no longer
  // among those arriving: finished, or gone with its batch, which the store
  // drops in the same step as its last file arrives.
  const startHeldId = useId();
  const startWithoutId = useId();
  const arrivingIds = arriving.map((file) => file.id).join(",");
  const lastArriving = useRef({ tenderId, ids: "" });
  const rereadRef = useRef(rereadDocuments);
  rereadRef.current = rereadDocuments;
  useEffect(() => {
    const before = lastArriving.current;
    lastArriving.current = { tenderId, ids: arrivingIds };
    // Another bid's files ending are not this bid's.
    if (!tenderId || before.tenderId !== tenderId) return;
    const still = new Set(arrivingIds.split(","));
    const ended = before.ids !== "" && before.ids.split(",").some((id) => !still.has(id));
    if (ended) void rereadRef.current(tenderId, true);
  }, [tenderId, arrivingIds]);

  async function handleUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file || !tenderId) return;
    setError(null);
    setUploading(true);
    try {
      const uploaded = await uploadDocument(tenderId, file);
      documentReads.changed(uploaded.id);
      setDocuments((prev) => {
        const withoutDuplicate = prev.filter((d) => d.id !== uploaded.id);
        return [...withoutDuplicate, uploaded];
      });
      void rereadDocuments(tenderId);
    } catch (err) {
      setError(err instanceof ApiError ? `Upload failed (${err.status})` : "Upload failed");
    } finally {
      setUploading(false);
      event.target.value = "";
    }
  }

  async function handleReprocess(documentId: string) {
    setError(null);
    try {
      const updated = await reprocessDocument(documentId);
      documentReads.changed(documentId);
      setDocuments((prev) => prev.map((d) => (d.id === documentId ? updated : d)));
    } catch (err) {
      setError(err instanceof ApiError ? `Reprocess failed (${err.status})` : "Reprocess failed");
    }
  }

  async function handleStartProcessing() {
    if (!tenderId) return;
    // Held while this tab's files are still arriving: a run started now would
    // read the bid without them. The button stays enabled, and a press says
    // why (DESIGN.md, decision 29); the same words are beside it.
    if (arriving.length > 0) {
      announce(startHeld(arriving.length));
      return;
    }
    setError(null);
    setStartingRun(true);
    try {
      const run = await createWorkflowRun(tenderId, crypto.randomUUID());
      setLastRunStatus(null);
      setLastRunErrorCode(null);
      setLastRunId(null);
      setWorkflowRunId(run.id);
    } catch (err) {
      // Phase 4 plan item 43: another tab (or an earlier click) already
      // started a run for this tender. Show that run as if this click had
      // started it: the streams below follow whatever run id is set.
      const activeRunId =
        err instanceof ApiError && readEnvelopeCode(err.body) === "WORKFLOW_RUN_ACTIVE"
          ? readEnvelopeDetail(err.body, "active_run_id")
          : null;
      if (activeRunId !== null) {
        setLastRunStatus(null);
        setLastRunErrorCode(null);
        setWorkflowRunId(activeRunId);
      } else if (err instanceof ApiError && err.status === 409) {
        setError("All documents must finish parsing before processing can start.");
      } else {
        setError("Failed to start processing.");
      }
    } finally {
      setStartingRun(false);
    }
  }

  const { data: tasks, error: tasksStreamError } = useEventStream<WorkflowTaskResponse[]>(
    () => listWorkflowTasks(workflowRunId as string),
    workflowRunId as string,
    workflowRunId !== null,
  );
  // Watches the RUN itself (not just its tasks) so the screen can notice
  // when it finishes - nothing previously watched for that, so
  // workflowRunId stayed set forever once a run started, leaving this
  // screen stuck on the task list with no way back to "Start
  // processing" after the run actually completed, failed, or was
  // cancelled.
  const { data: activeRun, error: runStreamError } = useEventStream(
    () => getWorkflowRun(workflowRunId as string),
    workflowRunId as string,
    workflowRunId !== null,
  );
  // Both streams' errors surfaced, not just their data - useEventStream.ts
  // already computes a real terminal error (a 401 on ticket-minting, or
  // mint/reconnect retries exhausted), but until now this was the only
  // consumer and it destructured just { data }, so a dead stream left the
  // task list frozen with no visible sign it had stopped updating. Kept
  // separate from `tasks`/`activeRun` being possibly stale (not cleared on
  // error) - the last-known state stays on screen, with a visible note that
  // it may no longer be live, rather than the screen blanking entirely.
  const streamError = tasksStreamError ?? runStreamError;

  // The tender bar's run badge (useReportRunStatus): the live run's status
  // from the stream above while one is active, otherwise the last run's
  // from the listWorkflowRuns call at the top. Both are fetched already for
  // this screen's own use; nothing extra is requested.
  useReportRunStatus(workflowRunId !== null ? (activeRun?.status ?? null) : lastRunStatus);

  useEffect(() => {
    if (activeRun && !isActiveRunStatus(activeRun.status)) {
      setLastRunStatus(activeRun.status);
      setLastRunErrorCode(activeRun.error_code ?? null);
      setLastRunId(activeRun.id);
      setListedRunStatus(null);
      setWorkflowRunId(null);
    }
  }, [activeRun]);

  // Plan item 73: whenever the followed run reports a status, look for a
  // cost-budget gate it waits at. Only a waiting run can be at one; the
  // run stream pushes every status change, so a gate opening shows here
  // without a reload. A gate decided on this page stays shown until the
  // run's next status says where it went.
  const activeRunStatus = activeRun?.status ?? listedRunStatus;
  useEffect(() => {
    if (workflowRunId === null || activeRunStatus !== "waiting_for_human") {
      setCostGate(null);
      return;
    }
    let cancelled = false;
    listGates(workflowRunId)
      .then((gates) => {
        if (cancelled) return;
        const pending = gates.find((g) => g.gate_type === "cost_budget" && g.status === "pending");
        setCostGate(pending ?? null);
      })
      .catch(() => {
        // The task list and the run badge still show; only this panel is missing.
      });
    return () => {
      cancelled = true;
    };
  }, [workflowRunId, activeRunStatus]);

  useEffect(() => {
    setCostGate(null);
  }, [workflowRunId]);

  // Plan item 71: only a run that ended with changes requested needs its
  // gates; every other outcome says what it needs from the run itself.
  useEffect(() => {
    setChangesRequestedAt(null);
    if (lastRunStatus !== "changes_requested" || lastRunId === null) return;
    let cancelled = false;
    findChangesRequestedGate(lastRunId)
      .then((found) => {
        if (!cancelled) setChangesRequestedAt(found);
      })
      .catch(() => {
        // The badge and the general sentence still show; only the gate's
        // name and the notes are missing.
      });
    return () => {
      cancelled = true;
    };
  }, [lastRunStatus, lastRunId]);

  // Plan item 72: the cancel question (CancelRunControl, keyed by the run id)
  // reports the cancel's answer here. "cancelled", or the terminal status the
  // run reached first, ends following it; an answer that is still active
  // leaves the run followed.
  //
  // The answer can arrive after the page has moved on: to another tender, or
  // to another run. It describes the run it was asked about, so it is
  // dropped unless that run is still the one followed here; otherwise it
  // would unfollow a run that is still active. On a tender change the first
  // render still holds the old run id, but the tender reset effect is then
  // pending, and React runs it before applying this answer, so its writes to
  // the same five fields land last.
  function handleRunCancelled(run: WorkflowRunResponse) {
    if (run.id !== followedRunIdRef.current) return;
    if (isActiveRunStatus(run.status)) return;
    setLastRunStatus(run.status);
    setLastRunErrorCode(run.error_code ?? null);
    setLastRunId(run.id);
    setListedRunStatus(null);
    setWorkflowRunId(null);
  }

  // The dot-separated link row that sat under the heading is gone: the
  // tender bar's workflow nav (shell/TenderLayout.tsx) links every step
  // from every tender screen. No E2E locator or vitest used those links.
  return (
    <main className="old-density">
      <h1>Upload and processing status</h1>

      {error && (
        <Notice variant="failed" alert>
          {error}
        </Notice>
      )}

      <section>
        <h2>Documents</h2>
        {/* Still the page's first file input: full-flow.spec.ts (step 3, upload) finds it
            by type, not by this label. */}
        <Field label="Upload a document">
          <input type="file" onChange={handleUpload} disabled={uploading} />
        </Field>
        {/* Not "No documents uploaded yet" while this tab's files are coming. */}
        {documentsLoaded && documents.length === 0 && arriving.length > 0 && (
          <p className="documents__arriving">{arrivingSoon(arriving.length)}</p>
        )}
        {documentsLoaded && documents.length === 0 && arriving.length === 0 && (
          <EmptyState title="No documents uploaded yet">
            Upload the tender&apos;s documents above. Processing can start once every document is
            parsed.
          </EmptyState>
        )}
        {documents.length > 0 && (
          <TableScroll label="Documents">
            <table>
              <thead>
                <tr>
                  <th>Filename</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {documents.map((doc) => (
                  <tr key={doc.id}>
                    <td>{doc.filename}</td>
                    <td>{doc.doc_type}</td>
                    {/* Spec-forced: full-flow.spec.ts (step 3, upload) reads this
                        cell's textContent and requires exactly "parsed". So
                        the badge's DOM text is the backend word and CSS
                        capitalises it (.parse-status); every parse label in
                        statusMap.ts is that capitalised word, which
                        statusMap.test.ts enforces. Third column, as before. */}
                    <td>
                      <span className="parse-status">
                        <StatusBadge
                          tone={describeStatus("parse", doc.parse_status).tone}
                          label={doc.parse_status}
                        />
                      </span>
                    </td>
                    <td>
                      {doc.parse_status === "failed" && (
                        <Button variant="quiet" onClick={() => handleReprocess(doc.id)}>
                          Retry
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
        {parsePoll.stopped && (
          <PollStoppedNotice what="parse progress" onCheckAgain={parsePoll.checkAgain} />
        )}
      </section>

      <section>
        <h2>Processing</h2>
        {workflowRunId === null ? (
          <div className="processing__start">
            {lastRunStatus && (
              <p className="processing__last-run">
                Last run <StatusBadge {...describeStatus("run", lastRunStatus)} />
              </p>
            )}
            {lastRunStatus === "failed" &&
              lastRunErrorCode &&
              RUN_ERROR_SENTENCES[lastRunErrorCode] && (
                <p className="processing__last-run-reason">
                  {RUN_ERROR_SENTENCES[lastRunErrorCode]}
                </p>
              )}
            {lastRunStatus === "changes_requested" && (
              <div className="processing__last-run-reason">
                <p>
                  {changesRequestedAt
                    ? `Changes were requested at the ${humanize(changesRequestedAt.gateType)} gate.`
                    : "Changes were requested at one of the run's review gates."}
                </p>
                {changesRequestedAt?.notes && (
                  <p className="processing__last-run-notes">
                    <span className="processing__last-run-notes-label">Reviewer&apos;s notes:</span>{" "}
                    {changesRequestedAt.notes}
                  </p>
                )}
                <p>
                  Make the changes, then start processing again. The new run starts from the
                  beginning.
                </p>
              </div>
            )}
            <Button
              variant="primary"
              onClick={handleStartProcessing}
              busy={startingRun}
              busyLabel="Starting..."
              aria-describedby={
                [arriving.length > 0 && startHeldId, notAdded.length > 0 && startWithoutId]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
            >
              Start processing
            </Button>
            {(arriving.length > 0 || notAdded.length > 0) && (
              <div className="processing__reasons">
                {arriving.length > 0 && (
                  <p id={startHeldId} className="processing__held">
                    {startHeld(arriving.length)}
                  </p>
                )}
                {notAdded.length > 0 && (
                  <p id={startWithoutId} className="processing__held">
                    {startWithout(notAdded.map((file) => file.name))}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            {streamError && (
              <Notice variant="warning" alert>
                Live updates are currently unavailable ({formatErrorDetail(streamError)}). The list
                below may be out of date.
              </Notice>
            )}
            {costGate && (
              <>
                <h2 className="heading-label">Cost budget gate</h2>
                <GateDecisionPanel
                  gate={costGate}
                  onDecided={setCostGate}
                  description={COST_GATE_DESCRIPTION}
                />
              </>
            )}
            {/* Announced politely as tasks change (DESIGN.md Accessibility,
                "Live regions"). Task types have no hand-written labels, so
                humanize() re-cases the backend's own word. */}
            <ul className="task-list" aria-live="polite">
              {(tasks ?? []).map((task) => (
                <li key={task.id} className="task-list__item">
                  <span className="task-list__type">{humanize(task.task_type)}</span>
                  <StatusBadge
                    {...describeStatus("task", task.retrying ? "retrying" : task.status)}
                  />
                  {task.retrying && <span className="task-list__retry">{retrySentence(task)}</span>}
                </li>
              ))}
              {tasks !== null && tasks.length === 0 && <li>Waiting for tasks to start...</li>}
            </ul>
            {/* Plan item 72: cancel the active run, confirmed in the page. Keyed
                by the run id inside CancelRunControl, so each run gets its own
                question, closed at first. */}
            <CancelRunControl runId={workflowRunId} onCancelled={handleRunCancelled} />
          </>
        )}
      </section>
    </main>
  );
}
