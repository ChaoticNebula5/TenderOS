"""PR 63: a bid whose proposal claims cite requirements, for the
claim_regrounding tests (the writers, the job and the two-connection runs),
and check_claims_again, for a route test whose sign-off follows a compliance
write.

One registered person (an admin), one bid, one document with three chunks,
and three requirements made through extraction's own persist, so their keys
and citations are the ones a merge and a split move. A valid, verified
evidence link the claims cite, so a compliance claim's grounding turns only
on its requirement's approved status: grounded while that is affirmative,
needs_review otherwise. Every value is made up. Not a test module.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime

from claim_rows import NOT_LOCATED
from sqlalchemy import func, select, update
from tenderos_backend.core.bid_facts import Due
from tenderos_backend.core.ist import end_of_day_ist
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.models.proposal import ProposalClaim
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import EVENT_COMPLIANCE_ANSWER_CHANGED
from tenderos_backend.domain.services.auth_service import register
from tenderos_backend.domain.services.claim_regrounding import CLAIM_REGROUNDING_KIND
from tenderos_backend.domain.services.requirement_service import (
    RequirementDraft,
    persist_extraction_results,
)
from tenderos_backend.domain.services.tender_service import create_tender
from tenderos_worker.jobs.operations import run_operation

FIRST = "The bidder shall hold a valid tax clearance certificate."
SECOND = "The bidder shall be registered for VAT."
THIRD = "The bidder shall hold an ISO 9001 certificate."


@dataclass
class Bid:
    org: uuid.UUID
    actor: uuid.UUID
    tender: uuid.UUID
    document: uuid.UUID
    chunks: dict[int, uuid.UUID]
    requirements: list[uuid.UUID]
    evidence: uuid.UUID
    # The admin's bearer token, for a test that goes through the API.
    token: str
    section: uuid.UUID | None = None


async def make_bid(name: str = "Regrounding") -> Bid:
    registered = await register(
        email=f"{uuid.uuid4().hex}@example.com",
        password=uuid.uuid4().hex,
        organization_name=f"{name} Org",
        display_name="Test Admin",
    )
    org_id, actor_id = registered.organization.id, registered.user.id
    tender = await create_tender(
        organization_id=org_id,
        name=f"{name} Bid",
        created_by=actor_id,
        due=Due(at=end_of_day_ist(date(2026, 12, 31)), time_set=False),
    )
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.docx",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            tender_id=tender.id,
        )
        chunks = {}
        for index, body in ((0, FIRST), (1, SECOND), (2, THIRD)):
            chunk = await uow.documents.create_chunk(
                document_id=document.id,
                chunk_index=index,
                chunk_text=body,
                normalized_text=" ".join(body.split()),
                content_hash=uuid.uuid4().hex,
                page_num=1,
            )
            chunks[index] = chunk.id
        evidence = await uow.compliance.create_evidence_link(
            tender_id=tender.id,
            source_kind="document_excerpt",
            content_fingerprint=uuid.uuid4().hex,
            source_chunk_id=chunks[0],
            excerpt="A tax clearance certificate is attached.",
            verified=True,
            validity_status="valid",
        )
        await uow.commit()
    drafts = [
        RequirementDraft(
            requirement_text=text,
            category="eligibility",
            mandatory=True,
            source_chunk_id=chunks[index],
            document_id=document.id,
        )
        for index, text in ((0, FIRST), (1, SECOND), (2, THIRD))
    ]
    requirements = [r.id for r in await persist_extraction_results(tender.id, drafts)]
    return Bid(
        org=org_id,
        actor=actor_id,
        tender=tender.id,
        document=document.id,
        chunks=chunks,
        requirements=requirements,
        evidence=evidence.id,
        token=registered.access_token,
    )


async def make_entry(
    requirement_id: uuid.UUID, status: str = "fully_compliant", approved: bool = True
) -> uuid.UUID:
    """A compliance entry written by hand (no bump, no event): the starting
    state a test then changes through a real writer."""
    async with UnitOfWork() as uow:
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement_id, status=status
        )
        await uow.compliance.update_compliance_entry(
            entry.id, human_approved=approved, decided_by="analysis"
        )
        await uow.commit()
        return entry.id


async def make_claim(
    bid: Bid,
    *requirement_ids: uuid.UUID,
    grounding_status: str = "grounded",
    claim_type: str = "compliance",
    is_factual: bool = True,
) -> uuid.UUID:
    """A current claim, citing the bid's evidence link and these
    requirements, stored with this status (no bump)."""
    async with UnitOfWork() as uow:
        if bid.section is None:
            section = await uow.proposal.create_proposal_section(
                tender_id=bid.tender, section_name="Eligibility"
            )
            bid.section = section.id
        claim = await uow.proposal.create_proposal_claim(
            section_id=bid.section,
            claim_text=f"We comply. {uuid.uuid4().hex[:6]}",
            claim_type=claim_type,
            is_factual=is_factual,
            grounding_status=grounding_status,
            content_fingerprint=uuid.uuid4().hex,
            **NOT_LOCATED,
        )
        await uow.proposal.link_claim_evidence(claim.id, bid.evidence)
        for requirement_id in requirement_ids:
            await uow.proposal.link_claim_requirement(claim.id, requirement_id)
        await uow.commit()
        return claim.id


async def retire_claim(claim_id: uuid.UUID) -> None:
    async with get_session() as session:
        await session.execute(
            update(ProposalClaim)
            .where(ProposalClaim.id == claim_id)
            .values(retired_at=datetime.now(UTC), span_start=None, span_end=None)
        )
        await session.commit()


async def grounding(claim_id: uuid.UUID) -> str:
    async with UnitOfWork() as uow:
        claim = await uow.proposal.get_proposal_claim(claim_id)
        assert claim is not None
        return claim.grounding_status


async def version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        assert tender is not None
        return tender.state_version


async def regroundings(tender_id: uuid.UUID) -> list[AsyncOperation]:
    """The bid's claim_regrounding operations, oldest first."""
    async with get_session() as session:
        rows = await session.execute(
            select(AsyncOperation)
            .where(
                AsyncOperation.tender_id == tender_id,
                AsyncOperation.kind == CLAIM_REGROUNDING_KIND,
            )
            .order_by(AsyncOperation.created_at, AsyncOperation.id)
        )
        return list(rows.scalars().all())


