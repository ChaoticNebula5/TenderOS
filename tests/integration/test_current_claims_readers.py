"""PR 58 (B9), build step 6: every reader of the proposal's claims reads the
current claims only (D7): claims of the latest version of each section, not
retired.

The readers: the red team's unsupported, rejected-requirement and
archived-employee checks, the critique's claim list, readiness's two counts,
the graph projector, and the knowledge reach lookup that must answer as the
projector projects. A finding on a claim that stops being current is closed
by the next full pass; a claim a person's edit cleared is still current and
still checked (D9).

One shared bid shape (_versions): version 1 of a section with a claim
retired by an in-place redraft, then a person's edit, then version 2 with a
claim retired by its own in-place redraft. Real Postgres; the full-pass
tests project to the test Neo4j, as test_redteam_service.py does. Every
value is fake.
"""

import uuid
from dataclasses import dataclass
from typing import Any

import pytest
import pytest_asyncio
import review_world
from sqlalchemy import func, update
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.proposal.draft_section import section_draft_from_answer
from tenderos_backend.agents.schemas.proposal import (
    ProposalSectionAnswer,
    ProposalSectionDraft,
    ProposalSentenceDraft,
)
from tenderos_backend.agents.schemas.redteam import RedteamCritique
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    graph_service,
    proposal_service,
    readiness_service,
    redteam_checks,
    redteam_service,
)
from tenderos_backend.graph_projection import projector
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session

pytestmark = pytest.mark.asyncio

_SECTION = "Relevant Experience"
_A = "We completed ten network migrations."
_B = "We hold ISO 27001 certification."
_C = "We employ two hundred engineers."
_D = "We delivered three metro depots."
_N = "We look forward to working together."
_FACTUAL = frozenset({_A, _B, _C, _D})


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


def _draft(*texts: str) -> ProposalSectionDraft:
    """Factual sentences (no evidence, so unsupported) and narrative ones."""
    return section_draft_from_answer(
        ProposalSectionAnswer(
            sentences=[
                ProposalSentenceDraft(
                    text=t,
                    claim_type="experience" if t in _FACTUAL else "other",
                    is_factual=t in _FACTUAL,
                    claim_kind="current",
                    requirement_refs=[],
                    evidence_refs=[],
                    employee_refs=[],
                )
                for t in texts
            ]
        )
    )


async def _persist(tender_id: uuid.UUID, *texts: str) -> uuid.UUID:
    section = await proposal_service.persist_section_and_claims(
        tender_id, _SECTION, _draft(*texts), [], {}
    )
    return section.id


async def _claim_ids(section_id: uuid.UUID) -> dict[str, uuid.UUID]:
    async with UnitOfWork() as uow:
        rows = await uow.proposal.list_proposal_claims_for_section(section_id)
    return {row.claim_text: row.id for row in rows}


@dataclass(frozen=True)
class _Versions:
    world: dict[str, uuid.UUID]
    old: dict[str, uuid.UUID]  # version 1's claims: _A, _N live, _B retired
    new: dict[str, uuid.UUID]  # version 2's claims: _C, _N live, _D retired


async def _versions() -> _Versions:
    world = await review_world.bid()
    tender = world["tender"]
    first = await _persist(tender, _A, _B, _N)
    await _persist(tender, _A, _N)  # in place: _B retired
    await proposal_service.update_section_content(first, f"{_A} {_N}", world["actor"])
    second = await _persist(tender, _C, _D, _N)  # a new version after the edit
    assert second != first
    await _persist(tender, _C, _N)  # in place: _D retired
    return _Versions(world, await _claim_ids(first), await _claim_ids(second))


def _critique_client() -> FakeLLMClient:
    client = FakeLLMClient()
    client.script("redteam_critique", RedteamCritique, [RedteamCritique(findings=[])] * 5)
    return client


async def _full_pass(tender_id: uuid.UUID) -> None:
    await graph_service.project_tender(tender_id)
    await redteam_service.run_red_team(_critique_client(), "fake-model", tender_id)


async def _unsupported_findings(tender_id: uuid.UUID) -> dict[uuid.UUID, bool]:
    """Each unsupported-claim finding's claim, and whether it is resolved."""
    async with UnitOfWork() as uow:
        findings = await uow.redteam.list_for_tender(tender_id)
    return {
        f.target_id: f.resolved
        for f in findings
        if f.finding_category == "unsupported_claim" and f.target_id is not None
    }


async def test_unsupported_check_skips_retired_and_old_version_claims():
    bid = await _versions()
    async with UnitOfWork() as uow:
        drafts = await redteam_checks.check_unsupported_claims(uow, bid.world["tender"])
    # Not _A (an earlier version), _B (retired, earlier version) or _D
    # (retired in the current version).
    assert {d.target_id for d in drafts} == {bid.new[_C]}


async def test_critique_lists_only_current_claims():
    bid = await _versions()
    async with UnitOfWork() as uow:
        claims, label_to_id = await redteam_service._claims_for_critique(uow, bid.world["tender"])
    assert set(label_to_id.values()) == {bid.new[_C], bid.new[_N]}
    # In the section's reading order, labelled from 1.
    assert [(c.label, c.claim_text) for c in claims] == [("claim_1", _C), ("claim_2", _N)]


