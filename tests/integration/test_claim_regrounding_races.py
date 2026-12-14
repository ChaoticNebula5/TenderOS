"""PR 63: the claim_regrounding operation against what can land while it
runs, on two connections at once, each order run, not argued.

1. The job against drafting the same claim (a re-draft of a stored section,
   persist_section_and_claims), both orders. Each takes the claim's row lock
   before the bid's (plan item 59, D7), so the second waits for the first,
   seen in pg_stat_activity as a lock wait, and whichever writes last
   grounded last, from the answers as they are then.
   And drafting's new claims, grounded from the answers drafting read when
   it began, written after the operation finished quiet: the section's
   persist reads the answers again after its bump and requests a check when
   they differ, and requests none when they do not.
2. A compliance write against the operation's finish, both orders. The
   write's bump and the finish both take the bid's tender row:
   - the write holds it: the finish waits, sees the version moved and
     passes again, and the write has joined the running operation;
   - the finish holds it: the write waits at its bump, then finds the
     operation ended and creates a new one, which grounds its change.
3. A compliance write against the sign-off, through the API:
   - landing after the first check, before readiness is read, with a
     readiness generated after it (so the stored report and the approval's
     recompute are one report at the write's version): only the check inside
     the decision's transaction refuses it, 409 CLAIMS_REGROUNDING;
   - landing after readiness is read: refused the same way (and the
     conditional version write would refuse it too, READINESS_CHANGED).

Every value is made up.
"""

import asyncio
import contextvars
import uuid

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from regrounding_bid import (
    Bid,
    grounding,
    make_bid,
    make_entry,
    regroundings,
)
from sqlalchemy import text
from tenderos_api.main import app
from tenderos_backend.agents.schemas.proposal import ProposalClaimDraft, ProposalSectionDraft
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.repositories.proposal import ProposalRepository
from tenderos_backend.db.repositories.tenders import TenderRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    claim_regrounding,
    compliance_service,
    operation_service,
    proposal_service,
    readiness_service,
)
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session
from tenderos_backend.orchestration.gates import build_gate_payload
from tenderos_worker.jobs.operations import run_operation

pytestmark = pytest.mark.asyncio

WAIT_SECONDS = 10.0
POLL_SECONDS = 0.05

# A session of this database waiting on a lock (a row lock shows as a wait
# on the holder's transaction id, or on the tuple).
_LOCK_WAITS = (
    "SELECT count(*) FROM pg_stat_activity "
    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
)

# Set inside one task's coroutine, so only that task's call is held.
_HOLD: contextvars.ContextVar[tuple[asyncio.Event, asyncio.Event] | None] = contextvars.ContextVar(
    "hold", default=None
)


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


async def _someone_waits(task: asyncio.Task) -> bool:
    """Polls until a session waits on a lock, or `task` ends, or the time
    runs out. Ordered by the lock, not by a sleep."""
    deadline = asyncio.get_running_loop().time() + WAIT_SECONDS
    while asyncio.get_running_loop().time() < deadline and not task.done():
        async with get_session() as session:
            if await session.scalar(text(_LOCK_WAITS)):
                return True
        await asyncio.sleep(POLL_SECONDS)
    return False


async def _settled(*tasks: asyncio.Task) -> None:
    for task in tasks:
        if not task.done():
            task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


def _hold_after(monkeypatch, cls, name: str) -> None:
    """cls.name, held after it returns when the calling task set _HOLD."""
    original = getattr(cls, name)

    async def held(self, *args, **kwargs):
        row = await original(self, *args, **kwargs)
        hold = _HOLD.get()
        if hold is not None and not hold[0].is_set():
            hold[0].set()
            await hold[1].wait()
        return row

    monkeypatch.setattr(cls, name, held)


async def _held(hold: tuple[asyncio.Event, asyncio.Event], work):
    _HOLD.set(hold)
    return await work


async def _no_wait(_seconds: float) -> None:
    return None


async def _claimed(bid: Bid) -> AsyncOperation:
    [queued] = [op for op in await regroundings(bid.tender) if op.status == "queued"]
    claimed = await operation_service.claim_operation(
        queued.id, operation_service.lease_for(claim_regrounding.CLAIM_REGROUNDING_KIND)
    )
    assert claimed is not None
    return claimed


def _draft(*texts: str) -> ProposalSectionDraft:
    return ProposalSectionDraft(
        content="Drafted section content.",
        claims=[
            ProposalClaimDraft(
                claim_text=claim_text,
                claim_type="compliance",
                is_factual=True,
                requirement_refs=["requirement_1"],
                evidence_refs=["evidence_1"],
            )
            for claim_text in texts
        ],
    )


