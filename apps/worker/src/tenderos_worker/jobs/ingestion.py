import logging
import uuid
from datetime import UTC, datetime

from tenderos_backend.db.models.document import CHUNK_ORIGIN_PARSED, DocumentChunk
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.ingestion_failures import (
    BEING_READ,
    ReparseWhileBeingReadError,
    Stage,
    UnsupportedDocumentTypeError,
)
from tenderos_backend.domain.requirement_source import TEXT_GONE
from tenderos_backend.domain.services import requirement_service
from tenderos_backend.ingestion.chunk import ChunkDraft, ExtractedBlock, build_chunks
from tenderos_backend.ingestion.embed import embed_texts
from tenderos_backend.ingestion.parse_docx import parse_docx
from tenderos_backend.ingestion.parse_pdf import parse_pdf
from tenderos_backend.ingestion.parse_xlsx import parse_xlsx

from tenderos_worker.jobs.ingestion_failure_mapping import failure_code

logger = logging.getLogger(__name__)

# Bumping this creates a new document_ingestion_runs row (its UNIQUE is
# (document_id, parser_version)) rather than colliding with a prior run's
# history - the same "no real signal to version against yet" reasoning B3
# used for _STUB_PROMPT_BUNDLE_VERSION.
PARSER_VERSION = "b4-v1"


def _extract_blocks(
    filename: str, content: bytes
) -> tuple[list[ExtractedBlock], int | None, int | None]:
    """The file's blocks, its page count (a PDF) and its sheet count (a
    workbook, PR 54); each count is None for the other types."""
    extension = filename[filename.rfind(".") :].lower() if "." in filename else ""
    if extension == ".pdf":
        blocks, page_count = parse_pdf(content)
        return blocks, page_count, None
    if extension == ".docx":
        return parse_docx(content), None, None
    if extension == ".xlsx":
        blocks, sheet_count = parse_xlsx(content)
        return blocks, None, sheet_count
    raise UnsupportedDocumentTypeError(f"Unsupported document extension: {extension!r}")


async def _persist_chunks(
    uow: UnitOfWork, document_id: uuid.UUID, drafts: list[ChunkDraft], embeddings: list[list[float]]
) -> None:
    """Reconcile a new parse with the document's parsed chunks (PR 57b; major
    finding #9 and plan item 83 before it).

    A chunk row is never deleted. Every other table that names a chunk by id
    (a requirement's source and citations, a submission item, a role, an
    evidence link, a knowledge item) keeps naming the same row whatever the
    new parse holds. Before PR 57b a chunk the new parse no longer produced
    was deleted: that failed on a requirement's source for ever (PR 54's
    known limitation) and silently took citations and evidence with it.

    1. Read the document's parsed rows, retired ones too. Synthetic chunks
       (a finding's note, a certification row) were never in the file, so
       the parse never touches them.
    2. Match each draft to a row by content_hash. A retired row matched here
       is brought back: the same row, the same id.
    3. Match what is left by text alone, each row once, in reading order.
       content_hash covers the place as well as the text, so a paragraph
       that only moved has a new hash; this keeps its row and every pointer
       at it, and gives it the new place and hash.
    4. Park every parsed row at -(index + 1) (park_parsed_chunks), then
       write the matched rows' new text, retire the rows nothing matched
       (a time, no vector), and insert the drafts nothing matched at their
       final index.
    5. Number them: live rows 0 to n-1 in the new reading order, retired
       rows from n in their previous order. No row ever meets another's
       index on the way, whatever moved.
    6. For a bid's document, settle the source marks of the requirements
       whose primary source was retired here (text_gone began) or brought
       back (nothing began; a mark whose cause ended is cleared or moved).

    A bid's document is reconciled under the bid's requirement-set lock,
    the lock requirement extraction takes while it freezes the documents it
    will read. Holding it, the reconcile refuses a document on a running
    extraction's list (ReparseWhileBeingReadError, D20): a retry of that
    extraction must read the chunks it began with. It refuses before it
    writes anything.
    """
    document = await uow.documents.get(document_id)
    tender_id = document.tender_id if document is not None else None
    if tender_id is not None:
        await uow.requirements.lock_tender_requirements(tender_id)
        if document_id in await uow.workflow.documents_being_read(tender_id):
            raise ReparseWhileBeingReadError()

    rows = await uow.documents.list_chunks_for_document(
        document_id, origin=CHUNK_ORIGIN_PARSED, include_retired=True
    )
    was_retired = {row.id for row in rows if row.retired_at is not None}

    # 2 and 3: which row each draft is.
    matched: dict[int, DocumentChunk] = {}
    used: set[uuid.UUID] = set()
    by_hash = {row.content_hash: row for row in rows}
    for position, draft in enumerate(drafts):
        row = by_hash.get(draft.content_hash)
        if row is not None and row.id not in used:
            matched[position] = row
            used.add(row.id)
    by_text: dict[str, list[DocumentChunk]] = {}
    for row in rows:  # index order: reading order of the parse that made them
        if row.id not in used:
            by_text.setdefault(row.normalized_text, []).append(row)
    for position, draft in enumerate(drafts):
        if position in matched:
            continue
        candidates = by_text.get(draft.normalized_text)
        if candidates:
            row = candidates.pop(0)
            matched[position] = row
            used.add(row.id)

    # 4: park, write, retire, insert.
    await uow.documents.park_parsed_chunks(document_id)
    numbered: list[tuple[DocumentChunk, int]] = []
    for position, (draft, embedding) in enumerate(zip(drafts, embeddings, strict=True)):
        row = matched.get(position)
        if row is not None:
            await uow.documents.revise_chunk(
                row,
                chunk_text=draft.chunk_text,
                normalized_text=draft.normalized_text,
                content_hash=draft.content_hash,
                page_num=draft.page_num,
                sheet_name=draft.sheet_name,
                cell_range=draft.cell_range,
                heading_path=draft.heading_path,
                token_count=draft.token_count,
                embedding=embedding,
            )
            numbered.append((row, position))
    leftovers = [row for row in rows if row.id not in used]
    await uow.documents.retire_chunks(leftovers, datetime.now(UTC))
    for position, (draft, embedding) in enumerate(zip(drafts, embeddings, strict=True)):
        if position not in matched:
            await uow.documents.create_chunk(
                document_id=document_id,
                chunk_index=position,
                chunk_text=draft.chunk_text,
                normalized_text=draft.normalized_text,
                content_hash=draft.content_hash,
                page_num=draft.page_num,
                sheet_name=draft.sheet_name,
                cell_range=draft.cell_range,
                heading_path=draft.heading_path,
                token_count=draft.token_count,
                embedding=embedding,
            )

    # 5: retired rows after the live ones, in the order they had.
    numbered.extend((row, len(drafts) + n) for n, row in enumerate(leftovers))
    await uow.documents.number_chunks(numbered)

    # 6: the requirements whose source changed state here.
    if tender_id is not None:
        newly_retired = {row.id for row in leftovers} - was_retired
        brought_back = was_retired & used
        if newly_retired:
            await requirement_service.settle_source_marks(
                uow,
                await uow.requirements.ids_with_source_on_chunks(newly_retired),
                began=TEXT_GONE,
            )
        if brought_back:
            await requirement_service.settle_source_marks(
                uow, await uow.requirements.ids_with_source_on_chunks(brought_back)
            )


