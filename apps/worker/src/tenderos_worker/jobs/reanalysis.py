import asyncio
import logging
import uuid

from tenderos_backend.agents.llm.client import LLMClient
from tenderos_backend.agents.llm.factory import build_llm_client
from tenderos_backend.core.config import settings
from tenderos_backend.core.log_context import bind_log_context
from tenderos_backend.db.models.reanalysis_claim import (
    REANALYSIS_EVALUATION_FAILED,
    REANALYSIS_GRAPH_STALE,
    REANALYSIS_INTERNAL_ERROR,
)
from tenderos_backend.db.repositories.reanalysis_claims import FIRST_ATTEMPT
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_COMPLIANCE_ENTRY,
    AGGREGATE_PROPOSAL_CLAIM,
    EVENT_COMPLIANCE_CHANGED,
    EVENT_PROPOSAL_CHANGED,
    compliance_changed_idempotency_key,
    compliance_changed_payload,
    proposal_changed_idempotency_key,
    proposal_changed_payload,
)
from tenderos_backend.domain.services import (
    graph_service,
    reanalysis_service,
    redteam_checks,
    redteam_service,
)
from tenderos_backend.domain.services.compliance_service import (
    RequirementNotFoundError,
    evaluate_compliance_for_requirement,
)
from tenderos_backend.domain.services.proposal_service import reground_claim

logger = logging.getLogger(__name__)


def _build_llm_client(organization_id: uuid.UUID) -> LLMClient:
    # Fresh client per job invocation, same as verification.py's and every
    # other worker job's identical helper - see requirement_extraction.py's
    # own docstring for why this is a function, not a module-level
    # singleton (test overridability). B17: delegates to agents/llm/
    # factory.py::build_llm_client, the real gemini-vs-fake decision.
    return build_llm_client(organization_id=organization_id)


def _affected_ids(rows: list[dict]) -> tuple[set[uuid.UUID], set[uuid.UUID]]:
    """Splits graph_service.preview_impact's own result rows into the two id
    sets this job acts on. Reuses preview_impact itself (not a second query)
    so the blast-radius list a reviewer saw in the impact-preview screen and
    the one this job actually reevaluates are the same query, not two that
    could silently diverge. Requirement/ProposalClaim nodes carry their real
    Postgres id as a plain "id" property (graph_projection/cypher/nodes.py:
    27,63) - confirmed by reading the projection Cypher directly, not
    assumed from the trace-endpoint's own node_labels convention, which is
    a different property naming question (KNOWN_LIMITATIONS.md's B10 entry).
    Role/Compliance/ProposalSection rows preview_impact can also return are
    not this job's concern - only Requirement (feeds compliance
    reevaluation) and ProposalClaim (feeds reground_claim) are.
    """
    requirement_ids: set[uuid.UUID] = set()
    claim_ids: set[uuid.UUID] = set()
    for row in rows:
        labels = row.get("labels") or []
        affected = row.get("affected") or {}
        node_id = affected.get("id")
        if node_id is None:
            continue
        try:
            parsed_id = uuid.UUID(str(node_id))
        except (ValueError, AttributeError, TypeError):
            # A malformed id from the graph must not abort every OTHER
            # requirement/claim this job would otherwise reanalyze - same
            # posture as the per-item try/except below, just one step
            # earlier (CodeRabbit review).
            logger.warning("reanalysis: unparseable affected node id %r", node_id)
            continue
        if "Requirement" in labels:
            requirement_ids.add(parsed_id)
        elif "ProposalClaim" in labels:
            claim_ids.add(parsed_id)
    return requirement_ids, claim_ids


