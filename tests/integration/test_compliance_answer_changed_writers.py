"""PR 63: each write grounding reads leaves the bid's claim_regrounding
operation queued, in its own transaction, and a write grounding does not
read leaves none.

The eight writers of claim_regrounding's census, each through its real
service function, against real Postgres:

- W1 an analysis that changes an answer (persist_compliance_decision);
- W2 approve; W3 override (a status change, and a first approval);
- W4 set aside, restore, and a text edit that clears an approval;
- W5 merge; W6 split;
- W7 confirming many at once: one record that names them all;
- W8 taking TenderOS's answer.

Each writes one ComplianceAnswerChanged record (its requirements, its cause,
the bid's new state version) and creates the operation, or joins the active
one. Writes that change nothing grounding reads (a reasoning-only override
of an approved entry, a category change, an analysis that repeats its
answer) write neither. A failure after the helper leaves neither, and the
helper refuses to run before its writer's bump. Which writers exist is
pinned from the source by tests/unit/test_compliance_answer_changed_census.py.
"""

import uuid

import pytest
import pytest_asyncio
from all_text import ALL_TEXT
from compliance_acts import approve, change, shown_at, take
from regrounding_bid import (
    Bid,
    answer_changes,
    make_bid,
    make_claim,
    make_entry,
    regroundings,
    version,
)
from requirement_text import wording
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    claim_regrounding,
    compliance_service,
    requirement_service,
)
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


def _ids(*ids: uuid.UUID) -> list[str]:
    return sorted(str(i) for i in ids)


async def _one_change(bid: Bid, cause: str, *requirement_ids: uuid.UUID) -> None:
    """One record, for these requirements and this cause, at the bid's
    version now; and one queued operation."""
    [change] = await answer_changes(bid.tender)
    assert change == {
        "tender_id": str(bid.tender),
        "requirement_ids": _ids(*requirement_ids),
        "cause": cause,
        "state_version": await version(bid.tender),
    }
    [operation] = await regroundings(bid.tender)
    assert operation.status == "queued"
    assert operation.requested_by is None
    assert operation.target_id is None


async def _nothing(bid: Bid) -> None:
    assert await answer_changes(bid.tender) == []
    assert await regroundings(bid.tender) == []


def _analysis(status: str) -> tuple[ComplianceProposal, compliance_service.SufficiencyResult]:
    proposal = ComplianceProposal(
        status=status,
        evidence_refs=[],
        confidence=0.4,
        reasoning_summary=f"The analysis answers {status}.",
    )
    return proposal, compliance_service.enforce_evidence_sufficiency(proposal, [])


async def test_w1_an_analysis_that_changes_the_answer():
    bid = await make_bid()
    requirement = bid.requirements[0]
    await make_entry(requirement, status="fully_compliant")
    await make_claim(bid, requirement)

    await compliance_service.persist_compliance_decision(
        requirement, *_analysis("non_compliant"), []
    )

    await _one_change(bid, claim_regrounding.CAUSE_ANALYSIS, requirement)


async def test_w1_an_analysis_that_repeats_its_answer_writes_nothing():
    bid = await make_bid()
    requirement = bid.requirements[0]
    proposal, sufficiency = _analysis("evidence_unavailable")
    # The first answer is a change (the entry is new).
    await compliance_service.persist_compliance_decision(requirement, proposal, sufficiency, [])
    assert len(await answer_changes(bid.tender)) == 1
    before = await version(bid.tender)

    await compliance_service.persist_compliance_decision(requirement, proposal, sufficiency, [])

    assert await version(bid.tender) == before
    assert len(await answer_changes(bid.tender)) == 1


async def test_w2_approve():
    bid = await make_bid()
    requirement = bid.requirements[0]
    entry = await make_entry(requirement, approved=False)

    await approve(entry, bid.actor, shows="fully_compliant")

    await _one_change(bid, claim_regrounding.CAUSE_APPROVE, requirement)


