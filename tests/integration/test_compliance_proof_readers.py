"""Every reader of an answer's proof takes what the answer in effect rests on
(migration 067): the sign-off, drafting, the pack and the graph, with the
graph's own findings.

Two ways an entry has proof it does not rest on, and each reader is asked
about both:

- TenderOS answered twice, and the second answer dropped the first one's
  proof. Before 067 the entry kept both, so a certificate that had run out did
  not block the sign-off while an older, unused one was still valid.
- A person answered and TenderOS answered since, citing something else. That
  is served beside the person's answer (the trace) and counts for nothing.

What moves the two sets is test_compliance_proof_sets.py. Real Postgres and
real Neo4j.
"""

import uuid
from datetime import timedelta

import pytest
import pytest_asyncio
from proof_world import (
    MET,
    TODAY,
    Bid,
    certificate,
    change,
    check,
    new_bid,
    proof,
    requirement,
    run_out,
)
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    compliance_service,
    graph_service,
    proposal_service,
    readiness_service,
)
from tenderos_backend.graph_projection import queries
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session
from tenderos_backend.submission_pack.reader import read_inputs

pytestmark = pytest.mark.asyncio

WAYS = ("answered-twice", "a-persons-answer")


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


async def _answered(
    way: str, *, used_days: int = 400, unused_days: int = 400, due: int = 30
) -> tuple[Bid, uuid.UUID, uuid.UUID, uuid.UUID]:
    """A met answer, approved, that rests on "Used" while "Unused" was cited
    by an earlier answer or only by TenderOS's newer one. Returns the bid,
    the entry and the two certificates."""
    bid = await new_bid(due=TODAY + timedelta(days=due))
    requirement_id = await requirement(bid)
    used = await certificate(bid, "Used", used_days)
    unused = await certificate(bid, "Unused", unused_days)
    if way == "answered-twice":
        await check(bid, requirement_id, MET, [unused])
        entry_id = await check(bid, requirement_id, MET, [used])
        await compliance_service.approve_compliance_entry(entry_id, uuid.uuid4(), shown_status=MET)
        assert await proof(entry_id) == (["Used"], ["Used"]), "the premise"
    else:
        entry_id = await check(bid, requirement_id, MET, [used])
        await change(entry_id, reason="A person: held and checked.")
        await check(bid, requirement_id, MET, [unused])
        assert await proof(entry_id) == (["Used"], ["Unused"]), "the premise"
    return bid, entry_id, used, unused


async def _without_valid_proof(bid: Bid) -> int:
    report = await readiness_service.evaluate_readiness(bid.tender)
    category = readiness_service.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE
    return len([b for b in report.blockers if b["category"] == category])


@pytest.mark.parametrize("way", WAYS)
async def test_the_sign_off_blocks_when_the_proof_in_effect_ran_out(way: str):
    bid, _, used, _ = await _answered(way)
    assert await _without_valid_proof(bid) == 0

    await run_out(used)

    # The unused one is still valid, and does not help.
    assert await _without_valid_proof(bid) == 1


@pytest.mark.parametrize("way", WAYS)
async def test_the_sign_off_does_not_block_when_only_unused_proof_ran_out(way: str):
    bid, _, _, unused = await _answered(way)

    await run_out(unused)

    assert await _without_valid_proof(bid) == 0


@pytest.mark.parametrize("way", WAYS)
async def test_drafting_is_offered_the_proof_in_effect_only(way: str):
    bid, _, used, _ = await _answered(way)

    async with UnitOfWork() as uow:
        facts = await proposal_service._facts_from_compliance(
            uow, bid.tender, frozenset({"eligibility"})
        )
        links = await uow.compliance.get_evidence_links(
            [f.evidence_link_id for f in facts if f.evidence_link_id is not None]
        )

    assert [link.knowledge_item_id for link in links] == [used]


@pytest.mark.parametrize("way", WAYS)
async def test_the_pack_lists_the_proof_in_effect_only(way: str):
    bid, entry_id, _, _ = await _answered(way)
    async with UnitOfWork() as uow:
        in_effect = await uow.compliance.list_evidence_link_ids_for_compliance_entry(entry_id)
        inputs = await read_inputs(uow, bid.tender)

    (only,) = inputs.requirements
    assert len(in_effect) == 1
    assert len(only.evidence) == 1
    assert "Used" in repr(only.evidence) and "Unused" not in repr(only.evidence)


@pytest.mark.parametrize("way", WAYS)
async def test_the_graph_has_an_edge_for_the_proof_in_effect_only(way: str):
    bid, entry_id, used, _ = await _answered(way)

    await graph_service.project_tender(bid.tender)

    async with get_neo4j_session() as session:
        found = await session.run(
            "MATCH (k)-[:PROVIDES]->(:Evidence)-[:SUPPORTS]->(:Compliance {id: $id}) "
            "RETURN k.knowledge_item_id AS item",
            id=str(entry_id),
        )
        items = [record["item"] async for record in found]
    assert items == [str(used)]


@pytest.mark.parametrize("way", WAYS)
async def test_unused_proof_that_runs_out_early_raises_no_finding(way: str):
    """It runs out before the bid is due, and the one in use does not. The
    graph used to say an expired certificate backs the answer."""
    bid, _, _, _ = await _answered(way, unused_days=50, due=100)

    await graph_service.project_tender(bid.tender)
    async with get_neo4j_session() as session:
        found = await queries.find_expired_certification_contradictions(session, str(bid.tender))
    assert found == []

    # The other way round it is a finding, so the query does look.
    other, _, _, _ = await _answered(way, used_days=50, due=100)
    await graph_service.project_tender(other.tender)
    async with get_neo4j_session() as session:
        found = await queries.find_expired_certification_contradictions(session, str(other.tender))
    assert len(found) == 1
