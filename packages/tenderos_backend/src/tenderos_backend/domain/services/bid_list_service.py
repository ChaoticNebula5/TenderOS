"""The bid list Home polls, and the bid page's same item (PR 51, item 66's
B3, decision 0147).

One builder, bid_summaries, serves GET /organizations/{org_id}/tenders and
GET /tenders/{tender_id}, so the two never disagree about a bid's phase,
its open review or how its last run ended. It loads every bid's data in a
fixed number of statements, whatever the number of bids (Home polls it;
tests/route/test_bid_list_query_count.py pins it):

1. the bids (the caller passes them in: tender_service lists or gets them);
2. each bid's latest run;
3. those runs' gates, without their targets;
4. those runs' extraction tasks and failed tasks;
5. each bid's documents by parse status;
6. the organization's members who may decide each gate type (one query,
   only when some bid has an open review);
7. the answers closed to the caller, of the bids whose compliance review is
   open (one query, only when there is such a bid).

Names are added by the API in one more query (tenderos_api.user_names).
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field

from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.user import User
from tenderos_backend.db.models.workflow import WorkflowRun
from tenderos_backend.db.repositories.workflow import (
    REQUIREMENT_EXTRACTION_TASK,
    GateBrief,
    TaskBrief,
)
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.bid_progress import (
    RunOutcome,
    bid_phase,
    run_outcome,
    sign_off_sent_back,
)
from tenderos_backend.domain.services import gate_service, tender_service
from tenderos_backend.domain.services.closed_answers import closed_that_need_a_person
from tenderos_backend.orchestration.gates import SEND_BACK_GATE_TYPES


@dataclass(frozen=True)
class DocumentCounts:
    total: int = 0
    parsed: int = 0
    failed: int = 0


@dataclass(frozen=True)
class OpenGate:
    """The latest run's pending review, while the run waits for a person."""

    gate: GateBrief
    deciders: list[tuple[User, Role]]
    can_decide: bool
    # A compliance review's: how many answers need a person and are closed to
    # the caller, now. The gate's own summary is from when it opened and is
    # everybody's. None for any other review.
    closed_needs_judgement_count: int | None = None


@dataclass(frozen=True)
class BidSummary:
    tender: Tender
    phase: int
    documents: DocumentCounts
    run: WorkflowRun | None = None
    # The run's requirement-extraction task, for its progress.
    extraction: TaskBrief | None = None
    open_gate: OpenGate | None = None
    outcome: RunOutcome | None = None
    user_ids: list[uuid.UUID] = field(default_factory=list)
    # PR 59 (B10): how many times the run's reviews have been sent back, its
    # review gates in changes_requested, counted from the gates already
    # loaded (no further statement). PR 60 (D10): a sign-off's Request
    # changes is one now, as it counts toward the run's limit.
    send_back_count: int = 0


def _latest_failed(tasks: Sequence[TaskBrief]) -> TaskBrief | None:
    failed = [task for task in tasks if task.status == "failed"]
    return max(failed, key=lambda t: (t.completed_at or t.created_at, t.id), default=None)


def _document_counts(by_status: dict[str, int] | None) -> DocumentCounts:
    by_status = by_status or {}
    return DocumentCounts(
        total=sum(by_status.values()),
        parsed=by_status.get("parsed", 0),
        failed=by_status.get("failed", 0),
    )