async def reanalyze_knowledge_selection_change(
    tender_id: str, knowledge_item_id: str, state_version: int
) -> None:
    """Enqueued on KnowledgeSelectionChanged (outbox_dispatcher.py's routing
    table) - the targeted re-evaluation set_knowledge_selection's own
    docstring has named as out of scope since B6, now built.

    Sequence: (1) reproject the graph at the selection change's own
    state_version - graph_service.project_tender, the same service function
    both the manual POST .../graph/project route and the LangGraph
    project_graph node already call, not a new capability; (2) run the same
    preview_impact query the impact-preview screen already used to get the
    real, current blast radius; (3) for each affected requirement, re-run
    evaluate_compliance_for_requirement - persist_compliance_decision
    (already built, B7/pre-B12) is what actually "reopens" a compliance
    task, by correctly clearing a stale human_approved when the reevaluated
    status differs, so nothing here has to reimplement that; (4) for each
    affected claim, reground_claim (proposal_service.py, pinned separately)
    re-derives current evidence validity and rewrites grounding_status only
    if it changed; (5) re-project (state_version can have moved during step
    3) and run redteam_checks.check_graph_contradictions, persisting any
    drafts - see the dedicated comment at that call site for the full
    reasoning, including why this must never call auto_retire_undetected_
    findings. Each requirement/claim result gets its own ComplianceChanged/
    ProposalChanged outbox event, keyed by state_version so a genuine retry
    of this same job is idempotent and two different selection changes never
    collide on the same key.

    Step (5)'s own reason for existing (B16): compliance evidence retrieval
    was never gated by tender_knowledge_selections (compliance_service.py's
    own B7 comment - a build-sequencing decision made before this table
    existed, not a permanent statement that compliance should ignore
    selection forever). That means step (3) can re-run after a deselection
    and correctly find NO status change - the evidence a decision relies on
    doesn't disappear just because its USED_IN edge flipped to
    selected=false - so a deselection can never make step (3) alone
    "reopen" anything. D6 (Build Guide) already anticipates this exact
    state and requires a detector for it (deselected_fact_in_use,
    KNOWN_LIMITATIONS.md's USED_IN entry has the full investigation) - the
    detector existed and was correct, it just only ever ran during a full
    run_red_team pass, which nothing calls automatically on a selection
    change. Without step (5), the state D6 requires being able to detect
    could sit invisible for an arbitrarily long time between red-team
    passes. With it, this job now produces a visible result for a
    deselection that doesn't change any compliance status, instead of
    silently concluding "nothing changed."

    One asymmetry worth naming rather than silently accepting: reground_claim's
    own write and its ProposalChanged event share one transaction (atomic by
    construction, same pattern as every other outbox write in this codebase).
    evaluate_compliance_for_requirement commits its own decision internally
    (a full, self-contained pipeline, not a shared-uow helper) before this
    function ever sees the result - its ComplianceChanged event is therefore
    NOT atomic with the compliance write it describes. A crash in that
    narrow window leaves a correct compliance decision with no matching
    event. Not fixed here: closing it means threading an outbox-write hook
    through persist_compliance_decision's own internal UnitOfWork, a real
    change to already-tested B7 core code for an event that is a progress/
    audit signal, not something this block's own stop-gate depends on
    (compliance_entries.human_approved is what the stop-gate actually
    checks, and that write is already correct and atomic on its own).
    """
    tid = uuid.UUID(tender_id)
    kid = uuid.UUID(knowledge_item_id)

    # Plan item 18 (decision 0036): the outbox delivers this change at least
    # once, and every step below repeats on a second delivery (paid
    # compliance calls, the state_version bump, the findings). Claim the
    # change first, in its own committed transaction; a delivery that gets
    # no claim does nothing.
    #
    # Plan item 124: a job that cannot finish ends its claim failed, for
    # good. Nothing delivers a dispatched event again, so a claim left
    # running was never taken over: it stayed running. _run_under_claim
    # ends it at each of its exits, with one of four fixed codes (PR 56).
    claim_token = await reanalysis_service.claim_reanalysis(tid, kid, state_version)
    if claim_token is None:
        logger.info(
            "reanalysis skipped: tender=%s knowledge_item=%s state_version=%s already "
            "claimed by another delivery",
            tid,
            kid,
            state_version,
        )
        return
    # PR 29 (Q1 b): this job's LLM calls are recorded under its claim, so
    # cost per reanalysis is reportable. Looked up after a successful claim:
    # the row exists and is this delivery's.
    reanalysis_claim_id = await reanalysis_service.claim_id(tid, kid, state_version)
    # PR 30: from here the job's lines name its claim. RQ runs this
    # coroutine in its own event loop task, so the binding ends with it.
    bind_log_context(reanalysis_claim_id=reanalysis_claim_id)

    await _run_under_claim(tid, kid, state_version, FIRST_ATTEMPT, claim_token, reanalysis_claim_id)