async def parse_and_embed_document(document_id: str) -> None:
    """Enqueued on DocumentUploaded (see outbox_dispatcher.py's routing
    table) - the ingestion queue's job: parse, OCR fallback, chunk, embed,
    per R1's queue table. Never runs inside the upload request itself.
    """
    doc_id = uuid.UUID(document_id)

    async with UnitOfWork() as uow:
        document = await uow.documents.get(doc_id)
        # B4 only ever uploaded tender-scoped documents, so this guard
        # originally required tender_id. B6 adds organization-scoped
        # documents (resumes, certs, employee-master, capability statement)
        # via ck_document_scope's tender_id-XOR-organization_id row shape -
        # parse/chunk/embed below only ever touch document_id, so the guard
        # just needs *a* scope, not specifically a tender.
        if document is None or (document.tender_id is None and document.organization_id is None):
            raise ValueError(f"Document {doc_id} not found or not scoped to a tender/organization")

        run = await uow.documents.get_ingestion_run(doc_id, PARSER_VERSION)
        # Phase 4 consumer guard. The outbox delivers DocumentUploaded at
        # least once (and the knowledge-import job calls this too). A run
        # for this document and parser version that already completed means
        # the chunks and embeddings exist: a second pass would only flip the
        # status back to "parsing" and re-embed every chunk for nothing. A
        # failed or interrupted run is not "completed", so it still re-runs.
        if run is not None and run.status == "completed":
            logger.info(
                "document %s already ingested with parser %s; duplicate delivery, skipping",
                doc_id,
                PARSER_VERSION,
            )
            return
        if run is None:
            run = await uow.documents.create_ingestion_run(doc_id, PARSER_VERSION)
        await uow.documents.mark_ingestion_run_status(run.id, "running")
        await uow.documents.update_parse_status(doc_id, "parsing")
        await uow.commit()

    # PR 54: the stage the job is in decides the failure's code together
    # with the exception (jobs/ingestion_failure_mapping.py; the codes and
    # their sentences are domain/ingestion_failures.py), so it is tracked
    # here and read in the handler below.
    stage: Stage = "fetch"
    try:
        content = await storage.get(document.storage_key)
        stage = "read"
        blocks, page_count, sheet_count = _extract_blocks(document.filename, content)
        stage = "process"
        drafts = build_chunks(blocks)
        embeddings = await embed_texts([draft.normalized_text for draft in drafts])

        async with UnitOfWork() as uow:
            await _persist_chunks(uow, doc_id, drafts, embeddings)
            await uow.documents.update_parse_status(
                doc_id, "parsed", page_count=page_count, sheet_count=sheet_count
            )
            await uow.documents.mark_ingestion_run_status(run.id, "completed")
            await uow.commit()

        logger.info("ingestion completed for document %s (%d chunks)", doc_id, len(drafts))

    except Exception as exc:
        # A5.1: never log document text/content, only IDs and the error's
        # own message (which describes the failure, not the document).
        # PR 54: the traceback and the exception's class stay in this log
        # line. The row keeps only a fixed code: the exception's own text
        # can quote a statement and its parameters, so it is not stored.
        code = failure_code(stage, exc)
        if code == BEING_READ:
            # PR 57b (D20): not a failure of the file. The reconcile wrote
            # nothing; the document keeps the chunks a running extraction
            # is reading, and stays "parsed", so nothing shows it as
            # failed. The run records why this processing did not happen.
            logger.info(
                "document %s is being read by a requirement extraction; not processed again",
                doc_id,
            )
            async with UnitOfWork() as uow:
                await uow.documents.update_parse_status(doc_id, "parsed")
                await uow.documents.mark_ingestion_run_status(run.id, "failed", error_code=code)
                await uow.commit()
            return
        logger.exception("ingestion failed for document %s (%s)", doc_id, code)
        async with UnitOfWork() as uow:
            await uow.documents.update_parse_status(doc_id, "failed")
            await uow.documents.mark_ingestion_run_status(run.id, "failed", error_code=code)
            await uow.commit()
        raise
