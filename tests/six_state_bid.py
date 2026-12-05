"""One bid holding a document in each state extraction_state() names (PR 54,
decision 0150), with the amendment wording for each state that has it:

- not_parsed: one failed, one still queued;
- not_a_requirement_source: a parsed price sheet;
- no_text: a parsed amendment with no text;
- read: the RFP, fully read;
- partly_read: an annexure and an amendment, each with one part of two read;
- not_read: a notice and an amendment uploaded after the extraction.

Built with the real upload, parse and extraction node. Used by
tests/integration/test_readiness_unchanged.py (what readiness says about
this bid) and tests/route/test_document_extraction_state.py (what the
document reads say about it), so the two are checked over the same bid.

Helpers are copied from test_extraction_marks.py (this codebase's
convention for tests). Every value is fake.
"""

import io
import uuid
from dataclasses import replace

import docx
from openpyxl import Workbook
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.requirements import ExtractionOutput
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service
from tenderos_backend.orchestration.nodes import requirement_extraction
from tenderos_backend.orchestration.nodes.requirement_extraction import (
    requirement_extraction_node,
)
from tenderos_worker.jobs import ingestion as ingestion_job
from tenderos_worker.jobs.ingestion import parse_and_embed_document

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


async def _bid() -> tuple[uuid.UUID, uuid.UUID]:
    async with get_session() as session:
        org = Organization(name=f"Readiness Unchanged {uuid.uuid4().hex[:8]}")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Readiness Unchanged Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        return org.id, tender.id


def _docx(*paragraphs: str) -> bytes:
    document = docx.Document()
    for paragraph in paragraphs:
        document.add_paragraph(paragraph)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


async def _upload(
    org_id: uuid.UUID, tender_id: uuid.UUID, filename: str, *paragraphs: str
) -> uuid.UUID:
    document, _ = await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename=filename,
        content=_docx(*paragraphs),
        mime_type=_DOCX,
    )
    await parse_and_embed_document(str(document.id))
    return document.id


async def _upload_workbook(org_id: uuid.UUID, tender_id: uuid.UUID) -> uuid.UUID:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Pricing"
    sheet["A1"], sheet["B1"] = "Senior Engineer day rate", 1200
    buf = io.BytesIO()
    workbook.save(buf)
    document, _ = await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename="pricing_schedule.xlsx",
        content=buf.getvalue(),
        mime_type=_XLSX,
    )
    await parse_and_embed_document(str(document.id))
    return document.id


async def _unparsed(tender_id: uuid.UUID, filename: str, parse_status: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename=filename,
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/pdf",
            file_size_bytes=10,
            tender_id=tender_id,
        )
        await uow.documents.update_parse_status(document.id, parse_status)
        await uow.commit()
        return document.id


def _state(tender_id: uuid.UUID, run_id: uuid.UUID) -> dict:
    return {
        "tender_id": str(tender_id),
        "organization_id": str(uuid.uuid4()),
        "workflow_run_id": str(run_id),
        "langgraph_thread_id": str(run_id),
        "status": "extracting_requirements",
        "plan_version": 0,
        "active_gate_id": None,
        "revision_count": 0,
        "max_revisions": 2,
        "retry_budget_remaining": 10,
        "dispatch_task_ids": [],
        "completed_task_ids": [],
        "failed_task_ids": [],
        "unverified_requirement_ids": [],
        "open_critical_finding_ids": [],
        "changed_knowledge_item_ids": [],
        "readiness_report_id": None,
        "graph_projection_version": None,
        "degraded_stages": [],
    }


async def _extract(monkeypatch, tender_id: uuid.UUID) -> None:
    """Runs the real extraction node with a model that finds nothing, then
    ends the run. Every parsed chunk the bid holds now is marked read."""
    client = FakeLLMClient()
    client.set_fallback("requirement_extraction", ExtractionOutput, ExtractionOutput())
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
    monkeypatch.setattr(
        requirement_extraction, "_build_llm_client", lambda _organization_id: client
    )
    await requirement_extraction_node(_state(tender_id, run.id))
    async with UnitOfWork() as uow:
        await uow.workflow.update_run_status(run.id, "completed")
        await uow.commit()


async def _reprocess_with_one_more_part(
    monkeypatch, org_id: uuid.UUID, document_id: uuid.UUID
) -> None:
    """Processes the document again with a parser that finds one more
    passage, so one of its two parts is unread. The real parser is put back
    afterwards for the uploads that follow."""
    real_build_chunks = ingestion_job.build_chunks

    def one_more_chunk(blocks):
        drafts = real_build_chunks(blocks)
        added = "A passage a newer parser finds."
        return [
            *drafts,
            replace(
                drafts[-1],
                chunk_text=added,
                normalized_text=added.lower(),
                content_hash=uuid.uuid4().hex,
            ),
        ]

    monkeypatch.setattr(ingestion_job, "build_chunks", one_more_chunk)
    await document_service.reprocess_document(document_id, org_id, uuid.uuid4())
    await parse_and_embed_document(str(document_id))
    monkeypatch.setattr(ingestion_job, "build_chunks", real_build_chunks)


async def build_six_state_bid(
    monkeypatch, bid: tuple[uuid.UUID, uuid.UUID] | None = None
) -> tuple[uuid.UUID, uuid.UUID, dict[str, uuid.UUID]]:
    """The bid described in this module's docstring. Returns the
    organization, the bid, and each document's id by a short name. `bid`:
    an (organization, bid) that exists already (a route test's, which has
    members); a new bare one is made without it."""
    org_id, tender_id = bid if bid is not None else await _bid()
    ids: dict[str, uuid.UUID] = {}
    ids["read"] = await _upload(org_id, tender_id, "rfp.docx", "The bidder must be registered.")
    ids["partly_read"] = await _upload(
        org_id, tender_id, "annexure_a.docx", "The bidder must list three projects."
    )
    ids["partly_read_amendment"] = await _upload(
        org_id, tender_id, "amendment_1.docx", "Clause 2 now asks for four projects."
    )
    await _extract(monkeypatch, tender_id)
    await _reprocess_with_one_more_part(monkeypatch, org_id, ids["partly_read"])
    await _reprocess_with_one_more_part(monkeypatch, org_id, ids["partly_read_amendment"])
    ids["not_read"] = await _upload(
        org_id, tender_id, "notice.docx", "Clause 4 now asks for five projects."
    )
    ids["not_read_amendment"] = await _upload(
        org_id, tender_id, "amendment_2.docx", "Clause 5 is withdrawn."
    )
    ids["no_text"] = await _upload(org_id, tender_id, "addendum_3.docx")
    ids["not_a_requirement_source"] = await _upload_workbook(org_id, tender_id)
    ids["failed"] = await _unparsed(tender_id, "scan.pdf", "failed")
    ids["queued"] = await _unparsed(tender_id, "late.pdf", "queued")
    return org_id, tender_id, ids