async def test_w3_override_a_status_and_a_first_approval():
    bid = await make_bid()
    status_change = await make_entry(bid.requirements[0])
    first_approval = await make_entry(bid.requirements[1], approved=False)

    await change(status_change, bid.actor, status="non_compliant")
    await change(first_approval, bid.actor, reason="Checked by hand.")

    changes = await answer_changes(bid.tender)
    assert [(c["cause"], c["requirement_ids"]) for c in changes] == [
        (claim_regrounding.CAUSE_OVERRIDE, _ids(bid.requirements[0])),
        (claim_regrounding.CAUSE_OVERRIDE, _ids(bid.requirements[1])),
    ]
    # The second write joined the first one's operation: one per bid.
    assert len(await regroundings(bid.tender)) == 1


async def test_w3_a_reasoning_only_override_of_an_approved_entry_writes_nothing():
    bid = await make_bid()
    entry = await make_entry(bid.requirements[0])
    before = await version(bid.tender)

    await change(entry, bid.actor, reason="Reworded.")

    assert await version(bid.tender) == before
    await _nothing(bid)


async def test_w4_set_aside_and_restore():
    bid = await make_bid()
    requirement = bid.requirements[0]
    await make_entry(requirement)

    await requirement_service.patch_requirement(
        requirement, bid.org, bid.actor, action="reject", notes="Not in scope."
    )
    await requirement_service.patch_requirement(requirement, bid.org, bid.actor, action="restore")

    changes = await answer_changes(bid.tender)
    assert [(c["cause"], c["requirement_ids"]) for c in changes] == [
        (claim_regrounding.CAUSE_SET_ASIDE, _ids(requirement)),
        (claim_regrounding.CAUSE_RESTORE, _ids(requirement)),
    ]
    assert len(await regroundings(bid.tender)) == 1


async def test_w4_a_text_edit_that_clears_an_approval():
    bid = await make_bid()
    requirement = bid.requirements[0]
    await make_entry(requirement)

    await requirement_service.patch_requirement(
        requirement,
        bid.org,
        bid.actor,
        requirement_text="The bidder shall hold a current tax clearance certificate.",
    )

    await _one_change(bid, claim_regrounding.CAUSE_REQUIREMENT_EDIT, requirement)


async def test_w4_a_category_or_mandatory_change_alone_writes_nothing():
    bid = await make_bid()
    requirement = bid.requirements[0]
    await make_entry(requirement)
    before = await version(bid.tender)

    await requirement_service.patch_requirement(
        requirement, bid.org, bid.actor, category="technical", mandatory=False
    )

    # It bumps (the graph carries both), and grounding reads neither.
    assert await version(bid.tender) == before + 1
    await _nothing(bid)


async def test_w4_a_text_edit_with_no_entry_writes_nothing():
    bid = await make_bid()

    await requirement_service.patch_requirement(
        bid.requirements[0],
        bid.org,
        bid.actor,
        requirement_text="The bidder shall hold a current tax clearance certificate.",
    )

    await _nothing(bid)


async def test_w5_merge():
    bid = await make_bid()
    survivor, other = bid.requirements[0], bid.requirements[1]
    await make_entry(survivor)

    await requirement_service.merge_requirements(
        [survivor, other], "Merged.", "eligibility", True, bid.org, bid.actor
    )

    await _one_change(bid, claim_regrounding.CAUSE_MERGE, survivor, other)


async def test_w6_split():
    bid = await make_bid()
    original = bid.requirements[0]
    await make_entry(original)

    parts = await requirement_service.split_requirement(
        original,
        [{"requirement_text": "Part one."}, {"requirement_text": "Part two."}],
        bid.org,
        bid.actor,
        expected_text=await wording(original),
    )

    assert parts[0].id == original
    await _one_change(bid, claim_regrounding.CAUSE_SPLIT, *[p.id for p in parts])


async def _met_with_proof(bid: Bid, requirement: uuid.UUID) -> uuid.UUID:
    """A met answer of TenderOS's that nobody has approved and whose proof
    counts: one that can be confirmed with others."""
    entry = await make_entry(requirement, approved=False)
    async with UnitOfWork() as uow:
        await uow.compliance.set_latest_evidence(entry, {bid.evidence}, in_effect=True)
        await uow.commit()
    return entry