def _prepared(bid: Bid) -> list[proposal_service.PreparedFact]:
    return [
        proposal_service.PreparedFact(
            label="requirement_1",
            kind="requirement",
            excerpt="The bidder shall hold a valid tax clearance certificate.",
            requirement_id=bid.requirements[0],
        ),
        proposal_service.PreparedFact(
            label="evidence_1",
            kind="evidence",
            excerpt="A tax clearance certificate is attached.",
            evidence_link_id=bid.evidence,
        ),
    ]


async def _status_map(bid: Bid) -> dict[uuid.UUID, str]:
    """The answers as drafting reads them when it begins."""
    async with UnitOfWork() as uow:
        return await proposal_service._compliance_status_by_requirement(uow, bid.tender)


async def _drafted_claim(bid: Bid, section_name: str, claim_text: str) -> uuid.UUID:
    section = await proposal_service.persist_section_and_claims(
        bid.tender, section_name, _draft(claim_text), _prepared(bid), await _status_map(bid)
    )
    async with UnitOfWork() as uow:
        [claim] = await uow.proposal.list_proposal_claims_for_section(section.id)
    return claim.id


async def _bid_with_a_drafted_claim() -> tuple[Bid, uuid.UUID, uuid.UUID]:
    bid = await make_bid("Regrounding Race")
    entry = await make_entry(bid.requirements[0])
    claim = await _drafted_claim(bid, "Eligibility", "We hold a valid tax clearance certificate.")
    assert await grounding(claim) == "grounded"
    return bid, entry, claim


# 1. The job against drafting the same claim.


async def test_drafting_holds_the_claim_and_the_job_waits(monkeypatch):
    bid, entry, claim = await _bid_with_a_drafted_claim()
    stale = await _status_map(bid)
    await compliance_service.override_compliance_entry(entry, bid.actor, status="non_compliant")
    operation = await _claimed(bid)
    _hold_after(monkeypatch, ProposalRepository, "get_proposal_claim_for_update")
    hold = (asyncio.Event(), asyncio.Event())

    drafting = asyncio.create_task(
        _held(
            hold,
            proposal_service.persist_section_and_claims(
                bid.tender,
                "Eligibility",
                _draft("We hold a valid tax clearance certificate."),
                _prepared(bid),
                stale,
            ),
        )
    )
    job = None
    try:
        await asyncio.wait_for(hold[0].wait(), WAIT_SECONDS)
        job = asyncio.create_task(
            claim_regrounding.run_claim_regrounding(operation, sleep=_no_wait)
        )
        assert await _someone_waits(job), "the job did not wait on drafting's claim lock"
        hold[1].set()
        await drafting
        outcome = await job
    finally:
        hold[1].set()
        await _settled(drafting, *([job] if job else []))

    # Drafting grounded the claim again itself, from the answers as they are
    # now (D7); its bump made the job pass once more.
    assert await grounding(claim) == "needs_review"
    assert outcome == claim_regrounding.QUIET
    [ended] = await regroundings(bid.tender)
    assert ended.status == "succeeded"


async def test_the_job_holds_the_claim_and_drafting_waits(monkeypatch):
    bid, entry, claim = await _bid_with_a_drafted_claim()
    stale = await _status_map(bid)
    await compliance_service.override_compliance_entry(entry, bid.actor, status="non_compliant")
    operation = await _claimed(bid)
    _hold_after(monkeypatch, ProposalRepository, "get_proposal_claim_for_update")
    hold = (asyncio.Event(), asyncio.Event())

    job = asyncio.create_task(
        _held(hold, claim_regrounding.run_claim_regrounding(operation, sleep=_no_wait))
    )
    drafting = None
    try:
        await asyncio.wait_for(hold[0].wait(), WAIT_SECONDS)
        drafting = asyncio.create_task(
            proposal_service.persist_section_and_claims(
                bid.tender,
                "Eligibility",
                _draft("We hold a valid tax clearance certificate."),
                _prepared(bid),
                stale,
            )
        )
        assert await _someone_waits(drafting), "drafting did not wait on the job's claim lock"
        hold[1].set()
        outcome = await job
        await drafting
    finally:
        hold[1].set()
        await _settled(job, *([drafting] if drafting else []))

    assert await grounding(claim) == "needs_review"
    assert outcome == claim_regrounding.QUIET


