"""PR 57b: the pieces the replace, remove and reconcile tests share. Not a
test module. Every value is fake.

- A parser stand-in (install_parser): the ingestion job's own code runs,
  with the parser's output and the embedding model substituted, so each
  parse holds exactly the paragraphs a case names (test_chunk_reconcile.py
  does the same).
- A bid with a member who is its organization's admin (bid), a document
  uploaded and parsed through the real service and job (parsed_document),
  and the paragraphs by name (chunks).
- The services the replace and remove routes call (replace, remove), with
  the caller allowed to leave any kind unless a test says otherwise.
"""

import uuid
from collections.abc import Callable

from sqlalchemy import select
from tenderos_backend.db.models.document import CHUNK_ORIGIN_SYNTHETIC, Document, DocumentChunk
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service
from tenderos_backend.ingestion.chunk import ChunkDraft, content_hash_for, normalize_text
from tenderos_worker.jobs import ingestion as ingestion_job
from tenderos_worker.jobs.ingestion import parse_and_embed_document

VECTOR = [0.25] * 384
PDF = "application/pdf"

TEXT = {
    "A": "Bidders must submit a signed covering letter.",
    "B": "The bid security is two per cent of the bid value.",
    "C": "Bids are valid for one hundred and eighty days.",
    "D": "The project manager holds a PMP certification.",
    "E": "A site visit is held on the tenth of the month.",
    "F": "Late bids are returned unopened.",
    "X": "The bidder's annual turnover exceeds five crore rupees.",
}


def draft(name: str, page: int) -> ChunkDraft:
    normalized = normalize_text(TEXT[name])
    return ChunkDraft(
        chunk_text=TEXT[name],
        normalized_text=normalized,
        content_hash=content_hash_for(normalized, page),
        page_num=page,
        sheet_name=None,
        cell_range=None,
        heading_path=[],
        token_count=len(normalized.split()),
    )


def drafts(names: str) -> list[ChunkDraft]:
    """One draft per paragraph name, each on its own page from 1."""
    return [draft(name, page) for page, name in enumerate(names, start=1)]


def install_parser(monkeypatch, names: str = "ABCDEF") -> dict[str, list[ChunkDraft]]:
    """Every parse from now returns `current["drafts"]`, with a fixed
    vector. Change the drafts between parses through the returned dict."""
    current: dict[str, list[ChunkDraft]] = {"drafts": drafts(names)}

    async def fixed_embed(texts):
        return [VECTOR for _ in texts]

    monkeypatch.setattr(ingestion_job, "_extract_blocks", lambda filename, content: ([], 1, None))
    monkeypatch.setattr(ingestion_job, "build_chunks", lambda blocks: list(current["drafts"]))
    monkeypatch.setattr(ingestion_job, "embed_texts", fixed_embed)
    return current


def pdf(tag: str) -> bytes:
    """A small file the upload's checks accept as a PDF; `tag` makes its
    bytes (and so its hash) its own."""
    return f"%PDF-1.7\n{tag}\n%%EOF\n".encode()


async def parse(document_id: uuid.UUID) -> None:
    """The ingestion job, as the outbox would run it after an upload or a
    replace; a completed run is reopened first, as reprocess does."""
    async with UnitOfWork() as uow:
        await uow.documents.reopen_completed_ingestion_runs(document_id)
        await uow.commit()
    await parse_and_embed_document(str(document_id))


async def parsed_document(
    world: dict[str, uuid.UUID],
    tag: str,
    *,
    filename: str = "rfp.pdf",
    kind: str | None = None,
) -> uuid.UUID:
    """A bid document uploaded through the service and parsed by the job."""
    document, is_new = await document_service.create_document(
        tender_id=world["tender"],
        organization_id=world["org"],
        actor_user_id=world["actor"],
        filename=filename,
        content=pdf(tag),
        mime_type=PDF,
        doc_type=kind,
        kind_chosen=kind is not None,
    )
    assert is_new
    await parse(document.id)
    return document.id


async def chunks(document_id: uuid.UUID) -> dict[str, DocumentChunk]:
    """Every parsed chunk of the document by the paragraph it holds."""
    async with get_session() as session:
        rows = (
            (
                await session.execute(
                    select(DocumentChunk).where(
                        DocumentChunk.document_id == document_id,
                        DocumentChunk.origin != CHUNK_ORIGIN_SYNTHETIC,
                    )
                )
            )
            .scalars()
            .all()
        )
    return {next(n for n, text in TEXT.items() if text == row.chunk_text): row for row in rows}


async def document(document_id: uuid.UUID) -> Document | None:
    async with get_session() as session:
        return await session.get(Document, document_id)


def _anyone(kind: str) -> bool:
    return True


async def replace(
    world: dict[str, uuid.UUID],
    document_id: uuid.UUID,
    tag: str,
    *,
    filename: str = "rfp.pdf",
    kind: str | None = None,
    may_leave: Callable[[str], bool] = _anyone,
) -> tuple[Document, bool]:
    """The replace route's service, with a PDF whose bytes are `tag`'s."""
    replaced = await document_service.replace_document(
        document_id,
        world["org"],
        world["actor"],
        filename=filename,
        content=pdf(tag),
        mime_type=PDF,
        kind=kind,
        may_leave=may_leave,
    )
    assert replaced is not None
    return replaced


async def remove(
    world: dict[str, uuid.UUID],
    document_id: uuid.UUID,
    *,
    may_leave: Callable[[str], bool] = _anyone,
) -> bool:
    return await document_service.remove_document(
        document_id, world["org"], world["actor"], may_leave=may_leave
    )
