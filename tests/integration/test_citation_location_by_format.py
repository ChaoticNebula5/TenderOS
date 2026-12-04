"""PR 53 (decision 0149): where a citation says its text is, for each file
format, through the real upload, the real parsers and the real chunker.

What ingestion records is what the format has:
- a PDF: the page, and the document's page count (for "Page 2 of 3");
- an Excel file: the sheet;
- a Word file: the headings above the text, outermost first, and an empty
  list for text under no heading. No page: a .docx has none until it is
  laid out, and python-docx does not lay out.
A citation never has both a page and a sheet, and a page count only where
it has a page.

Two PDFs of different lengths are read together, so a page count taken from
the wrong document shows.
"""

import importlib.util
import io
import uuid
from pathlib import Path

import docx
import pytest
from _helpers import register_org_and_tender
from all_text import ALL_TEXT
from openpyxl import Workbook
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service
from tenderos_backend.domain.services.cited_sources import CitedSource, cited_sources_in_uow
from tenderos_worker.jobs.ingestion import parse_and_embed_document

pytestmark = pytest.mark.asyncio

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
_spec = importlib.util.spec_from_file_location(
    "synthetic_common", REPO_ROOT / "scripts" / "synthetic_common.py"
)
assert _spec is not None and _spec.loader is not None
synthetic_common = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(synthetic_common)

_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _word_file() -> bytes:
    document = docx.Document()
    document.add_paragraph("This annexure sets out the staffing the contract needs.")
    document.add_heading("Scope", level=1)
    document.add_heading("Staffing", level=2)
    document.add_paragraph("The bidder shall deploy one resident engineer for the full term.")
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


def _excel_file() -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Rates"
    sheet["A1"], sheet["B1"] = "Item", "Monthly rate"
    sheet["A2"], sheet["B2"] = "Resident engineer", 250000
    summary = workbook.create_sheet("Summary")
    summary["A1"], summary["B1"] = "Grand total", 3000000
    buf = io.BytesIO()
    workbook.save(buf)
    return buf.getvalue()


async def _ingested(tender_id, org_id, filename: str, content: bytes, mime: str) -> uuid.UUID:
    document, _ = await document_service.create_document(
        tender_id=tender_id,
        organization_id=org_id,
        actor_user_id=uuid.uuid4(),
        filename=filename,
        content=content,
        mime_type=mime,
    )
    await parse_and_embed_document(str(document.id))
    return document.id


async def _sources_of(document_id: uuid.UUID) -> list[CitedSource]:
    async with UnitOfWork() as uow:
        chunks = await uow.documents.list_chunks_for_document(document_id)
        sources = await cited_sources_in_uow(
            uow, [chunk.id for chunk in chunks], access=ALL_TEXT, with_text=True
        )
    assert chunks, "the parser made no chunk"
    return [sources[chunk.id] for chunk in chunks]


async def test_each_format_has_its_own_place_and_never_anothers():
    registered, tender = await register_org_and_tender(
        f"{uuid.uuid4().hex}@example.com", f"Formats {uuid.uuid4().hex[:8]}", "Formats bid"
    )
    org_id = registered.organization.id
    long_pdf = await _ingested(
        tender.id,
        org_id,
        "rfp-volume-1.pdf",
        synthetic_common.native_pdf(
            [
                ["Instructions to bidders."],
                ["The bidder shall hold a valid registration."],
                ["Bids are opened in public."],
            ]
        ),
        "application/pdf",
    )
    short_pdf = await _ingested(
        tender.id,
        org_id,
        "rfp-notice.pdf",
        synthetic_common.native_pdf([["Notice inviting tender for a metro depot."]]),
        "application/pdf",
    )
    word = await _ingested(tender.id, org_id, "annexure-staffing.docx", _word_file(), _DOCX)
    excel = await _ingested(tender.id, org_id, "boq-rates.xlsx", _excel_file(), _XLSX)

    long_sources = await _sources_of(long_pdf)
    assert {s.page_num for s in long_sources} == {1, 2, 3}
    assert {s.page_count for s in long_sources} == {3}
    by_page = {s.page_num: s.text for s in long_sources}
    assert "valid registration" in by_page[2]

    short_sources = await _sources_of(short_pdf)
    assert [(s.page_num, s.page_count) for s in short_sources] == [(1, 1)]

    for source in long_sources + short_sources:
        assert (source.sheet_name, source.heading_path) == (None, [])
        assert source.document_kind == "rfp"

    word_sources = await _sources_of(word)
    assert {tuple(s.heading_path) for s in word_sources} == {(), ("Scope", "Staffing")}
    under_heading = [s for s in word_sources if s.heading_path]
    assert all("resident engineer" in s.text for s in under_heading)
    for source in word_sources:
        assert (source.page_num, source.page_count, source.sheet_name) == (None, None, None)
        assert source.document_filename == "annexure-staffing.docx"

    excel_sources = await _sources_of(excel)
    assert {s.sheet_name for s in excel_sources} == {"Rates", "Summary"}
    for source in excel_sources:
        assert (source.page_num, source.page_count, source.heading_path) == (None, None, [])
        assert source.document_kind == "pricing_workbook"

    for source in long_sources + short_sources + word_sources + excel_sources:
        assert source.page_num is None or source.sheet_name is None
        assert (source.page_count is None) == (source.page_num is None)
        assert source.text_withheld is False and source.text
