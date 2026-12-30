"""Manual analysis (PR 56): a person asks for one requirement's compliance to
be checked again, for a failed knowledge change to be applied again, or for
one requirement to be checked against its page again.

All three run as async operations (operation_service; kinds compliance_check,
reanalysis_rerun and requirement_check, each with a target). This module is
the request side: it decides whether an operation may be created, creates it
with its history row, and reads a bid's reanalysis claims for the screen that
offers the re-run. The work itself is the worker's (jobs/operations.py).

A request is answered in this order:

1. No such requirement or claim: not found.
2. The target already has an active operation of the kind: that operation
   is returned (created False) and nothing below is read. A second click
   follows the first one's work, whatever has changed since.
3. The refusals, each a domain error the route turns into its status and
   code. Nothing is stored before them, so a refused request leaves no
   operation, no history row and no idempotency record.
4. The operation is created (operation_service), with one history row in the
   same transaction.

The refusals save a wasted or unwanted model call. They are not what keeps
the result correct: the compliance write's own locks do that
(compliance_service.persist_compliance_decision), so a request that slips
past one of them in a race is still judged rightly when it writes. The two
checks read theirs under the bid's row lock all the same (_bid_for_check),
because a closed bid is one of them. A re-run of a failed knowledge change
is not refused on a closed bid.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

from tenderos_backend.core.config import settings
from tenderos_backend.db.models.async_operation import TARGETED_OPERATION_KINDS, AsyncOperation
from tenderos_backend.db.models.reanalysis_claim import ReanalysisClaim
from tenderos_backend.db.models.tender import CLOSED_TENDER_STATUSES
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import operation_service
from tenderos_backend.domain.services.operation_service import OperationRequest

COMPLIANCE_CHECK = "compliance_check"
REANALYSIS_RERUN = "reanalysis_rerun"
REQUIREMENT_CHECK = "requirement_check"

# The run's step that answers every live requirement itself, by its task
# type (orchestration/supervisor.py), and the cost check's gate type
# (orchestration/gates.py).
_COMPLIANCE_TASK_TYPE = "compliance_analysis"
_COST_GATE_TYPE = "cost_budget"

# The daily cap's window (settings.manual_analysis_daily_limit).
_LIMIT_WINDOW = timedelta(hours=24)

# Why a claim cannot be re-run (ReanalysisNotRerunnableError.reason).
NOT_FAILED = "not_failed"
ALREADY_APPLIED = "already_applied"
SUPERSEDED = "superseded"
ITEM_GONE = "item_gone"


class RequirementNotFoundError(Exception):
    pass


class ReanalysisClaimNotFoundError(Exception):
    pass


class RequirementSetAsideError(Exception):
    """The requirement is set aside: the run's compliance step skips it too,
    and nothing reads its answer until it is restored."""


class BidClosedError(Exception):
    """The bid is closed (CLOSED_TENDER_STATUSES), so neither a requirement
    of it nor that requirement's compliance is checked again. `status` is
    the one it holds."""

    def __init__(self, status: str) -> None:
        super().__init__(status)
        self.status = status


class ComplianceStepRunningError(Exception):
    """The bid's active run is in its compliance step, which is answering
    every live requirement itself: a check now would be a second paid call
    racing the first (two identical calls in flight both miss the cache)."""


class CostCheckPendingError(Exception):
    """The bid's run is waiting at a cost check: the organization has said
    to stop and ask before spending more on this bid, and the roles that may
    start a check are wider than those that may approve the budget."""


class ManualAnalysisLimitReachedError(Exception):
    """The bid has had settings.manual_analysis_daily_limit manual analysis
    operations created in the last 24 hours."""

    def __init__(self, limit: int) -> None:
        super().__init__(f"{limit} manual analysis operations in 24 hours")
        self.limit = limit


class ReanalysisNotRerunnableError(Exception):
    """The claim named is not its knowledge item's blocking claim, or the
    item is gone. `reason` is one of NOT_FAILED, ALREADY_APPLIED, SUPERSEDED,
    ITEM_GONE."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


