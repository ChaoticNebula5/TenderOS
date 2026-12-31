"""PR 51 (decision 0147): the compliance review's snapshot counts every entry
by status (gate_summary_service.compliance_review_summary's
`status_counts`), each of the six statuses present, with 0 when no entry
has it, in the order a tally lists them. Home shows it beside the open
compliance review ("3 met, 1 partly met, 1 clarification needed").

Real Postgres; the fixture is built like test_compliance_approval_race.py's
(this codebase's convention: copied, not imported).
"""

import uuid

import pytest
from tenderos_backend.db.models.compliance import COMPLIANCE_ENTRY_STATUSES
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import gate_summary_service

pytestmark = pytest.mark.asyncio


async def _tender_with_entries(*statuses: str, approved: tuple[int, ...] = ()) -> uuid.UUID:
    """One mandatory requirement and one entry per status. `approved` holds
    the positions, from 1, of the entries a person has approved."""
    async with get_session() as session:
        org = Organization(name=f"Status Counts {uuid.uuid4().hex[:8]} Org")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Status Counts")
        session.add(tender)
        await session.commit()
        tender_id = tender.id
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.docx",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            tender_id=tender_id,
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text="Bidders must comply.",
            normalized_text="bidders must comply.",
            content_hash=uuid.uuid4().hex,
        )
        for n, status in enumerate(statuses, start=1):
            requirement = await uow.requirements.create(
                tender_id=tender_id,
                display_code=f"REQ-{n:03d}",
                requirement_text=f"Bidders must comply with clause {n}.",
                normalized_text=f"bidders must comply with clause {n}.",
                category="eligibility",
                mandatory=True,
                source_chunk_id=chunk.id,
                content_fingerprint=uuid.uuid4().hex,
            )
            entry = await uow.compliance.create_compliance_entry(
                requirement_id=requirement.id, status=status
            )
            entry.human_approved = n in approved
        await uow.commit()
    return tender_id


async def _summary(tender_id: uuid.UUID) -> dict:
    async with UnitOfWork() as uow:
        return await gate_summary_service.compliance_review_summary(uow, tender_id)


async def test_every_entry_is_counted_under_its_status():
    tender_id = await _tender_with_entries(
        "fully_compliant",
        "fully_compliant",
        "clarification_required",
        "fully_compliant",
        "partially_compliant",
    )

    summary = await _summary(tender_id)

    assert summary["status_counts"] == {
        "fully_compliant": 3,
        "partially_compliant": 1,
        "non_compliant": 0,
        "clarification_required": 1,
        "evidence_unavailable": 0,
        "not_reviewed": 0,
    }
    assert list(summary["status_counts"]) == list(COMPLIANCE_ENTRY_STATUSES), "the tally's order"
    assert sum(summary["status_counts"].values()) == summary["compliance_entry_count"] == 5


async def test_a_bid_with_no_entries_counts_zero_of_each():
    tender_id = await _tender_with_entries()

    summary = await _summary(tender_id)

    assert summary["status_counts"] == dict.fromkeys(COMPLIANCE_ENTRY_STATUSES, 0)
    assert summary["needs_judgement_count"] == 0
    assert summary["met_needs_judgement_count"] == 0
    assert summary["not_checked_count"] == 0
    assert summary["blocking_count"] == 0


async def test_an_entry_not_met_and_not_approved_needs_judgement():
    """TenderOS's own answers to unchanged words. The met ones that need a
    person too, and the other counts, are tests/route/
    test_compliance_counts_agree.py's."""
    tender_id = await _tender_with_entries(
        "fully_compliant",
        "partially_compliant",
        "evidence_unavailable",
        "clarification_required",
        "non_compliant",
    )

    summary = await _summary(tender_id)

    assert summary["needs_judgement_count"] == 4


async def test_approving_an_answer_lowers_the_count_and_leaves_the_statuses():
    """The reason the count exists: the statuses are the same before and
    after an approval, so "four answers need you" made from them would not
    move."""
    statuses = (
        "fully_compliant",
        "partially_compliant",
        "evidence_unavailable",
        "clarification_required",
    )
    before = await _summary(await _tender_with_entries(*statuses))
    after = await _summary(await _tender_with_entries(*statuses, approved=(2, 3)))

    assert before["needs_judgement_count"] == 3
    assert after["needs_judgement_count"] == 1
    assert after["status_counts"] == before["status_counts"]


async def test_an_approved_met_answer_is_not_counted_twice_or_at_all():
    tender_id = await _tender_with_entries(
        "fully_compliant", "fully_compliant", "non_compliant", approved=(1,)
    )

    summary = await _summary(tender_id)

    assert summary["needs_judgement_count"] == 1