async def test_w7_confirming_many_writes_one_record_that_names_them_all():
    bid = await make_bid()
    entries = [await _met_with_proof(bid, r) for r in bid.requirements]
    shown = {entry: await shown_at(entry) for entry in entries}
    before = await version(bid.tender)

    done = await compliance_service.confirm_compliance_entries(
        bid.tender, bid.actor, shown, access=ALL_TEXT
    )

    assert ([e.id for e in done.confirmed], done.left_out) == (entries, [])
    assert await version(bid.tender) == before + 1
    await _one_change(bid, claim_regrounding.CAUSE_CONFIRM_MANY, *bid.requirements)


async def test_w7_confirming_none_writes_nothing():
    bid = await make_bid()
    entry = await make_entry(bid.requirements[0], status="non_compliant", approved=False)
    shown = {entry: await shown_at(entry)}
    before = await version(bid.tender)

    done = await compliance_service.confirm_compliance_entries(
        bid.tender, bid.actor, shown, access=ALL_TEXT
    )

    assert (done.confirmed, [one.reason for one in done.left_out]) == ([], ["not_met"])
    assert await version(bid.tender) == before
    await _nothing(bid)


async def _persons_answer(requirement: uuid.UUID, *, tenderos: str) -> uuid.UUID:
    """A person's approved "met", beside this answer of TenderOS's."""
    entry = await make_entry(requirement)
    async with UnitOfWork() as uow:
        await uow.compliance.update_compliance_entry(
            entry, decided_by="reviewer", automated_status=tenderos
        )
        await uow.commit()
    return entry


async def test_w8_taking_another_answer():
    bid = await make_bid()
    entry = await _persons_answer(bid.requirements[0], tenderos="non_compliant")

    await take(entry, bid.actor)

    await _one_change(bid, claim_regrounding.CAUSE_TAKE, bid.requirements[0])


async def test_w8_taking_an_answer_that_says_the_same_writes_nothing():
    """Only whose answer it is changes, which neither the graph nor grounding
    reads."""
    bid = await make_bid()
    entry = await _persons_answer(bid.requirements[0], tenderos="fully_compliant")
    before = await version(bid.tender)

    taken = await take(entry, bid.actor)

    assert (taken.decided_by, taken.human_approved) == ("analysis", True)
    assert await version(bid.tender) == before
    await _nothing(bid)


async def test_a_failure_after_the_helper_leaves_neither(monkeypatch):
    bid = await make_bid()
    entry = await make_entry(bid.requirements[0])
    before = await version(bid.tender)
    real = claim_regrounding.note_compliance_answer_changed

    async def then_fail(*args, **kwargs):
        await real(*args, **kwargs)
        raise RuntimeError("injected after the helper")

    monkeypatch.setattr(claim_regrounding, "note_compliance_answer_changed", then_fail)
    with pytest.raises(RuntimeError, match="injected"):
        await change(entry, bid.actor, status="non_compliant")

    assert await version(bid.tender) == before
    await _nothing(bid)
    async with UnitOfWork() as uow:
        kept = await uow.compliance.get_compliance_entry(entry)
    assert kept is not None and kept.status == "fully_compliant"


async def test_the_helper_refuses_before_its_writers_bump():
    bid = await make_bid()

    async with UnitOfWork() as uow:
        with pytest.raises(claim_regrounding.BumpRequiredError):
            await claim_regrounding.note_compliance_answer_changed(
                uow, bid.tender, [bid.requirements[0]], claim_regrounding.CAUSE_OVERRIDE
            )

    await _nothing(bid)


async def test_the_helper_refuses_an_unknown_cause():
    bid = await make_bid()

    async with UnitOfWork() as uow:
        await uow.tenders.bump_state_version(bid.tender)
        with pytest.raises(ValueError, match="unknown cause"):
            await claim_regrounding.note_compliance_answer_changed(
                uow, bid.tender, [bid.requirements[0]], "reasons"
            )