async def test_a_new_claim_drafted_from_answers_read_before_a_change():
    """Found at Stop 2, by reading, and run here before the fix: drafting
    reads the answers once when it begins, so a section written after an
    override's check finished quiet stored a claim grounded on the old answer
    and nothing checked it again. The section's persist now reads the answers
    again after its bump and, when they differ, requests the check."""
    bid, entry, _claim = await _bid_with_a_drafted_claim()
    # Drafting begins: it reads the answers once, for every section.
    stale = await _status_map(bid)
    # An override lands between two sections, and its operation finishes
    # quiet before the next section is written.
    await compliance_service.override_compliance_entry(entry, bid.actor, status="non_compliant")
    await run_operation(str(await _claimed_id(bid)))
    assert [op.status for op in await regroundings(bid.tender)] == ["succeeded"]

    section = await proposal_service.persist_section_and_claims(
        bid.tender,
        "Compliance",
        _draft("We meet the tax clearance requirement."),
        _prepared(bid),
        stale,
    )
    async with UnitOfWork() as uow:
        [late] = await uow.proposal.list_proposal_claims_for_section(section.id)

    # Grounded on the old answer, as drafting read it, and a check is queued
    # in the section's own transaction.
    assert late.grounding_status == "grounded"
    assert [op.status for op in await regroundings(bid.tender)] == ["succeeded", "queued"]
    # The check grounds it on the answer as it is now.
    await run_operation(str(await _claimed_id(bid)))
    assert await grounding(late.id) == "needs_review"
    assert [op.status for op in await regroundings(bid.tender)] == ["succeeded", "succeeded"]


async def test_a_new_claim_drafted_from_the_answers_as_they_are_queues_nothing():
    """The mirror: the same change and the same finished check, but the
    section is drafted from the answers read after the change. Its claim is
    grounded on them already, and no check is requested."""
    bid, entry, _claim = await _bid_with_a_drafted_claim()
    await compliance_service.override_compliance_entry(entry, bid.actor, status="non_compliant")
    await run_operation(str(await _claimed_id(bid)))
    current = await _status_map(bid)

    section = await proposal_service.persist_section_and_claims(
        bid.tender,
        "Compliance",
        _draft("We meet the tax clearance requirement."),
        _prepared(bid),
        current,
    )
    async with UnitOfWork() as uow:
        [late] = await uow.proposal.list_proposal_claims_for_section(section.id)

    assert late.grounding_status == "needs_review"
    assert [op.status for op in await regroundings(bid.tender)] == ["succeeded"]


async def _claimed_id(bid: Bid) -> uuid.UUID:
    [queued] = [op for op in await regroundings(bid.tender) if op.status == "queued"]
    return queued.id


# 2. A compliance write against the operation's finish.


async def test_the_write_holds_the_bid_and_the_finish_passes_again(monkeypatch):
    bid, entry, claim = await _bid_with_a_drafted_claim()
    await claim_regrounding.request_claim_regrounding(bid.tender, bid.org, bid.actor)
    operation = await _claimed(bid)
    bumped, release = asyncio.Event(), asyncio.Event()
    real = claim_regrounding.note_compliance_answer_changed

    async def hold_after_the_bump(*args, **kwargs):
        # Called right after the writer's bump: the tender row is held.
        bumped.set()
        await release.wait()
        await real(*args, **kwargs)

    monkeypatch.setattr(claim_regrounding, "note_compliance_answer_changed", hold_after_the_bump)
    waits: list[float] = []

    async def record(seconds: float) -> None:
        waits.append(seconds)

    write = asyncio.create_task(
        compliance_service.override_compliance_entry(entry, bid.actor, status="non_compliant")
    )
    job = None
    try:
        await asyncio.wait_for(bumped.wait(), WAIT_SECONDS)
        job = asyncio.create_task(claim_regrounding.run_claim_regrounding(operation, sleep=record))
        assert await _someone_waits(job), "the finish did not wait on the write's bump"
        release.set()
        await write
        outcome = await job
    finally:
        release.set()
        await _settled(write, *([job] if job else []))

    assert outcome == claim_regrounding.QUIET
    assert waits == [claim_regrounding.PASS_WAITS_SECONDS[0]]
    # The write joined the running operation; its second pass grounded it.
    [ended] = await regroundings(bid.tender)
    assert ended.id == operation.id and ended.status == "succeeded"
    assert await grounding(claim) == "needs_review"


