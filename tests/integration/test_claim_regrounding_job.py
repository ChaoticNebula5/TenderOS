"""PR 63: the claim_regrounding operation (claim_regrounding.
run_claim_regrounding, through jobs/operations.run_operation), against real
Postgres.

- A compliance claim citing a requirement reads needs_review once that
  requirement's approved answer is not affirmative (an override, a set aside,
  a text edit that clears the approval) and grounded again once it is (a
  restore, an approval), each after the operation the write queued.
- A merge moves a claim's link to the survivor, whose answer then grounds
  it; a split's new parts, which have no approved answer, put it in review.
- Only current factual claims citing a requirement are listed; a run with
  nothing to change changes nothing and writes no event.
- A pass another write overlapped is followed by another, after a wait; a
  bid that moves through every pass ends the operation succeeded at the cap
  with a follow-up queued, and no blocker.
- An operation that failed is readiness's claims_not_regrounded blocker
  until a later one succeeds.
"""

import uuid

import pytest
import pytest_asyncio
from regrounding_bid import (
    Bid,
    count_events,
    grounding,
    make_bid,
    make_claim,
    make_entry,
    regroundings,
    retire_claim,
    version,
)
from requirement_text import wording
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import EVENT_PROPOSAL_CHANGED
from tenderos_backend.domain.readiness_blockers import CLAIMS_NOT_REGROUNDED
from tenderos_backend.domain.services import (
    claim_regrounding,
    compliance_service,
    operation_service,
    proposal_service,
    readiness_service,
    requirement_service,
)
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session
from tenderos_worker.jobs.operations import run_operation

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


async def _run_queued(bid: Bid) -> AsyncOperation:
    """Run the bid's queued regrounding through the worker's entry point
    and return it as it ended."""
    queued = [op for op in await regroundings(bid.tender) if op.status == "queued"]
    assert len(queued) == 1, [op.status for op in await regroundings(bid.tender)]
    await run_operation(str(queued[0].id))
    async with UnitOfWork() as uow:
        ended = await uow.operations.get(queued[0].id)
    assert ended is not None
    return ended


async def _claimed(bid: Bid) -> AsyncOperation:
    """The bid's queued regrounding, claimed as the worker claims it, for a
    test that calls run_claim_regrounding itself."""
    [queued] = [op for op in await regroundings(bid.tender) if op.status == "queued"]
    claimed = await operation_service.claim_operation(
        queued.id, operation_service.lease_for(claim_regrounding.CLAIM_REGROUNDING_KIND)
    )
    assert claimed is not None
    return claimed


async def _check_again(bid: Bid) -> None:
    await claim_regrounding.request_claim_regrounding(bid.tender, bid.org, bid.actor)


async def test_an_override_puts_a_claim_in_review_after_the_operation():
    bid = await make_bid()
    requirement = bid.requirements[0]
    entry = await make_entry(requirement)
    claim = await make_claim(bid, requirement)

    await compliance_service.override_compliance_entry(entry, bid.actor, status="non_compliant")
    assert await grounding(claim) == "grounded"  # nothing has run yet
    before = await version(bid.tender)
    ended = await _run_queued(bid)

    assert ended.status == "succeeded"
    assert await grounding(claim) == "needs_review"
    # The claim's change is the run's own bump, and its event.
    assert await version(bid.tender) == before + 1
    assert await count_events(EVENT_PROPOSAL_CHANGED, claim) == 1


async def test_set_aside_puts_a_claim_in_review_and_restore_grounds_it_again():
    bid = await make_bid()
    requirement = bid.requirements[0]
    await make_entry(requirement)
    claim = await make_claim(bid, requirement)

    await requirement_service.patch_requirement(
        requirement, bid.org, bid.actor, action="reject", notes="Not in scope."
    )
    assert (await _run_queued(bid)).status == "succeeded"
    assert await grounding(claim) == "needs_review"

    await requirement_service.patch_requirement(requirement, bid.org, bid.actor, action="restore")
    assert (await _run_queued(bid)).status == "succeeded"
    assert await grounding(claim) == "grounded"


