"""PR 63: claims grounded again after a compliance answer changes.

A stored claim's grounding (proposal_service._ground_persisted_claim) reads
a compliance answer in one way only: enforce_claim_grounding's position
check, for a factual claim of claim_type "compliance" that cites
requirements, looks up each cited requirement in
_compliance_status_by_requirement, which holds the bid's approved entries
whose requirement is not set aside. So the only compliance or requirement
writes that can move a stored claim's grounding are those that change:

- an entry's status, or whether it is approved;
- a requirement's scope (set aside, or restored), which takes its entry out
  of that map or puts it back;
- which requirement a claim's link and an entry name (a merge, a split).

Grounding does not read an entry's evidence list (a claim cites its own
links), a requirement's source mark, its text, category, mandatory flag or
verdict. If it ever reads one of them, the census below grows with it
(tests/unit/test_compliance_answer_changed_census.py pins it, and
tests/integration/test_compliance_answer_changed_writers.py runs each
writer).

The census: every write that changes one of the three, and only those,
calls note_compliance_answer_changed in its own transaction, right after it
bumps the bid. All eight already bump for exactly that change (plan item
95):

- W1 compliance_service.persist_compliance_decision (materially_changed):
  the run's compliance step, a send-back's rerun, the compliance_check
  operation and the reanalysis job all write through it;
- W2 compliance_service.approve_compliance_entry_in_uow (newly approved);
- W3 compliance_service.override_compliance_entry (status changed, or newly
  approved);
- W4 requirement_service.patch_requirement (set aside or restore changed, or
  a text edit cleared an approval; not a category, mandatory or verdict
  change alone);
- W5 requirement_service.merge_requirements;
- W6 requirement_service.split_requirement;
- W7 compliance_service.confirm_compliance_entries (newly approved, any
  number at once, in one call that names them all);
- W8 compliance_service.take_tenderos_answer (status changed, or newly
  approved).

What the call does: it writes a ComplianceAnswerChanged record and creates
or joins the bid's claim_regrounding operation, in the writer's transaction,
so the operation is queued exactly when the change commits. The sign-off
refuses while it is queued or running (CLAIMS_REGROUNDING), and readiness
blocks on one that failed (claims_not_regrounded).

The operation (run_claim_regrounding) grounds every current factual claim
of the bid citing a requirement again, one claim per transaction
(proposal_service.reground_claim: the claim, then the bid), and succeeds
only after a pass in which nothing else moved the bid. Every write grounding
reads bumps the bid, and so does a drafting that commits claims, so a pass
that finishes quiet grounded every such claim after the last such write.

Drafting is the one path that grounds new claims on answers read earlier:
a run reads them once when it begins, and a section written after a check
finished quiet would store a claim grounded on an older answer. It changes
no answer, so it is not in the census of writers. Instead each section's
persist (proposal_service.persist_section_and_claims) reads the answers
again after its bump, with the bid's row held, and requests this check
itself when they differ from those its new claims were grounded on. The
other requesters are the helper below, Check again
(request_claim_regrounding) and the follow-up at the cap.
"""

import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable

from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_PROPOSAL_CLAIM,
    AGGREGATE_TENDER,
    EVENT_COMPLIANCE_ANSWER_CHANGED,
    EVENT_PROPOSAL_CHANGED,
    claim_regrounding_changed_idempotency_key,
    compliance_answer_changed_idempotency_key,
    compliance_answer_changed_payload,
    proposal_changed_payload,
)
from tenderos_backend.domain.services import operation_service

logger = logging.getLogger(__name__)

CLAIM_REGROUNDING_KIND = "claim_regrounding"

# The history action of a person's Check again (domain/history.py shows it).
ACTION_CLAIM_REGROUNDING_REQUEST = "claim_regrounding_request"

# Why the write happened, recorded in the event's payload.
CAUSE_ANALYSIS = "analysis"
CAUSE_APPROVE = "approve"
CAUSE_OVERRIDE = "override"
CAUSE_SET_ASIDE = "set_aside"
CAUSE_RESTORE = "restore"
CAUSE_REQUIREMENT_EDIT = "requirement_edit"
CAUSE_MERGE = "merge"
CAUSE_SPLIT = "split"
CAUSE_CONFIRM_MANY = "confirm_many"
CAUSE_TAKE = "take"
CAUSES = (
    CAUSE_ANALYSIS,
    CAUSE_APPROVE,
    CAUSE_OVERRIDE,
    CAUSE_SET_ASIDE,
    CAUSE_RESTORE,
    CAUSE_REQUIREMENT_EDIT,
    CAUSE_MERGE,
    CAUSE_SPLIT,
    CAUSE_CONFIRM_MANY,
    CAUSE_TAKE,
)