# How a reanalysis under a claim ended, for its caller (PR 56). The two
# failures are the claim's own stored codes.
APPLIED = "applied"
NOTHING_TO_APPLY = "nothing_to_apply"


async def _run_under_claim(
    tid: uuid.UUID,
    kid: uuid.UUID,
    state_version: int,
    attempt: int,
    claim_token: uuid.UUID,
    reanalysis_claim_id: uuid.UUID | None,
) -> str:
    """Run the reanalysis under a claim the caller holds, and end the claim:
    the one body of a first delivery (attempt 1) and a re-run (PR 56).

    The claim ends at one of four exits, each of which knows its own case
    and writes one of the four fixed codes (reanalysis_claim.
    REANALYSIS_FAILURE_CODES; the table's check refuses anything else):

    - completed: every affected requirement and claim was worked out again.
      Returns APPLIED.
    - EVALUATION_FAILED (PR 56, D7): the loops finished everything they
      could, and at least one compliance evaluation or regrounding failed.
      Until PR 56 this claim completed, so a reanalysis in which every call
      was rate limited left no trace in readiness, and a re-run during an
      outage would have "succeeded" and removed the blocker with nothing
      applied. Each failure is already logged with its traceback where it
      happened. Returns the code; the job itself ends normally, as for
      GRAPH_STALE.
    - GRAPH_STALE: the graph moved on before every impact preview (a moving
      bid, not a bug). Returns the code.
    - INTERNAL_ERROR: any other exception. Its class name goes to the log
      line here, never into the row, and the exception is raised again, so
      RQ files the job as failed with its traceback.

    A person applies a failed change again (the re-run); nothing retries by
    itself. What no code here sees (a lost worker, a timeout outside this
    code) the dispatcher's reaper ends as WORKER_LOST."""
    try:
        failures = await _reanalyze(tid, kid, state_version, reanalysis_claim_id, attempt)
    except _GraphKeptMovingError as moved:
        logger.warning(
            "reanalysis failed: tender=%s knowledge_item=%s state_version=%s attempt=%s: the "
            "graph moved on before each of %d impact previews (last: state version %s, "
            "projected %s, reason %s); claim ended as %s. Readiness's reanalysis_not_applied "
            "blocker says how to apply it again",
            tid,
            kid,
            state_version,
            attempt,
            moved.attempts,
            moved.stale.current_state_version,
            moved.stale.projected_state_version,
            moved.stale.reason,
            REANALYSIS_GRAPH_STALE,
        )
        await _fail_claim(claim_token, REANALYSIS_GRAPH_STALE)
        return REANALYSIS_GRAPH_STALE
    except Exception as exc:
        logger.error(
            "reanalysis failed: tender=%s knowledge_item=%s state_version=%s attempt=%s: %s; "
            "claim ended as %s",
            tid,
            kid,
            state_version,
            attempt,
            type(exc).__name__,
            REANALYSIS_INTERNAL_ERROR,
        )
        await _fail_claim(claim_token, REANALYSIS_INTERNAL_ERROR)
        raise
    if failures:
        logger.warning(
            "reanalysis failed: tender=%s knowledge_item=%s state_version=%s attempt=%s: %d "
            "evaluation(s) or regrounding(s) failed (each logged above); claim ended as %s. "
            "Readiness's reanalysis_not_applied blocker says how to apply it again",
            tid,
            kid,
            state_version,
            attempt,
            failures,
            REANALYSIS_EVALUATION_FAILED,
        )
        await _fail_claim(claim_token, REANALYSIS_EVALUATION_FAILED)
        return REANALYSIS_EVALUATION_FAILED
    if not await reanalysis_service.complete_reanalysis(claim_token):
        # The claim was taken over by another delivery, or the reaper ended
        # it, before this job finished.
        logger.warning(
            "reanalysis: claim for tender=%s knowledge_item=%s state_version=%s attempt=%s was "
            "ended or taken over before this job finished",
            tid,
            kid,
            state_version,
            attempt,
        )
    return APPLIED