async def bid_summaries(
    tenders: Sequence[Tender],
    organization_id: uuid.UUID,
    caller_role: Role | str | None,
    access: TextAccess,
) -> list[BidSummary]:
    """Each bid with its phase, latest run, open review and outcome, in the
    order given. `access` is the caller's, for the one count that is their
    own (OpenGate)."""
    if not tenders:
        return []
    tender_ids = [tender.id for tender in tenders]
    async with UnitOfWork() as uow:
        runs = await uow.workflow.latest_runs_for_tenders(tender_ids)
        run_ids = [run.id for run in runs.values()]
        gates = await uow.workflow.gate_briefs_for_runs(run_ids)
        tasks = await uow.workflow.task_briefs_for_runs(run_ids)
        counts = await uow.documents.parse_counts_for_tenders(tender_ids)

        gates_by_run: dict[uuid.UUID, list[GateBrief]] = {}
        for brief in gates:
            gates_by_run.setdefault(brief.workflow_run_id, []).append(brief)
        tasks_by_run: dict[uuid.UUID, list[TaskBrief]] = {}
        for task in tasks:
            tasks_by_run.setdefault(task.workflow_run_id, []).append(task)

        # The pending review of each run that waits for a person. A run that
        # ended keeps no open review (a cancel closes it; nothing else ends a
        # waiting run with one pending), and a resumed run reads "running"
        # while its gate is already decided.
        open_gates: dict[uuid.UUID, GateBrief] = {}
        for latest in runs.values():
            if latest.status != "waiting_for_human":
                continue
            pending = [g for g in gates_by_run.get(latest.id, []) if g.status == "pending"]
            if pending:
                open_gates[latest.id] = pending[-1]
        deciders = (
            await gate_service.deciders_by_gate_type(uow, organization_id) if open_gates else {}
        )
        closed = await closed_that_need_a_person(
            uow,
            [
                run.tender_id
                for run in runs.values()
                if run.id in open_gates and open_gates[run.id].gate_type == "compliance_review"
            ],
            access=access,
        )

    summaries = []
    for tender in tenders:
        run = runs.get(tender.id)
        documents = _document_counts(counts.get(tender.id))
        user_ids = [tender.created_by] if tender.created_by else []
        if run is None:
            summaries.append(
                BidSummary(
                    tender=tender,
                    phase=bid_phase(None, 0, None, None),
                    documents=documents,
                    user_ids=user_ids,
                )
            )
            continue
        run_gates = gates_by_run.get(run.id, [])
        run_tasks = tasks_by_run.get(run.id, [])
        failed_task = _latest_failed(run_tasks)
        outcome = run_outcome(
            run_status=run.status,
            step=run.step,
            revision_count=run.revision_count,
            run_error_code=run.error_code,
            gates=run_gates,
            failed_task_error_code=failed_task.error_code if failed_task else None,
        )
        open_gate = None
        gate = open_gates.get(run.id)
        if gate is not None:
            open_gate = OpenGate(
                gate=gate,
                deciders=deciders[gate.gate_type],
                can_decide=gate_service.can_decide(caller_role, gate),
                closed_needs_judgement_count=closed.get(tender.id),
            )
        if outcome is not None and outcome.decided_by is not None:
            user_ids.append(outcome.decided_by)
        # PR 60 (D19): an active run (no outcome) with any sign-off sent back
        # is in a sign-off redo (sign_off_sent_back, which run_outcome reads
        # too for a failed run's wording). An active run after a sign-off
        # send-back is either in its redo or waiting at its reopened
        # sign-off, whose step, awaiting_final_approval, reads 3 with or
        # without the flag, so nothing here depends on the gates' order.
        in_sign_off_redo = outcome is None and sign_off_sent_back(run_gates)
        summaries.append(
            BidSummary(
                tender=tender,
                phase=bid_phase(
                    run.step,
                    run.revision_count,
                    run_gates[-1].gate_type if run_gates else None,
                    outcome.kind if outcome else None,
                    in_sign_off_redo=in_sign_off_redo,
                ),
                documents=documents,
                run=run,
                extraction=next(
                    (t for t in run_tasks if t.task_type == REQUIREMENT_EXTRACTION_TASK), None
                ),
                open_gate=open_gate,
                outcome=outcome,
                user_ids=user_ids,
                send_back_count=sum(
                    1
                    for g in run_gates
                    if g.status == "changes_requested" and g.gate_type in SEND_BACK_GATE_TYPES
                ),
            )
        )
    return summaries


async def list_bids(
    organization_id: uuid.UUID, state: str, caller_role: Role | str | None, access: TextAccess
) -> list[BidSummary]:
    """The organization's bids in `state` (open, closed or all), closest
    due first (TenderRepository.list_for_organization)."""
    tenders = await tender_service.list_tenders(organization_id, state)
    return await bid_summaries(tenders, organization_id, caller_role, access)


async def get_bid(
    tender_id: uuid.UUID, caller_role: Role | str | None, access: TextAccess
) -> BidSummary | None:
    """One bid, built exactly as the list builds it."""
    tender = await tender_service.get_tender(tender_id)
    if tender is None:
        return None
    [summary] = await bid_summaries([tender], tender.organization_id, caller_role, access)
    return summary