async def _refuse_unless_bid_can_take_one(
    uow: UnitOfWork, tender_id: uuid.UUID, *, answers_compliance: bool = True
) -> None:
    """The three refusals about the bid, in the order the API lists them.
    Read from the bid's active run only: a task is running, and a gate is
    pending, only while its run is active (a run that ends closes both).

    `answers_compliance` is false for a requirement check: the run's
    compliance step does not do that work, so the two do not race."""
    run = await uow.workflow.get_active_run_for_tender(tender_id)
    if run is not None:
        tasks = await uow.workflow.list_tasks(run.id) if answers_compliance else []
        # The compliance step's own task, and only while it is running: a
        # run waiting at the compliance review, drafting or at the final
        # check is the main time a person checks one requirement.
        if any(
            task.task_type == _COMPLIANCE_TASK_TYPE and task.status == "running" for task in tasks
        ):
            raise ComplianceStepRunningError()
        gates = await uow.gates.list_for_run(run.id)
        if any(gate.gate_type == _COST_GATE_TYPE and gate.status == "pending" for gate in gates):
            raise CostCheckPendingError()
    limit = settings.manual_analysis_daily_limit
    created = await uow.operations.count_created_since(
        tender_id, TARGETED_OPERATION_KINDS, _LIMIT_WINDOW
    )
    if created >= limit:
        raise ManualAnalysisLimitReachedError(limit)


async def _bid_for_check(
    uow: UnitOfWork, kind: str, requirement_id: uuid.UUID, *, answers_compliance: bool = True
) -> tuple[uuid.UUID, AsyncOperation | None]:
    """The requirement's bid, its row locked until this transaction ends, and
    the requirement's active check of this kind. With no active one, every
    refusal has been read and a new check may be stored.

    The lock is held from before the first refusal is read until the caller
    has stored its operation, as starting a run does (workflow_service.
    create_workflow_run). So a bid is not closed between the check of its
    status and the operation, and a second request waits here and is then
    answered with the first one's operation: it reaches no refusal, the
    daily cap included.

    The requirement is read again under the lock. Setting one aside bumps
    the bid's version, which takes the same lock, so a set aside is either
    seen here or comes after the operation. Its row is not locked: a review
    locks the requirement and then the bid, and this holds the bid."""
    requirement = await uow.requirements.get(requirement_id)
    if requirement is None:
        raise RequirementNotFoundError()
    # A requirement's bid never changes, so it is read before the lock.
    tender_id = requirement.tender_id
    tender = await uow.tenders.get_for_update(tender_id)
    if tender is None:
        raise RequirementNotFoundError()
    uow.session.expire(requirement)
    requirement = await uow.requirements.get(requirement_id)
    if requirement is None:
        raise RequirementNotFoundError()
    active = await uow.operations.get_active(tender_id, kind, requirement_id)
    if active is not None:
        return tender_id, active
    if requirement.rejected_at is not None:
        raise RequirementSetAsideError()
    if tender.status in CLOSED_TENDER_STATUSES:
        raise BidClosedError(tender.status)
    await _refuse_unless_bid_can_take_one(uow, tender_id, answers_compliance=answers_compliance)
    return tender_id, None


async def request_compliance_check(
    requirement_id: uuid.UUID, organization_id: uuid.UUID, requested_by: uuid.UUID
) -> OperationRequest:
    """Ask for this requirement's compliance to be checked again (also the
    first check of a requirement that has no answer yet). Returns the
    operation to follow: a new one, or the requirement's active one. One
    transaction, under the bid's row lock (_bid_for_check).

    Raises RequirementNotFoundError, RequirementSetAsideError,
    BidClosedError, ComplianceStepRunningError, CostCheckPendingError or
    ManualAnalysisLimitReachedError, having stored nothing."""
    async with UnitOfWork() as uow:
        tender_id, active = await _bid_for_check(uow, COMPLIANCE_CHECK, requirement_id)
        if active is not None:
            return OperationRequest(operation=active, created=False)
        request = await operation_service.request_operation_in(
            uow,
            organization_id,
            tender_id,
            COMPLIANCE_CHECK,
            requested_by,
            target_id=requirement_id,
        )
        if request.created:
            # The person's request, beside the operation it created: a request
            # answered with the active operation writes none, so a double
            # click shows once. What the check then changed has its own rows
            # (an approval cleared, written by the write).
            await uow.audit.create(
                organization_id=organization_id,
                actor_type="user",
                actor_id=str(requested_by),
                action="compliance_check_request",
                tender_id=tender_id,
                target_type="requirement",
                target_id=requirement_id,
                metadata={"operation_id": str(request.operation.id)},
            )
            await uow.commit()
        return request