async def rerun_reanalysis(
    tender_id: uuid.UUID, knowledge_item_id: uuid.UUID, operation_id: uuid.UUID
) -> str:
    """PR 56: apply a failed knowledge change again, for a reanalysis_rerun
    operation (jobs/operations.py). Returns how it ended: APPLIED,
    NOTHING_TO_APPLY, or the code the new attempt's claim ended failed with
    (GRAPH_STALE, EVALUATION_FAILED). An unexpected error is raised, after
    the claim is ended INTERNAL_ERROR.

    The work is the first delivery's own (_run_under_claim), under a new
    claim row: the failed claim's tender, item and state version, the next
    attempt, this operation's id (reanalysis_service.claim_rerun). As for
    every attempt, the state version is the change's identity, not what is
    read: the graph is projected at the bid's version now and the item's
    current impact is taken from it. The attempt's model calls are recorded
    under its claim, which names the operation.

    NOTHING_TO_APPLY: the item no longer has a failed change waiting (it
    was applied between the request and now), so nothing is claimed and
    nothing runs."""
    rerun = await reanalysis_service.claim_rerun(tender_id, knowledge_item_id, operation_id)
    if rerun is None:
        logger.info(
            "reanalysis re-run: tender=%s knowledge_item=%s has no failed change to apply "
            "again; nothing done",
            tender_id,
            knowledge_item_id,
        )
        return NOTHING_TO_APPLY
    bind_log_context(reanalysis_claim_id=rerun.claim_id)
    return await _run_under_claim(
        tender_id,
        knowledge_item_id,
        rerun.state_version,
        rerun.attempt,
        rerun.claim_token,
        rerun.claim_id,
    )


class _GraphKeptMovingError(Exception):
    """Every attempt's impact preview found the graph stale again."""

    def __init__(self, stale: graph_service.GraphStaleError, attempts: int) -> None:
        super().__init__(str(stale))
        self.stale = stale
        self.attempts = attempts


async def _fail_claim(claim_token: uuid.UUID, error_code: str) -> None:
    """End this job's claim failed. A failure to write it is logged and
    swallowed, so the job's own error is the one raised; the reaper ends
    the claim instead (RQ's rule, or the lease)."""
    try:
        if not await reanalysis_service.fail_reanalysis(claim_token, error_code):
            logger.warning(
                "reanalysis: claim not ended as %s: it was taken over or already ended",
                error_code,
            )
    except Exception:
        logger.exception(
            "reanalysis: could not end the claim as %s; the reaper will end it", error_code
        )


async def _project_and_preview(tid: uuid.UUID, kid: uuid.UUID) -> list[dict]:
    """Project the graph, then read this item's blast radius from it.

    Plan item 124 (user decision Q1): when the bid's state version moved
    between the projection and the preview (a person's next change, or an
    operation's write, read on the preview's freshness check), project
    again and preview again, after the waits in
    reanalysis_service.STALE_PREVIEW_WAITS_SECONDS, sized to outlast a
    burst of changes. Right to do: a projection at a later version holds
    this change too, so the preview is this item's current blast radius,
    which is what the steps below act on; the screen's own preview does the
    same, once. Either reason (stale, or damaged: the graph without its
    completion marker) is the same remedy. After the last attempt,
    _GraphKeptMovingError."""
    waits = reanalysis_service.STALE_PREVIEW_WAITS_SECONDS
    attempts = len(waits) + 1
    for attempt in range(1, attempts + 1):
        await graph_service.project_tender(tid)
        try:
            return await graph_service.preview_impact(tid, kid)
        except graph_service.GraphStaleError as stale:
            if attempt == attempts:
                raise _GraphKeptMovingError(stale, attempts) from stale
            wait = waits[attempt - 1]
            logger.info(
                "reanalysis: the graph moved on before the impact preview (state version %s, "
                "projected %s, reason %s); attempt %d of %d, projecting again in %.0f s",
                stale.current_state_version,
                stale.projected_state_version,
                stale.reason,
                attempt,
                attempts,
                wait,
            )
            await asyncio.sleep(wait)
    raise AssertionError("unreachable: the last attempt returns or raises")


