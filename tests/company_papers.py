"""A company's own papers in its library, and TenderOS's answers written after
reading them, for the tests of who may read what
(tests/integration/test_closed_answers.py and those beside it).

No route adds a company paper yet, so paper() puts one there through the
repositories: its document, one page of text, and the library item tied to
both. check_reading() is one evaluation that was given these papers, as
compliance_service.evaluate_compliance_for_requirement does it after the
model call, and papers_stored() reads the table itself, so a fault in the
product's reads cannot hide one in its writes.

FIGURE is in the paper's words and nowhere else, so finding it anywhere says
where the paper's words went.

Not a test module. Every company, paper and figure is made up.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from proof_world import WORDS, Bid, offered
from sqlalchemy import text
from tenderos_backend.agents.knowledge.retrieval import KnowledgeSearchResult
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.db.session import get_session
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import compliance_service

# A turnover nobody has: the accounts say it, and nothing else does.
FIGURE = "Rs 31,47,82,906"
ACCOUNTS = "audited_accounts"
POLICY = "company_policy"
ACCOUNTS_NAME = "Audited accounts 2025-26"
POLICY_NAME = "Quality policy"


@dataclass(frozen=True)
class Paper:
    """One company paper in a library, with one page."""

    item: uuid.UUID
    document: uuid.UUID
    chunk: uuid.UUID
    name: str
    words: str


async def paper(
    org_id: uuid.UUID,
    kind: str = ACCOUNTS,
    name: str = ACCOUNTS_NAME,
    *,
    words: str = f"Revenue from operations for the year: {FIGURE}.",
    heading: str | None = None,
    sheet: str | None = None,
    page: int | None = 14,
    file: bytes | None = None,
) -> Paper:
    """`file`: its bytes, for a test that opens it. Nothing is stored behind
    it otherwise."""
    key = f"test/{uuid.uuid4().hex}"
    if file is not None:
        await storage.put(key, file)
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            organization_id=org_id,
            side="company",
            doc_type=kind,
            filename=f"{uuid.uuid4().hex}.pdf",
            storage_key=key,
            sha256=uuid.uuid4().hex,
            mime_type="application/pdf",
            file_size_bytes=len(file or b""),
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text=words,
            normalized_text=words.lower(),
            content_hash=uuid.uuid4().hex,
            page_num=page,
            sheet_name=sheet,
            heading_path=None if heading is None else [heading],
        )
        item, _ = await uow.knowledge.create_company_document(
            organization_id=org_id,
            title=name,
            content_fingerprint=uuid.uuid4().hex,
            document_id=document.id,
            doc_subtype=kind,
        )
        await uow.knowledge.associate_knowledge_item_chunks(item.id, [chunk.id])
        await uow.commit()
        return Paper(item.id, document.id, chunk.id, name, words)


async def set_kind(one: Paper, kind: str) -> None:
    """Somebody corrects the paper's kind."""
    async with get_session() as session:
        await session.execute(
            text("UPDATE documents SET doc_type = :kind WHERE id = :id"),
            {"kind": kind, "id": one.document},
        )
        await session.commit()


def found(one: Paper) -> KnowledgeSearchResult:
    """The paper as the search gives it to a check."""
    return KnowledgeSearchResult(
        knowledge_item_id=one.item,
        item_type="company_document",
        title=one.name,
        excerpt=one.words,
        document_id=one.document,
        chunk_id=one.chunk,
        page_num=14,
        heading_path=None,
        fusion_score=0.5,
        rerank_score=0.9,
    )


async def check_reading(
    bid: Bid,
    requirement_id: uuid.UUID,
    status: str,
    *,
    read: Sequence[Paper] = (),
    cites: Sequence[Paper] = (),
    certificates: Sequence[uuid.UUID] = (),
    says: str = f"TenderOS: turnover averaged {FIGURE}.",
    asks: str | None = None,
    words: str = WORDS,
) -> uuid.UUID:
    """TenderOS answers after reading `read` and `cites`, naming the
    certificates and `cites` as its proof. Returns the entry's id."""
    given = [found(one) for one in (*cites, *read)]
    prepared = [
        *await offered(bid, list(certificates)),
        *await compliance_service.prepare_evidence_candidates(given),
    ]
    # The two lists were labelled apart: evidence_1 may be there twice.
    prepared = [
        compliance_service.PreparedEvidence(f"evidence_{n}", p.result, p.signals)
        for n, p in enumerate(prepared, start=1)
    ]
    cited = [p.label for p in prepared[: len(certificates) + len(cites)]]
    proposal = ComplianceProposal(
        status=status,
        evidence_refs=cited,
        confidence=0.5,
        reasoning_summary=says,
        clarification_required=asks is not None,
        clarification_question=asks,
    )
    materialized = await compliance_service.materialize_evidence(bid.tender, prepared, cited)
    entry = await compliance_service.persist_compliance_decision(
        requirement_id,
        proposal,
        compliance_service.enforce_evidence_sufficiency(proposal, materialized),
        materialized,
        evaluated_text=words,
        documents_read={p.result.document_id for p in prepared},
    )
    return entry.id


async def papers_stored(entry_id: uuid.UUID) -> tuple[list[str], list[str]]:
    """The names of the papers the answer in effect was written after
    reading, and of those TenderOS's latest answer was, each in alphabetical
    order."""
    async with get_session() as session:
        rows = (
            await session.execute(
                text(
                    "SELECT k.title, p.in_effect, p.read_for_latest "
                    "FROM compliance_entry_papers p "
                    "JOIN company_documents c ON c.document_id = p.document_id "
                    "JOIN knowledge_items k ON k.id = c.knowledge_item_id "
                    "WHERE p.compliance_entry_id = :id ORDER BY k.title"
                ),
                {"id": entry_id},
            )
        ).all()
    return [r.title for r in rows if r.in_effect], [r.title for r in rows if r.read_for_latest]