# The cap on one operation's passes, and the waits between them. Design
# numbers, not measured. A pass is at most one short transaction per claim
# (27 claims on the largest development bid) and takes well under a second;
# a drafting on the bid bumps once per section, seconds apart (each
# section's model call sits between), so a quiet pass falls between two
# sections well inside six passes. On a bid that keeps moving for longer
# (continuous writes), the sixth pass ends this operation and leaves a
# follow-up queued in the same transaction (run_claim_regrounding), so the
# bid always has one active until a pass is quiet, the sign-off keeps
# refusing meanwhile, and ordinary activity never ends one failed. The
# waits sum to 15.5 s, inside the kind's 300 s job timeout.
PASS_WAITS_SECONDS: tuple[float, ...] = (0.5, 1.0, 2.0, 4.0, 8.0)
MAX_PASSES = len(PASS_WAITS_SECONDS) + 1

# How an operation's run ended, for its log line and the tests.
QUIET = "quiet"
CONTINUED = "continued"
CLAIM_LOST = "claim_lost"


class BumpRequiredError(RuntimeError):
    """note_compliance_answer_changed was called before its writer bumped
    the bid in this transaction. A bug in the writer, never a user's error:
    the operation must be created or joined after the bump (see the
    function)."""


class ClaimsRegroundingError(Exception):
    """The bid's claims are being grounded again after a compliance change
    (a claim_regrounding operation is queued or running): their statuses
    may be about to change, so the sign-off is refused, 409
    CLAIMS_REGROUNDING. Not a readiness judgement, and not waivable: the
    answer is to wait a moment and approve again."""


async def refuse_while_regrounding_in(uow: UnitOfWork, tender_id: uuid.UUID) -> None:
    """Raise ClaimsRegroundingError while the bid has an active
    claim_regrounding operation, as this transaction sees it. The sign-off
    calls it twice (routes/gates.py): before readiness is read, and inside
    record_decision's transaction (refuse_before_write)."""
    if await uow.operations.get_active(tender_id, CLAIM_REGROUNDING_KIND) is not None:
        raise ClaimsRegroundingError()


async def refuse_while_regrounding(tender_id: uuid.UUID) -> None:
    """refuse_while_regrounding_in in a transaction of its own: the
    sign-off's first check, before readiness is read or generated, so a
    refused request stores no report."""
    async with UnitOfWork() as uow:
        await refuse_while_regrounding_in(uow, tender_id)


async def note_compliance_answer_changed(
    uow: UnitOfWork,
    tender_id: uuid.UUID,
    requirement_ids: list[uuid.UUID],
    cause: str,
) -> None:
    """Record a change grounding reads and leave the bid's claim_regrounding
    operation queued, in the caller's transaction, which commits both with
    its change. Called by the eight writers of the census (module docstring),
    each right after its bump_state_version for that change, once in a
    transaction with every requirement it changed: the record is keyed by
    the bid's version, so a second call would write none.

    After the bump, not before: the bump holds the bid's tender row until
    commit, and the operation's finish takes that row before it reads the
    version and ends the operation. So a write either holds the row first
    (the finish waits, sees the version moved, and passes again), or waits
    for the finish and then finds the operation ended and creates a new one.
    Called before the bump, a write could join an operation that then
    finishes before the write commits, and nothing would ground its claims
    again. BumpRequiredError refuses that order.

    Writes:
    - ComplianceAnswerChanged, keyed by the bid's new state version, with
      the requirement ids and the cause (a record: nothing routes it);
    - the operation, created with its OperationRequested event, or the
      active one joined (operation_service.request_operation_in)."""
    if cause not in CAUSES:
        raise ValueError(f"unknown cause {cause!r}")
    if not uow.tenders.bumped_in_transaction(tender_id):
        raise BumpRequiredError(
            f"note_compliance_answer_changed({cause}) before the bid's bump in this transaction"
        )
    tender = await uow.tenders.get(tender_id)
    if tender is None:
        raise ValueError(f"Tender {tender_id} not found")
    await uow.outbox.create_if_absent(
        aggregate_type=AGGREGATE_TENDER,
        aggregate_id=tender_id,
        event_type=EVENT_COMPLIANCE_ANSWER_CHANGED,
        payload=compliance_answer_changed_payload(
            tender_id, requirement_ids, cause, tender.state_version
        ),
        idempotency_key=compliance_answer_changed_idempotency_key(tender_id, tender.state_version),
    )
    await operation_service.request_operation_in(
        uow, tender.organization_id, tender_id, CLAIM_REGROUNDING_KIND, None
    )


async def request_claim_regrounding(
    tender_id: uuid.UUID, organization_id: uuid.UUID, requested_by: uuid.UUID
) -> operation_service.OperationRequest:
    """Check again: a person asks for the bid's claims to be grounded again
    (POST /tenders/{tender_id}/claim-regrounding), the remedy for the
    claims_not_regrounded blocker. Returns the operation to follow: a new
    one, or the bid's active one, which a second click joins and writes
    nothing for.

    Allowed whatever the latest operation's status: a run on a bid whose
    claims are already grounded finds nothing to change and ends quiet. The
    caller has checked that the bid exists and that the person may ask."""

    async def _history(uow: UnitOfWork, operation: AsyncOperation) -> None:
        # The person's request, written with the operation, so a click
        # answered with the active operation writes no row.
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(requested_by),
            action=ACTION_CLAIM_REGROUNDING_REQUEST,
            tender_id=tender_id,
            target_type="tender",
            target_id=tender_id,
            metadata={"operation_id": str(operation.id)},
        )

    return await operation_service.request_operation(
        organization_id,
        tender_id,
        CLAIM_REGROUNDING_KIND,
        requested_by,
        on_created=_history,
    )