async def test_an_edit_that_clears_the_approval_and_the_approval_again():
    bid = await make_bid()
    requirement = bid.requirements[0]
    entry = await make_entry(requirement)
    claim = await make_claim(bid, requirement)

    await requirement_service.patch_requirement(
        requirement,
        bid.org,
        bid.actor,
        requirement_text="The bidder shall hold a current tax clearance certificate.",
    )
    await _run_queued(bid)
    assert await grounding(claim) == "needs_review"

    await compliance_service.approve_compliance_entry(
        entry, bid.actor, shown_status="fully_compliant"
    )
    await _run_queued(bid)
    assert await grounding(claim) == "grounded"


async def test_a_merge_grounds_a_claim_on_the_survivors_answer():
    bid = await make_bid()
    survivor, other = bid.requirements[0], bid.requirements[1]
    await make_entry(survivor)
    # Cites a requirement with no approved answer: in review.
    claim = await make_claim(bid, other, grounding_status="needs_review")

    # Under the survivor's own words: new words would be an edit of the
    # survivor, which clears its approval (plan item 127).
    await requirement_service.merge_requirements(
        [survivor, other], await wording(survivor), "eligibility", True, bid.org, bid.actor
    )
    await _run_queued(bid)

    assert await grounding(claim) == "grounded"


async def test_a_split_puts_a_claim_on_the_new_parts_in_review():
    bid = await make_bid()
    original = bid.requirements[0]
    await make_entry(original)
    claim = await make_claim(bid, original)

    await requirement_service.split_requirement(
        original,
        [{"requirement_text": "Part one."}, {"requirement_text": "Part two."}],
        bid.org,
        bid.actor,
        expected_text=await wording(original),
    )
    await _run_queued(bid)

    # The link was copied to the second part, which has no approved answer.
    assert await grounding(claim) == "needs_review"


async def test_only_current_factual_claims_citing_a_requirement_are_listed():
    bid = await make_bid()
    requirement = bid.requirements[0]
    listed = await make_claim(bid, requirement)
    retired = await make_claim(bid, requirement)
    await retire_claim(retired)
    narrative = await make_claim(
        bid, requirement, is_factual=False, grounding_status="not_required"
    )
    citing_none = await make_claim(bid)

    async with UnitOfWork() as uow:
        ids = await uow.proposal.current_factual_claim_ids_citing_requirements(bid.tender)

    assert ids == [listed]
    assert {retired, narrative, citing_none}.isdisjoint(ids)


async def test_a_run_with_nothing_to_change_changes_nothing():
    bid = await make_bid()
    requirement = bid.requirements[0]
    await make_entry(requirement)
    claim = await make_claim(bid, requirement)
    await _check_again(bid)
    before = await version(bid.tender)

    ended = await _run_queued(bid)

    assert ended.status == "succeeded"
    assert await grounding(claim) == "grounded"
    assert await version(bid.tender) == before
    assert await count_events(EVENT_PROPOSAL_CHANGED, claim) == 0


async def test_the_jobs_own_changes_do_not_count_as_the_bid_moving():
    """Each claim the pass changes bumps the bid once; those bumps are the
    job's own, so a pass in which only they moved it is quiet: one pass, no
    wait."""
    bid = await make_bid()
    entries = [await make_entry(r) for r in bid.requirements[:2]]
    claims = [await make_claim(bid, r) for r in bid.requirements[:2]]
    for entry in entries:
        await compliance_service.override_compliance_entry(entry, bid.actor, status="non_compliant")
    operation = await _claimed(bid)
    waits: list[float] = []

    async def record(seconds: float) -> None:
        waits.append(seconds)

    before = await version(bid.tender)
    outcome = await claim_regrounding.run_claim_regrounding(operation, sleep=record)

    assert outcome == claim_regrounding.QUIET
    assert waits == []
    assert [await grounding(c) for c in claims] == ["needs_review", "needs_review"]
    assert await version(bid.tender) == before + 2


