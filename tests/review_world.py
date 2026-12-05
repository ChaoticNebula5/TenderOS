"""PR 55 (decision 0151): the small bid the review-writer tests share
(tests/integration/test_review_repeats.py and test_requirement_restore.py).

A registered person who is their organization's admin, one bid, and one
chunk every requirement cites. The readers return what those tests count:
the audit rows written for a target, oldest first, and the bid's state
version. Not a test module. Every value is fake.
"""

import uuid
from datetime import date

from sqlalchemy import select
from tenderos_backend.core.bid_facts import Due
from tenderos_backend.core.ist import end_of_day_ist
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.auth_service import register
from tenderos_backend.domain.services.tender_service import create_tender

TEXT = "The bidder shall have ten years of experience."


async def bid() -> dict[str, uuid.UUID]:
    """org, actor (a real user, the org's admin), tender and chunk."""
    registered = await register(
        email=f"{uuid.uuid4().hex}@example.com",
        password=uuid.uuid4().hex,
        organization_name="Review Org",
        display_name="Test User",
    )
    tender = await create_tender(
        organization_id=registered.organization.id,
        name="Review Bid",
        created_by=registered.user.id,
        due=Due(at=end_of_day_ist(date(2027, 1, 15)), time_set=False),
    )
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.txt",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="text/plain",
            file_size_bytes=10,
            tender_id=tender.id,
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text=TEXT,
            normalized_text=TEXT.lower(),
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()
    return {
        "org": registered.organization.id,
        "actor": registered.user.id,
        "tender": tender.id,
        "chunk": chunk.id,
    }


async def requirement(
    world: dict[str, uuid.UUID], text: str = TEXT, *, mandatory: bool = True
) -> uuid.UUID:
    async with UnitOfWork() as uow:
        created = await uow.requirements.create(
            tender_id=world["tender"],
            display_code=f"EXP-{uuid.uuid4().hex[:6]}",
            requirement_text=text,
            normalized_text=text.lower(),
            category="experience",
            mandatory=mandatory,
            source_chunk_id=world["chunk"],
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return created.id


async def stored(requirement_id: uuid.UUID) -> Requirement:
    async with get_session() as session:
        found = await session.get(Requirement, requirement_id)
        assert found is not None
        return found


async def requirement_count(tender_id: uuid.UUID) -> int:
    """Every requirement row of the bid, set-aside ones included."""
    async with get_session() as session:
        result = await session.execute(
            select(Requirement.id).where(Requirement.tender_id == tender_id)
        )
        return len(result.scalars().all())


async def audit_rows(target_id: uuid.UUID) -> list[AuditEvent]:
    """Every audit row written for this target, oldest first."""
    async with get_session() as session:
        result = await session.execute(
            select(AuditEvent)
            .where(AuditEvent.target_id == target_id)
            .order_by(AuditEvent.created_at, AuditEvent.id)
        )
        return list(result.scalars().all())


async def version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        assert tender is not None
        return tender.state_version