async def run_claim_regrounding(
    operation: AsyncOperation,
    *,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
) -> str:
    """The operation's work (jobs/operations.py's handler). Finishes its own
    operation, and returns how it ended.

    Each pass:
    1. reads the bid's state version (its start);
    2. lists the bid's current factual claims citing a requirement;
    3. grounds each again in its own transaction (reground_claim: the claim
       locked, then the bid, the order drafting keeps), writing a
       ProposalChanged event when its status moved and counting the bumps
       that made;
    4. locks the bid's tender row (the row every writer's bump holds) and
       reads the version again. Equal to the start plus this pass's own
       bumps: nothing else moved the bid during the pass, so every claim
       citing a requirement was grounded after the last write grounding
       reads, and the operation succeeds in this transaction (QUIET).
       Otherwise the lock is released and, after PASS_WAITS_SECONDS, the
       next pass begins.

    At MAX_PASSES the last finish succeeds the operation and, in the same
    transaction, requests a new one (CONTINUED): this one's row has left the
    active statuses by then, so the follow-up is created, not joined, and
    the bid is never without an active regrounding while it still moves.
    A finish whose claim was lost (the reaper ended it) writes nothing and
    requests nothing (CLAIM_LOST): the operation is failed, and readiness
    blocks on it until a later write or Check again grounds the claims.

    Claims are never deleted (ProposalRepository has no delete), so a
    ProposalClaimNotFoundError here is a bug, raised to run_operation, which
    fails the operation INTERNAL_ERROR."""
    # Imported here, not at the top: requirement_service and
    # compliance_service import this module for the helper, and
    # proposal_service reaches requirement_service through
    # commercial_service and document_service, so a top-level import would
    # be a cycle.
    from tenderos_backend.domain.services.proposal_service import reground_claim

    tender_id = operation.tender_id
    assert operation.claim_token is not None
    for pass_number in range(1, MAX_PASSES + 1):
        async with UnitOfWork() as uow:
            tender = await uow.tenders.get(tender_id)
            assert tender is not None  # the operation's row cascades with it
            version_at_start = tender.state_version
            claim_ids = await uow.proposal.current_factual_claim_ids_citing_requirements(tender_id)

        own_bumps = 0
        changed = 0
        for claim_id in claim_ids:
            async with UnitOfWork() as uow:
                result = await reground_claim(uow, claim_id)
                if result.changed:
                    own_bumps += 1
                    changed += 1
                    await uow.outbox.create_if_absent(
                        aggregate_type=AGGREGATE_PROPOSAL_CLAIM,
                        aggregate_id=claim_id,
                        event_type=EVENT_PROPOSAL_CHANGED,
                        payload=proposal_changed_payload(
                            claim_id, tender_id, result.status, result.evidence_link_ids_considered
                        ),
                        idempotency_key=claim_regrounding_changed_idempotency_key(
                            claim_id, operation.id, pass_number
                        ),
                    )
                await uow.commit()

        async with UnitOfWork() as uow:
            locked = await uow.tenders.get_for_update(tender_id)
            assert locked is not None
            quiet = locked.state_version == version_at_start + own_bumps
            last = pass_number == MAX_PASSES
            if quiet or last:
                finished = await operation_service.finish_operation_in(
                    uow, operation.id, operation.claim_token, "succeeded"
                )
                if not finished:
                    logger.warning(
                        "claim regrounding %s: claim lost before pass %d could finish it "
                        "(the reaper may have failed it)",
                        operation.id,
                        pass_number,
                    )
                    return CLAIM_LOST
                if not quiet:
                    await operation_service.request_operation_in(
                        uow,
                        operation.organization_id,
                        tender_id,
                        CLAIM_REGROUNDING_KIND,
                        None,
                    )
                await uow.commit()
                outcome = QUIET if quiet else CONTINUED
                logger.info(
                    "claim regrounding %s: %s after pass %d of %d (%d claims, %d changed)",
                    operation.id,
                    outcome,
                    pass_number,
                    MAX_PASSES,
                    len(claim_ids),
                    changed,
                )
                return outcome
        logger.info(
            "claim regrounding %s: the bid moved during pass %d (%d claims, %d changed); "
            "passing again in %.1f s",
            operation.id,
            pass_number,
            len(claim_ids),
            changed,
            PASS_WAITS_SECONDS[pass_number - 1],
        )
        await sleep(PASS_WAITS_SECONDS[pass_number - 1])
    raise AssertionError("unreachable: the last pass returns")