async def check_claims_again(tender_id: uuid.UUID) -> None:
    """Runs the bid's queued claim_regrounding check as the operations worker
    would, for a test where no worker runs and a compliance write has just
    queued it (the sign-off is refused while it is queued). Exactly one is
    queued, and it succeeds."""
    [queued] = [op for op in await regroundings(tender_id) if op.status == "queued"]
    await run_operation(str(queued.id))
    assert [op.status for op in await regroundings(tender_id) if op.id == queued.id] == [
        "succeeded"
    ]


async def answer_changes(tender_id: uuid.UUID) -> list[dict]:
    """The bid's ComplianceAnswerChanged payloads, in the order written."""
    async with get_session() as session:
        rows = await session.execute(
            select(OutboxEvent.payload)
            .where(
                OutboxEvent.aggregate_id == tender_id,
                OutboxEvent.event_type == EVENT_COMPLIANCE_ANSWER_CHANGED,
            )
            .order_by(OutboxEvent.created_at, OutboxEvent.id)
        )
        return list(rows.scalars().all())


async def count_events(event_type: str, aggregate_id: uuid.UUID) -> int:
    async with get_session() as session:
        return (
            await session.execute(
                select(func.count())
                .select_from(OutboxEvent)
                .where(
                    OutboxEvent.event_type == event_type,
                    OutboxEvent.aggregate_id == aggregate_id,
                )
            )
        ).scalar_one()