async def test_a_pass_another_write_overlapped_is_followed_by_another(monkeypatch):
    bid = await make_bid()
    requirement = bid.requirements[0]
    await make_entry(requirement)
    await make_claim(bid, requirement)
    await _check_again(bid)
    operation = await _claimed(bid)
    real = proposal_service.reground_claim
    moved: list[int] = []

    async def overlapped_once(uow, claim_id):
        if not moved:
            # Another write commits while the first pass runs.
            async with UnitOfWork() as other:
                await other.tenders.bump_state_version(bid.tender)
                await other.commit()
            moved.append(1)
        return await real(uow, claim_id)

    monkeypatch.setattr(proposal_service, "reground_claim", overlapped_once)
    waits: list[float] = []

    async def no_wait(seconds: float) -> None:
        waits.append(seconds)

    outcome = await claim_regrounding.run_claim_regrounding(operation, sleep=no_wait)

    assert outcome == claim_regrounding.QUIET
    assert waits == [claim_regrounding.PASS_WAITS_SECONDS[0]]
    [ended] = await regroundings(bid.tender)
    assert ended.status == "succeeded"


async def test_a_bid_that_moves_through_every_pass_continues_at_the_cap(monkeypatch):
    bid = await make_bid()
    requirement = bid.requirements[0]
    await make_entry(requirement)
    await make_claim(bid, requirement)
    await _check_again(bid)
    operation = await _claimed(bid)
    real = proposal_service.reground_claim

    async def always_overlapped(uow, claim_id):
        async with UnitOfWork() as other:
            await other.tenders.bump_state_version(bid.tender)
            await other.commit()
        return await real(uow, claim_id)

    monkeypatch.setattr(proposal_service, "reground_claim", always_overlapped)
    waits: list[float] = []

    async def no_wait(seconds: float) -> None:
        waits.append(seconds)

    outcome = await claim_regrounding.run_claim_regrounding(operation, sleep=no_wait)

    assert outcome == claim_regrounding.CONTINUED
    assert waits == list(claim_regrounding.PASS_WAITS_SECONDS)
    first, follow_up = await regroundings(bid.tender)
    assert first.id == operation.id
    assert first.status == "succeeded"
    assert first.error_code is None
    assert follow_up.status == "queued"
    assert follow_up.requested_by is None
    # Ordinary activity raises no blocker.
    report = await readiness_service.evaluate_readiness(bid.tender)
    assert CLAIMS_NOT_REGROUNDED not in {b["category"] for b in report.blockers}


async def test_a_failed_operation_blocks_readiness_until_one_succeeds():
    bid = await make_bid()
    requirement = bid.requirements[0]
    await make_entry(requirement)
    await make_claim(bid, requirement)
    await _check_again(bid)
    operation = await _claimed(bid)
    assert operation.claim_token is not None
    await operation_service.finish_operation(
        operation.id, operation.claim_token, "failed", "INTERNAL_ERROR"
    )

    failed = await readiness_service.evaluate_readiness(bid.tender)
    [blocker] = [b for b in failed.blockers if b["category"] == CLAIMS_NOT_REGROUNDED]
    assert blocker["reason"] == "failed"
    assert blocker["target_type"] == "tender"
    assert blocker["target_id"] == str(bid.tender)

    await _check_again(bid)
    # Queued: the latest is not failed, so no blocker (the sign-off refuses
    # meanwhile instead).
    queued = await readiness_service.evaluate_readiness(bid.tender)
    assert CLAIMS_NOT_REGROUNDED not in {b["category"] for b in queued.blockers}
    assert (await _run_queued(bid)).status == "succeeded"
    succeeded = await readiness_service.evaluate_readiness(bid.tender)
    assert CLAIMS_NOT_REGROUNDED not in {b["category"] for b in succeeded.blockers}


async def test_check_again_joins_the_active_operation():
    bid = await make_bid()

    first = await claim_regrounding.request_claim_regrounding(bid.tender, bid.org, bid.actor)
    second = await claim_regrounding.request_claim_regrounding(bid.tender, bid.org, uuid.uuid4())

    assert first.created and not second.created
    assert second.operation.id == first.operation.id
    assert first.operation.requested_by == bid.actor