async def test_the_finish_holds_the_bid_and_the_write_creates_a_new_operation(monkeypatch):
    bid, entry, claim = await _bid_with_a_drafted_claim()
    await claim_regrounding.request_claim_regrounding(bid.tender, bid.org, bid.actor)
    operation = await _claimed(bid)
    _hold_after(monkeypatch, TenderRepository, "get_for_update")
    hold = (asyncio.Event(), asyncio.Event())

    job = asyncio.create_task(
        _held(hold, claim_regrounding.run_claim_regrounding(operation, sleep=_no_wait))
    )
    write = None
    try:
        await asyncio.wait_for(hold[0].wait(), WAIT_SECONDS)
        write = asyncio.create_task(
            compliance_service.override_compliance_entry(entry, bid.actor, status="non_compliant")
        )
        assert await _someone_waits(write), "the write did not wait on the finish's lock"
        hold[1].set()
        outcome = await job
        await write
    finally:
        hold[1].set()
        await _settled(job, *([write] if write else []))

    assert outcome == claim_regrounding.QUIET
    first, follow_up = await regroundings(bid.tender)
    assert first.id == operation.id and first.status == "succeeded"
    assert follow_up.status == "queued"
    # The finished pass grounded the claim before the write; the new
    # operation grounds it after.
    assert await grounding(claim) == "grounded"
    await run_operation(str(follow_up.id))
    assert await grounding(claim) == "needs_review"


# 3. A compliance write against the sign-off.


async def _final_gate(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        gate_id = uuid.uuid4()
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=tender_id,
            workflow_run_id=run.id,
            gate_key="final_readiness:plan-0",
            gate_type="final_readiness",
            request_payload=build_gate_payload(
                gate_id,
                "final_readiness",
                run.id,
                targets=[],
                summary={"ready": False, "blockers": [], "counts": None, "degraded_stages": []},
            ),
        )
        await uow.commit()
    return gate_id


async def _approve(client: AsyncClient, bid: Bid, gate_id: uuid.UUID):
    return await client.post(
        f"/gates/{gate_id}/decision",
        json={"decision": "approve", "waive": True, "notes": "The client accepted it."},
        headers={"Authorization": f"Bearer {bid.token}", "Idempotency-Key": uuid.uuid4().hex},
    )


async def _gate_status(gate_id: uuid.UUID) -> str:
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
    assert gate is not None
    return gate.status


async def _sign_off_race(monkeypatch, hold_at: str, generate_after_the_write: bool):
    bid, entry, _claim = await _bid_with_a_drafted_claim()
    gate_id = await _final_gate(bid.tender)
    await readiness_service.evaluate_readiness(bid.tender)
    reached, release = asyncio.Event(), asyncio.Event()
    target = claim_regrounding if hold_at == "first_check" else readiness_service
    name = "refuse_while_regrounding" if hold_at == "first_check" else "evaluate_readiness"
    real = getattr(target, name)

    async def then_hold(*args, **kwargs):
        result = await real(*args, **kwargs)
        if not reached.is_set():
            reached.set()
            await release.wait()
        return result

    monkeypatch.setattr(target, name, then_hold)
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-TenderOS-Client": "web"},
    ) as client:
        approval = asyncio.create_task(_approve(client, bid, gate_id))
        try:
            await asyncio.wait_for(reached.wait(), WAIT_SECONDS)
            await compliance_service.override_compliance_entry(
                entry, bid.actor, status="non_compliant"
            )
            if generate_after_the_write:
                # Someone generates readiness on the page meanwhile: stored at
                # the write's version, so the approval's recompute matches it.
                # (Only the first check is held in this order; readiness is
                # not patched.)
                assert hold_at == "first_check"
                await readiness_service.evaluate_readiness(bid.tender)
            release.set()
            response = await approval
        finally:
            release.set()
            await _settled(approval)
    return response, gate_id, bid


async def test_a_write_after_the_first_check_is_refused_inside_the_decision(monkeypatch):
    response, gate_id, bid = await _sign_off_race(
        monkeypatch, "first_check", generate_after_the_write=True
    )

    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "CLAIMS_REGROUNDING"
    assert await _gate_status(gate_id) == "pending"
    assert [op.status for op in await regroundings(bid.tender)] == ["queued"]


async def test_a_write_after_readiness_is_read_is_refused(monkeypatch):
    response, gate_id, _bid = await _sign_off_race(
        monkeypatch, "readiness", generate_after_the_write=False
    )

    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "CLAIMS_REGROUNDING"
    assert await _gate_status(gate_id) == "pending"