async def request_requirement_check(
    requirement_id: uuid.UUID, organization_id: uuid.UUID, requested_by: uuid.UUID
) -> OperationRequest:
    """Ask for this requirement to be checked against its page again. Returns
    the operation to follow: a new one, or the requirement's active one. One
    transaction, under the bid's row lock (_bid_for_check).

    Not refused while the run's compliance step is running: that step does
    not do this work.

    Raises RequirementNotFoundError, RequirementSetAsideError,
    BidClosedError, CostCheckPendingError or ManualAnalysisLimitReachedError,
    having stored nothing."""
    async with UnitOfWork() as uow:
        tender_id, active = await _bid_for_check(
            uow, REQUIREMENT_CHECK, requirement_id, answers_compliance=False
        )
        if active is not None:
            return OperationRequest(operation=active, created=False)
        request = await operation_service.request_operation_in(
            uow,
            organization_id,
            tender_id,
            REQUIREMENT_CHECK,
            requested_by,
            target_id=requirement_id,
        )
        if request.created:
            # The person's request, beside the operation it created. What
            # the check found is on the requirement, never in this row.
            await uow.audit.create(
                organization_id=organization_id,
                actor_type="user",
                actor_id=str(requested_by),
                action="requirement_check_request",
                tender_id=tender_id,
                target_type="requirement",
                target_id=requirement_id,
                metadata={"operation_id": str(request.operation.id)},
            )
            await uow.commit()
        return request


async def _why_not_rerunnable(uow: UnitOfWork, claim: ReanalysisClaim) -> str | None:
    """Why this claim cannot be re-run, or None when it can: it must be its
    knowledge item's blocking claim (the item's last ended claim, by state
    version then attempt, and failed), with no re-run of it already under
    way, and the item must still exist."""
    if claim.status != "failed":
        return NOT_FAILED
    last = await uow.reanalysis_claims.last_ended(claim.tender_id, claim.knowledge_item_id)
    if last is None or last.status == "completed":
        # A later claim for the item completed: the blocker is gone.
        return ALREADY_APPLIED
    if last.id != claim.id:
        # A later attempt, or a later change of the item, failed: that one
        # is the claim to re-run.
        return SUPERSEDED
    if (claim.knowledge_item_id, claim.state_version, claim.attempt + 1) in (
        await uow.reanalysis_claims.running_reruns(claim.tender_id)
    ):
        # Its next attempt's row exists and has not ended, with no active
        # operation behind it (step 2 found none): a re-run's job that was
        # stopped at its timeout, whose claim reads running until its lease
        # lapses, about a minute. The re-run of this claim is, as far as
        # the rows say, still running.
        return NOT_FAILED
    if await uow.knowledge.get_knowledge_item(claim.knowledge_item_id) is None:
        return ITEM_GONE
    return None


