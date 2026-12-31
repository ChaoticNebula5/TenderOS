"""A bid, certificates and TenderOS's answers, for the tests of what an answer
rests on, what a person does with it and what is said of it
(test_compliance_proof_*.py, test_compliance_old_page.py and those beside
them).

check() is one evaluation without its two outside parts, the search and the
model call: the product's own prepare, materialize, sufficiency and persist
run on the certificates the test names. proof() reads the junction table
itself, so a fault in the product's reads cannot hide one in its writes.
Not a test module. Every value is fake.
"""

import uuid
from dataclasses import dataclass
from datetime import date, timedelta

from readiness_facts import add_parsed_document, mark_chunks_read
from sqlalchemy import select, text, update
from tenderos_backend.agents.knowledge.retrieval import KnowledgeSearchResult
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.core.evidence_validity import today_utc
from tenderos_backend.core.ist import end_of_day_ist
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.models.knowledge import KnowledgeItem
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import compliance_service, requirement_service
from tenderos_backend.domain.services.compliance_service import (
    MaterializedEvidence,
    PreparedEvidence,
    SufficiencyResult,
)

TODAY = today_utc()
WORDS = "The bidder shall hold a valid ISO 27001 certificate."
MET = "fully_compliant"
NOT_MET = "non_compliant"
NO_PROOF_FOUND = "evidence_unavailable"


@dataclass(frozen=True)
class Bid:
    org: uuid.UUID
    tender: uuid.UUID
    chunk: uuid.UUID


async def new_bid(due: date | None = None, *, org_id: uuid.UUID | None = None) -> Bid:
    """`org_id`: a company that exists already (a route test's, which has
    members); a new bare one is made without it."""
    async with get_session() as session:
        if org_id is None:
            org = Organization(name="Proof Org")
            session.add(org)
            await session.flush()
            org_id = org.id
        tender = Tender(
            organization_id=org_id,
            name="Proof Bid",
            submission_due_at=end_of_day_ist(due or TODAY + timedelta(days=30)),
        )
        session.add(tender)
        await session.commit()
        tender_id = tender.id
    document_id = await add_parsed_document(tender_id)
    async with UnitOfWork() as uow:
        chunk = await uow.documents.create_chunk(
            document_id=document_id,
            chunk_index=900,
            chunk_text=WORDS,
            normalized_text=WORDS.lower(),
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()
    await mark_chunks_read(tender_id)
    return Bid(org_id, tender_id, chunk.id)


async def requirement(bid: Bid, code: str = "ELG-001", *, mandatory: bool = True) -> uuid.UUID:
    async with UnitOfWork() as uow:
        row = await uow.requirements.create(
            tender_id=bid.tender,
            display_code=code,
            requirement_text=WORDS,
            normalized_text=WORDS.lower(),
            category="eligibility",
            mandatory=mandatory,
            source_chunk_id=bid.chunk,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return row.id


async def certificate(bid: Bid, title: str, days_left: int = 400) -> uuid.UUID:
    async with UnitOfWork() as uow:
        item, _ = await uow.knowledge.create_certification(
            organization_id=bid.org,
            title=title,
            content_fingerprint=uuid.uuid4().hex,
            valid_until=TODAY + timedelta(days=days_left),
        )
        await uow.commit()
        return item.id


async def run_out(*item_ids: uuid.UUID) -> None:
    """Each certificate's last day was yesterday."""
    async with get_session() as session:
        await session.execute(
            update(KnowledgeItem)
            .where(KnowledgeItem.id.in_(item_ids))
            .values(valid_until=TODAY - timedelta(days=1))
        )
        await session.commit()


async def offered(bid: Bid, certificates: list[uuid.UUID]) -> list[PreparedEvidence]:
    """What the search found, as the model is offered it: evidence_1 is the
    first certificate named."""
    return await compliance_service.prepare_evidence_candidates(
        [
            KnowledgeSearchResult(
                knowledge_item_id=item_id,
                item_type="certification",
                title="Certificate",
                excerpt="ISO 27001, a made up excerpt.",
                document_id=uuid.uuid4(),
                chunk_id=bid.chunk,
                page_num=None,
                heading_path=None,
                fusion_score=0.5,
                rerank_score=0.9,
            )
            for item_id in certificates
        ]
    )


async def answer(
    bid: Bid, status: str, certificates: list[uuid.UUID], *, asks: str | None = None
) -> tuple[ComplianceProposal, SufficiencyResult, list[MaterializedEvidence]]:
    """An answer citing these certificates, and asking the client this, ready
    to be persisted."""
    prepared = await offered(bid, certificates)
    proposal = ComplianceProposal(
        status=status,
        evidence_refs=[p.label for p in prepared],
        confidence=0.5,
        reasoning_summary="TenderOS: a made up reason.",
        clarification_required=asks is not None,
        clarification_question=asks,
    )
    materialized = await compliance_service.materialize_evidence(
        bid.tender, prepared, proposal.evidence_refs
    )
    sufficiency = compliance_service.enforce_evidence_sufficiency(proposal, materialized)
    return proposal, sufficiency, materialized


async def check(
    bid: Bid,
    requirement_id: uuid.UUID,
    status: str,
    certificates: list[uuid.UUID],
    *,
    words: str = WORDS,
    asks: str | None = None,
) -> uuid.UUID:
    """TenderOS answers, citing these certificates. Returns the entry's id."""
    entry = await compliance_service.persist_compliance_decision(
        requirement_id, *await answer(bid, status, certificates, asks=asks), evaluated_text=words
    )
    return entry.id


async def join(bid: Bid, *requirement_ids: uuid.UUID) -> None:
    """A person joins these into the first, whose words stay."""
    await requirement_service.merge_requirements(
        list(requirement_ids), WORDS, "eligibility", True, bid.org, uuid.uuid4()
    )


async def reword(bid: Bid, requirement_id: uuid.UUID, words: str) -> None:
    """A person edits the requirement's words."""
    await requirement_service.patch_requirement(
        requirement_id, bid.org, uuid.uuid4(), requirement_text=words
    )


async def proof(entry_id: uuid.UUID) -> tuple[list[str], list[str]]:
    """The titles of what the answer in effect rests on, and of what
    TenderOS's latest answer cites, each in alphabetical order."""
    async with get_session() as session:
        rows = (
            await session.execute(
                text(
                    "SELECT k.title, ce.in_effect, ce.cited_by_latest "
                    "FROM compliance_evidence ce "
                    "JOIN evidence_links l ON l.id = ce.evidence_link_id "
                    "JOIN knowledge_items k ON k.id = l.knowledge_item_id "
                    "WHERE ce.compliance_entry_id = :id ORDER BY k.title"
                ),
                {"id": entry_id},
            )
        ).all()
    return [r.title for r in rows if r.in_effect], [r.title for r in rows if r.cited_by_latest]


async def stored(entry_id: uuid.UUID) -> ComplianceEntry:
    async with get_session() as session:
        found = await session.get(ComplianceEntry, entry_id)
        assert found is not None
        return found


async def acts(entry_id: uuid.UUID) -> list[tuple[str, str]]:
    """The action and the actor of every audit row about this answer, oldest
    first."""
    async with get_session() as session:
        found = await session.execute(
            select(AuditEvent.action, AuditEvent.actor_id)
            .where(AuditEvent.target_id == entry_id)
            .order_by(AuditEvent.created_at, AuditEvent.id)
        )
        return [(row.action, row.actor_id) for row in found]


async def state_version(bid: Bid) -> int:
    async with get_session() as session:
        found = await session.execute(select(Tender.state_version).where(Tender.id == bid.tender))
        return found.scalar_one()
