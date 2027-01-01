"""PR 57b: what still rests on a bid's document, counted before it is
removed: a document is removed only while nothing points at it.

Every column in the schema that names a document, one of its chunks or one
of its pricing sheets is in exactly one of three places here:

- POINTERS: counted by document_usage. Any count above zero refuses the
  removal (409 DOCUMENT_IN_USE, the counts in details.used_by).
- DELETED_WITH_DOCUMENT: rows that are part of the document itself and go
  with it by the database's cascade (its chunks, its ingestion runs, its
  sheets and their line items, a chunk's parent link).
- REFUSED_BEFORE_COUNT: documents.supersedes_document_id. Only a superseded
  version has a row pointing at it that way, and removal refuses a
  superseded version before it counts anything (DOCUMENT_SUPERSEDED).

tests/unit/test_document_pointer_census.py walks the models' foreign keys
and fails on one that is in none of the three, so a pointer added later is
counted or placed on purpose, never forgotten.

The library's pointers cannot name a bid document today (each is written
by a library import, or names a paper of the company's library that a check
read); they are counted anyway, so the rule holds without that being true.

The pricing finding is the one pointer not read through its foreign key
alone: a cross-sheet finding has no sheet of its own and names its two
sheets inside item_a_ref and item_b_ref (finding_sheet_ids reads the same
two keys), so it counts when either names a sheet of the document.
"""

import uuid
from dataclasses import dataclass
from typing import Literal

from sqlalchemy import ColumnElement, String, cast, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from tenderos_backend.db.models.commercial import PricingDocument, PricingFinding
from tenderos_backend.db.models.compliance import ComplianceEntryPaper, EvidenceLink
from tenderos_backend.db.models.document import DocumentChunk
from tenderos_backend.db.models.knowledge import (
    CompanyDocument,
    Employee,
    KnowledgeImportBatch,
    KnowledgeImportItem,
    KnowledgeItem,
    KnowledgeItemChunk,
    KnowledgeRelationship,
)
from tenderos_backend.db.models.requirement import (
    Requirement,
    RequirementCitation,
    SubmissionItem,
)
from tenderos_backend.db.models.talent import RoleRequirement

Target = Literal["document", "chunk", "sheet"]

# The key a pricing finding's two references name their sheet under
# (repositories/commercial.py reads the same key).
_REF_SHEET_KEY = "pricing_document_id"


@dataclass(frozen=True)
class Pointer:
    """One column that names a document (`target` "document"), one of its
    chunks ("chunk") or one of its pricing sheets ("sheet"), and the name
    its count is served under."""

    name: str
    column: InstrumentedAttribute[uuid.UUID | None] | InstrumentedAttribute[uuid.UUID]
    target: Target


POINTERS: tuple[Pointer, ...] = (
    Pointer("requirement_source", Requirement.source_chunk_id, "chunk"),
    Pointer("requirement_citation", RequirementCitation.chunk_id, "chunk"),
    Pointer("submission_item_source", SubmissionItem.source_chunk_id, "chunk"),
    Pointer("submission_item_match", SubmissionItem.matched_document_id, "document"),
    Pointer("role_source", RoleRequirement.source_chunk_id, "chunk"),
    Pointer("evidence", EvidenceLink.source_chunk_id, "chunk"),
    Pointer("pricing_finding", PricingFinding.pricing_document_id, "sheet"),
    Pointer("knowledge_item_document", KnowledgeItem.source_document_id, "document"),
    Pointer("knowledge_item_source", KnowledgeItem.source_chunk_id, "chunk"),
    Pointer("knowledge_item_chunk", KnowledgeItemChunk.chunk_id, "chunk"),
    Pointer("knowledge_relationship", KnowledgeRelationship.source_chunk_id, "chunk"),
    Pointer("employee_resume", Employee.resume_document_id, "document"),
    Pointer("knowledge_import_batch", KnowledgeImportBatch.source_document_id, "document"),
    Pointer("knowledge_import_item", KnowledgeImportItem.source_document_id, "document"),
    Pointer("company_document", CompanyDocument.document_id, "document"),
    # Its key has no cascade, so the database refuses the deletion too.
    Pointer("compliance_paper", ComplianceEntryPaper.document_id, "document"),
)

# (table, column) of the rows removed with the document by cascade.
DELETED_WITH_DOCUMENT: frozenset[tuple[str, str]] = frozenset(
    {
        ("document_chunks", "document_id"),
        ("document_chunks", "parent_chunk_id"),
        ("document_ingestion_runs", "document_id"),
        ("pricing_documents", "document_id"),
        ("pricing_line_items", "pricing_document_id"),
    }
)

# (table, column) of the pointers that only a superseded version can have,
# refused before anything is counted.
REFUSED_BEFORE_COUNT: frozenset[tuple[str, str]] = frozenset(
    {("documents", "supersedes_document_id")}
)


def _points_at(pointer: Pointer, document_id: uuid.UUID) -> ColumnElement[bool]:
    """The condition "this row of the pointer's table names the document,
    one of its chunks or one of its sheets"."""
    if pointer.target == "document":
        return pointer.column == document_id
    if pointer.target == "chunk":
        chunks = select(DocumentChunk.id).where(DocumentChunk.document_id == document_id)
        return pointer.column.in_(chunks)
    sheets = select(PricingDocument.id).where(PricingDocument.document_id == document_id)
    sheet_names = select(cast(PricingDocument.id, String)).where(
        PricingDocument.document_id == document_id
    )
    # ->> on a reference that is JSON null (findings written before
    # migration 015) or names no sheet is NULL, which matches nothing.
    return or_(
        pointer.column.in_(sheets),
        PricingFinding.item_a_ref[_REF_SHEET_KEY].astext.in_(sheet_names),
        PricingFinding.item_b_ref[_REF_SHEET_KEY].astext.in_(sheet_names),
    )


async def document_usage(session: AsyncSession, document_id: uuid.UUID) -> dict[str, int]:
    """Every pointer's count of rows resting on the document, in one
    statement (one scalar subquery per pointer). A pointer with none is
    left out, so an empty answer means the document can be removed."""
    counts = [
        select(func.count())
        .select_from(pointer.column.class_)
        .where(_points_at(pointer, document_id))
        .scalar_subquery()
        .label(pointer.name)
        for pointer in POINTERS
    ]
    row = (await session.execute(select(*counts))).one()
    return {pointer.name: count for pointer, count in zip(POINTERS, row, strict=True) if count}