async def test_readiness_counts_current_claims_only():
    bid = await _versions()
    readiness = await readiness_service.evaluate_readiness(bid.world["tender"])
    # _C only: _A is on an earlier version, _B and _D are retired.
    assert readiness.counts["proposal_claims_needing_review"] == 1
    assert readiness.counts["proposal_claims_unchecked_since_edit"] == 0


async def test_unchecked_since_edit_counts_factual_claims_only():
    world = await review_world.bid()
    section = await _persist(world["tender"], _A, _N)
    # Both sentences changed at their edge: both cleared, one factual.
    await proposal_service.update_section_content(
        section, f"{_A[:-1]}, twice. {_N[:-1]}, again.", world["actor"]
    )
    async with UnitOfWork() as uow:
        rows = await uow.proposal.list_proposal_claims_for_section(section)
    assert {r.claim_text: r.position_status for r in rows} == {_A: "edited", _N: "edited"}

    readiness = await readiness_service.evaluate_readiness(world["tender"])
    assert readiness.counts["proposal_claims_unchecked_since_edit"] == 1


async def test_a_full_pass_retires_a_finding_on_an_old_version_claim():
    world = await review_world.bid()
    first = await _persist(world["tender"], _A, _N)
    a_id = (await _claim_ids(first))[_A]
    await _full_pass(world["tender"])
    assert (await _unsupported_findings(world["tender"]))[a_id] is False

    await proposal_service.update_section_content(first, f"{_A} {_N}", world["actor"])
    second = await _persist(world["tender"], _C, _N)
    await _full_pass(world["tender"])

    findings = await _unsupported_findings(world["tender"])
    assert findings[a_id] is True, "closed: its claim is on an earlier version"
    assert findings[(await _claim_ids(second))[_C]] is False
    async with UnitOfWork() as uow:
        closed = [
            f for f in await uow.redteam.list_for_tender(world["tender"]) if f.target_id == a_id
        ]
    assert [f.resolution_source for f in closed] == ["system"]


async def test_an_edited_unsupported_claim_keeps_its_critical_finding_open():
    world = await review_world.bid()
    section = await _persist(world["tender"], _A, _N)
    a_id = (await _claim_ids(section))[_A]
    await _full_pass(world["tender"])

    await proposal_service.update_section_content(
        section, f"{_A[:-1]}, twice. {_N}", world["actor"]
    )
    async with UnitOfWork() as uow:
        claim = await uow.proposal.get_proposal_claim(a_id)
    assert claim is not None and claim.position_status == "edited"
    await _full_pass(world["tender"])

    assert (await _unsupported_findings(world["tender"]))[a_id] is False, "still open"


async def test_the_rejected_requirement_check_reads_current_claims_only():
    bid = await _versions()
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=bid.world["tender"],
            display_code="EXP-001",
            requirement_text="The bidder must show migrations.",
            normalized_text="the bidder must show migrations.",
            category="experience",
            mandatory=True,
            source_chunk_id=bid.world["chunk"],
            content_fingerprint=uuid.uuid4().hex,
        )
        for claim_id in (bid.old[_A], bid.new[_D], bid.new[_C]):
            await uow.proposal.link_claim_requirement(claim_id, requirement.id)
        await uow.commit()
    async with get_session() as session:
        await session.execute(
            update(Requirement)
            .where(Requirement.id == requirement.id)
            .values(rejected_at=func.now())
        )
        await session.commit()

    async with UnitOfWork() as uow:
        drafts = await redteam_checks.check_claims_addressing_rejected_requirements(
            uow, bid.world["tender"]
        )
    assert [d.target_id for d in drafts] == [bid.new[_C]]


class _RecordingSession:
    """Stands in for a neo4j session: records each statement's rows."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def run(self, query: str, **params: Any) -> "_RecordingSession":
        self.calls.append((query, params))
        return self

    async def single(self) -> dict[str, int]:
        return {"c": 0}

    def node_ids(self, label: str) -> set[str]:
        return {
            row["id"]
            for query, params in self.calls
            if f"MERGE (n:{label} " in query
            for row in params.get("rows", [])
        }


async def test_the_projector_projects_current_claims_only():
    bid = await _versions()
    # One employee named only on an earlier version's claim, one on a
    # current claim: the reach lookup answers as the projector projects.
    async with UnitOfWork() as uow:
        old_item, _ = await uow.knowledge.create_employee(
            organization_id=bid.world["org"],
            name="Avery Lin",
            content_fingerprint=uuid.uuid4().hex,
            title="Avery Lin",
        )
        new_item, _ = await uow.knowledge.create_employee(
            organization_id=bid.world["org"],
            name="Blake Moss",
            content_fingerprint=uuid.uuid4().hex,
            title="Blake Moss",
        )
        await uow.proposal.link_claim_employee(bid.old[_A], old_item.id)
        await uow.proposal.link_claim_employee(bid.new[_C], new_item.id)
        await uow.commit()

    session = _RecordingSession()
    async with UnitOfWork() as uow:
        await projector.project_tender(uow, session, bid.world["tender"])  # type: ignore[arg-type]
    assert session.node_ids("ProposalClaim") == {str(bid.new[_C]), str(bid.new[_N])}
    # Both section rows are still projected.
    assert len(session.node_ids("ProposalSection")) == 2

    async with UnitOfWork() as uow:
        assert await uow.knowledge.list_tender_ids_projecting(old_item.id) == []
        assert await uow.knowledge.list_tender_ids_projecting(new_item.id) == [bid.world["tender"]]
