"""PR 53: the few rows the citation and trace route tests seed again and
again: a bid, and a chunk on a new document of a given kind and place.

Rows are made through the repositories, as the other route tests seed
theirs. No file is stored: these tests read the rows, not the bytes. The
real parsers are exercised in tests/integration/
test_citation_location_by_format.py.
"""

import uuid

from tenderos_backend.db.models.document import Document, DocumentChunk
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.unit_of_work import UnitOfWork


async def new_bid(uow: UnitOfWork, org_id: str, name: str = "Cited bid") -> Tender:
    tender = Tender(organization_id=uuid.UUID(org_id), name=name)
    uow.session.add(tender)
    await uow.session.flush()
    return tender


async def chunk_on_new_document(
    uow: UnitOfWork,
    *,
    kind: str,
    filename: str,
    text: str,
    tender_id: uuid.UUID | None = None,
    organization_id: uuid.UUID | None = None,
    page_count: int | None = None,
    page_num: int | None = None,
    sheet_name: str | None = None,
    heading_path: list[str] | None = None,
) -> tuple[Document, DocumentChunk]:
    """A new document (on the bid when tender_id is given, in the library
    when organization_id is) holding one parsed chunk at the given place."""
    assert (tender_id is None) != (organization_id is None)
    document = await uow.documents.create(
        side="client" if tender_id is not None else "company",
        doc_type=kind,
        filename=filename,
        storage_key=f"test/{uuid.uuid4().hex}/{filename}",
        sha256=uuid.uuid4().hex,
        mime_type="application/octet-stream",
        file_size_bytes=1,
        tender_id=tender_id,
        organization_id=organization_id,
    )
    document.page_count = page_count
    chunk = await uow.documents.create_chunk(
        document_id=document.id,
        chunk_index=0,
        chunk_text=text,
        normalized_text=text.lower(),
        content_hash=uuid.uuid4().hex,
        page_num=page_num,
        sheet_name=sheet_name,
        heading_path=heading_path,
    )
    return document, chunk