async def _reanalyze(
    tid: uuid.UUID,
    kid: uuid.UUID,
    state_version: int,
    reanalysis_claim_id: uuid.UUID | None,
    attempt: int = FIRST_ATTEMPT,
) -> int:
    """Steps (1) to (5) of reanalyze_knowledge_selection_change's docstring,
    run under its claim. Returns how many compliance evaluations and
    regroundings failed (PR 56, D7): each is logged and the loops go on, so
    one failure does not stop the others, and the caller ends the claim
    failed when the count is not zero. The graph-check step keeps its own
    tolerance and is not counted.

    A requirement that no longer exists (merged away while this ran) is not
    a failure and is not counted: it is skipped with one info line. A
    proposal claim gets no such branch because none can vanish: nothing
    deletes a proposal_claims row (ProposalRepository has no delete, and a
    re-draft reuses a claim or adds one), so reground_claim's
    ProposalClaimNotFoundError here would be a graph node with no row, which
    is a failure and is counted.

    PR 56: the two events are written insert-if-absent, and a re-run's keys
    carry its attempt. A delivery that takes over a lapsed claim repeats its
    own keys; with a plain insert that repeat was an IntegrityError, which
    rolled back the regrounding it shares a transaction with and would now
    count as a failed evaluation although every evaluation worked."""
    failures = 0
    rows = await _project_and_preview(tid, kid)
    requirement_ids, claim_ids = _affected_ids(rows)

    # PR 35: the client's cache entries are the tender's organization's.
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tid)
    if tender is None:
        raise ValueError(f"Tender {tid} not found")
    client = _build_llm_client(tender.organization_id)
    for requirement_id in requirement_ids:
        # The outbox write is INSIDE this same try/except, not after it
        # (CodeRabbit review) - the claims loop below already had this
        # shape right; this loop didn't, and a failed uow.outbox.create/
        # commit() would otherwise abort every REMAINING requirement, not
        # just this one, the identical "one sibling diverges from the
        # other" shape this project has hit repeatedly.
        try:
            entry = await evaluate_compliance_for_requirement(
                client,
                settings.reasoning_model,
                requirement_id,
                reanalysis_claim_id=reanalysis_claim_id,
            )
            async with UnitOfWork() as uow:
                await uow.outbox.create_if_absent(
                    aggregate_type=AGGREGATE_COMPLIANCE_ENTRY,
                    aggregate_id=entry.id,
                    event_type=EVENT_COMPLIANCE_CHANGED,
                    payload=compliance_changed_payload(entry.id, requirement_id, tid, entry.status),
                    idempotency_key=compliance_changed_idempotency_key(
                        requirement_id, state_version, attempt
                    ),
                )
                await uow.commit()
        except RequirementNotFoundError:
            # It was deleted after the impact preview named it. Today only a
            # merge deletes a requirement (a split keeps the original's id);
            # the line below is worded as the run's compliance step words
            # it. Plan item 126's rule, which that step and the check's
            # REQUIREMENT_GONE follow: it is out of the bid, so nothing was
            # there to evaluate and nothing failed. Not counted. Its
            # survivor is the merge's to reopen (plan item 127), and the
            # graph check below runs on the bid as it is by then. Only this
            # error: every other one is counted below.
            logger.info(
                "reanalysis: requirement %s no longer exists (merged into another requirement); "
                "evaluation skipped (tender=%s, knowledge_item=%s)",
                requirement_id,
                tid,
                kid,
            )
            continue
        except Exception:
            # One requirement's reevaluation (or its own outbox write)
            # failing should not block reanalysis of the other affected
            # requirements or claims - same posture requirement_
            # extraction_node's own mandatory-verification loop already
            # takes. Counted (D7): the claim then ends EVALUATION_FAILED.
            failures += 1
            logger.exception(
                "reanalysis: compliance evaluation failed for requirement %s "
                "(tender=%s, knowledge_item=%s)",
                requirement_id,
                tid,
                kid,
            )
            continue

    for claim_id in claim_ids:
        try:
            async with UnitOfWork() as uow:
                result = await reground_claim(uow, claim_id)
                await uow.outbox.create_if_absent(
                    aggregate_type=AGGREGATE_PROPOSAL_CLAIM,
                    aggregate_id=claim_id,
                    event_type=EVENT_PROPOSAL_CHANGED,
                    payload=proposal_changed_payload(
                        claim_id, tid, result.status, result.evidence_link_ids_considered
                    ),
                    idempotency_key=proposal_changed_idempotency_key(
                        claim_id, state_version, attempt
                    ),
                )
                await uow.commit()
        except Exception:
            failures += 1
            logger.exception(
                "reanalysis: regrounding failed for claim %s (tender=%s, knowledge_item=%s)",
                claim_id,
                tid,
                kid,
            )
            continue

    # D6's own required detector for exactly this job's own blind spot -
    # see the docstring's step (5) paragraph for the full reasoning.
    # Deliberately NOT calling uow.redteam.auto_retire_undetected_findings:
    # that method's own docstring says retirement is only safe because
    # run_red_team's check list covers a tender's ENTIRE current state
    # every pass - this job only ever checks the 4 graph-contradiction
    # categories, never the other 3 (missing mandatory requirement,
    # unsupported claim, submission checklist, commercial findings), so
    # retiring based on this job's own narrower fingerprint set would
    # wrongly resolve open findings this job never looked at.
    #
    # Re-project before checking, not reuse step (1)'s own projection -
    # found by running this against a real graph, not assumed: persist_
    # compliance_decision (step 3, already a known unconditional bump -
    # KNOWN_LIMITATIONS.md's own "Compliance's state_version bump is
    # unconditional" entry) can bump tenders.state_version between step
    # (1)'s projection and here, and find_contradictions calls check_
    # freshness first - a real reevaluation would otherwise make this
    # step's own detector see its own job's projection as stale and
    # silently return nothing (check_graph_contradictions swallows
    # GraphStaleError by design, matching how run_red_team tolerates a
    # graph that's stale for reasons outside its control - but here the
    # staleness would be self-inflicted, one step earlier in the SAME
    # job, which is a different situation and worth the extra
    # projection). This also happens to be the more correct read of "is
    # the fact still in use": AFTER reevaluation, not a pre-reevaluation
    # snapshot.
    await graph_service.project_tender(tid)
    checked = await redteam_checks.check_graph_contradictions(tid)
    if checked is None:
        # Plan item 86: the graph moved on again after the re-projection
        # above; this job never retires, so there is nothing to protect,
        # only nothing found to add.
        logger.warning(
            "reanalysis: graph checks skipped for tender=%s (the graph is stale again)", tid
        )
    contradiction_drafts = checked or []
    for draft in contradiction_drafts:
        try:
            async with UnitOfWork() as uow:
                await redteam_service.persist_finding_draft(uow, tid, draft)
                await uow.commit()
        except Exception:
            logger.exception(
                "reanalysis: persisting graph-contradiction finding failed "
                "(category=%s, tender=%s, knowledge_item=%s)",
                draft.finding_category,
                tid,
                kid,
            )
            continue

    logger.info(
        "reanalysis ran: tender=%s knowledge_item=%s state_version=%s attempt=%s "
        "requirements=%d claims=%d contradictions=%d failed=%d",
        tid,
        kid,
        state_version,
        attempt,
        len(requirement_ids),
        len(claim_ids),
        len(contradiction_drafts),
        failures,
    )
    return failures