async def request_reanalysis_rerun(
    reanalysis_claim_id: uuid.UUID, organization_id: uuid.UUID, requested_by: uuid.UUID
) -> OperationRequest:
    """Ask for the failed knowledge change this claim records to be applied
    again. The request names the claim the screen showed, so a screen that
    is out of date is refused; the operation's target is the knowledge item,
    so an item has one re-run at a time.

    Raises ReanalysisClaimNotFoundError, ReanalysisNotRerunnableError,
    ComplianceStepRunningError, CostCheckPendingError or
    ManualAnalysisLimitReachedError, having stored nothing."""
    async with UnitOfWork() as uow:
        claim = await uow.reanalysis_claims.get(reanalysis_claim_id)
        if claim is None:
            raise ReanalysisClaimNotFoundError()
        tender_id, knowledge_item_id = claim.tender_id, claim.knowledge_item_id
        active = await uow.operations.get_active(tender_id, REANALYSIS_RERUN, knowledge_item_id)
        if active is not None:
            return OperationRequest(operation=active, created=False)
        reason = await _why_not_rerunnable(uow, claim)
        if reason is not None:
            raise ReanalysisNotRerunnableError(reason)
        await _refuse_unless_bid_can_take_one(uow, tender_id)

    async def _history(uow: UnitOfWork, operation: AsyncOperation) -> None:
        # As for a check: what the person asked for. Whether it worked is
        # the new attempt's claim.
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(requested_by),
            action="reanalysis_rerun_request",
            tender_id=tender_id,
            target_type="knowledge_item",
            target_id=knowledge_item_id,
            metadata={
                "operation_id": str(operation.id),
                "reanalysis_claim_id": str(reanalysis_claim_id),
            },
        )

    return await operation_service.request_operation(
        organization_id,
        tender_id,
        REANALYSIS_RERUN,
        requested_by,
        target_id=knowledge_item_id,
        on_created=_history,
    )


# --- the claims read ---------------------------------------------------------


@dataclass(frozen=True)
class ClaimRow:
    """One attempt of one knowledge change on a bid, as the claims read
    serves it. Nothing of the claim's machinery: no token, no lease, no
    reaper's rule."""

    claim: ReanalysisClaim
    # None for an item that no longer exists.
    item_title: str | None
    # This row is its item's blocking claim: readiness's
    # reanalysis_not_applied blocker is about it.
    blocks_readiness: bool
    # A re-run of this row could be asked for now, the caller's role aside
    # (the route adds that): it blocks, its item exists, and no re-run of it
    # is running.
    rerunnable: bool
    # The item's active re-run operation, if any, on its blocking row.
    rerun_operation_id: uuid.UUID | None


@dataclass(frozen=True)
class ClaimPage:
    rows: list[ClaimRow]
    # (created_at, id) of the last row, when there may be more.
    next_before: tuple[datetime, uuid.UUID] | None


async def list_reanalysis_claims(
    tender_id: uuid.UUID, limit: int, before: tuple[datetime, uuid.UUID] | None = None
) -> ClaimPage:
    """The bid's reanalysis claims, one row per attempt, newest first.

    A fixed number of statements whatever the page holds: the claims, the
    blocking set, the running re-runs, the active re-run operations, the
    items' titles."""
    async with UnitOfWork() as uow:
        # One more than asked for, to know whether another page follows.
        claims = await uow.reanalysis_claims.list_for_tender(tender_id, limit + 1, before)
        more = len(claims) > limit
        claims = claims[:limit]
        blocking = {c.id for c in await uow.reanalysis_claims.blocking_claims(tender_id)}
        running = await uow.reanalysis_claims.running_reruns(tender_id)
        operations = {
            operation.target_id: operation.id
            for operation in await uow.operations.list_active(tender_id, REANALYSIS_RERUN)
        }
        items = await uow.knowledge.get_knowledge_items({c.knowledge_item_id for c in claims})
        titles = {item_id: item.title for item_id, item in items.items()}
    rows = []
    for claim in claims:
        blocks = claim.id in blocking
        rerun_running = (claim.knowledge_item_id, claim.state_version, claim.attempt + 1) in running
        rows.append(
            ClaimRow(
                claim=claim,
                item_title=titles.get(claim.knowledge_item_id),
                blocks_readiness=blocks,
                rerunnable=blocks and claim.knowledge_item_id in titles and not rerun_running,
                rerun_operation_id=operations.get(claim.knowledge_item_id) if blocks else None,
            )
        )
    last = claims[-1] if claims else None
    return ClaimPage(
        rows=rows,
        next_before=(last.created_at, last.id) if more and last is not None else None,
    )
