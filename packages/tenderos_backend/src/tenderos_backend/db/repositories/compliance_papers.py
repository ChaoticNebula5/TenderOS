"""The company papers each compliance answer was written after reading
(compliance_entry_papers, migration 069).

A row names the paper, never its kind: a person can correct a kind, and who
may read an answer goes by the kind the paper has when it is asked for
(domain/services/closed_answers.py).

The two sets move with the answer's proof, each in the transaction that
writes the answer:

- a check: set_latest_papers, where ComplianceRepository.set_latest_evidence
  is called;
- a person takes TenderOS's answer: rest_on_latest_papers;
- a person changes the answer: rest_on_every_paper. Unlike the proof, both
  sets always: whoever gives a reason could read both answers, so the reason
  can speak of a paper either was written from;
- two requirements are joined: copy_papers.

This is the only module that names the table
(tests/unit/test_closed_answer_readers.py). Every writer's caller holds the
entry's row.
"""

import uuid
from collections.abc import Collection
from dataclasses import dataclass

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.core.document_kinds import COMPANY_PAPER_KINDS
from tenderos_backend.db.models.compliance import ComplianceEntry, ComplianceEntryPaper
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.knowledge import CompanyDocument, KnowledgeItem
from tenderos_backend.db.models.requirement import Requirement


@dataclass(frozen=True)
class PaperRow:
    """One paper of one answer, with its name and kind as they are now."""

    document_id: uuid.UUID
    name: str
    kind: str
    in_effect: bool
    read_for_latest: bool


class CompliancePaperRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def set_latest_papers(
        self,
        compliance_entry_id: uuid.UUID,
        document_ids: Collection[uuid.UUID],
        *,
        in_effect: bool,
    ) -> None:
        """TenderOS has answered again after reading these documents and no
        other. `in_effect` says its answer is the one in effect, which was
        then written from exactly these too. Under a person's answer it is
        False, and the papers that answer was written from stay.

        `document_ids` is every document the model was given a page of. Only
        the company's papers are kept, an ordinary one too: its kind can be
        corrected to a money paper's later."""
        given = set(document_ids)
        no_longer_read = sa.and_(
            ComplianceEntryPaper.compliance_entry_id == compliance_entry_id,
            ComplianceEntryPaper.document_id.not_in(given),
        )
        if not in_effect:
            await self._session.execute(
                sa.update(ComplianceEntryPaper)
                .where(no_longer_read, ComplianceEntryPaper.in_effect)
                .values(read_for_latest=False)
                .execution_options(synchronize_session=False)
            )
            no_longer_read = sa.and_(no_longer_read, sa.not_(ComplianceEntryPaper.in_effect))
        await self._session.execute(
            sa.delete(ComplianceEntryPaper)
            .where(no_longer_read)
            .execution_options(synchronize_session=False)
        )
        if not given:
            return
        papers = sa.select(
            sa.literal(compliance_entry_id, UUID(as_uuid=True)),
            Document.id,
            sa.literal(in_effect),
            sa.true(),
        ).where(Document.id.in_(given), Document.doc_type.in_(COMPANY_PAPER_KINDS))
        await self._join_sets(papers)

    async def rest_on_latest_papers(self, compliance_entry_id: uuid.UUID) -> None:
        """The answer in effect is TenderOS's latest now, so it was written
        from what that one was, and from nothing else."""
        await self._session.execute(
            sa.delete(ComplianceEntryPaper)
            .where(
                ComplianceEntryPaper.compliance_entry_id == compliance_entry_id,
                sa.not_(ComplianceEntryPaper.read_for_latest),
            )
            .execution_options(synchronize_session=False)
        )
        await self.rest_on_every_paper(compliance_entry_id)

    async def rest_on_every_paper(self, compliance_entry_id: uuid.UUID) -> None:
        """The answer in effect was written by somebody who could read every
        paper of the entry, whichever answer it was read for."""
        await self._session.execute(
            sa.update(ComplianceEntryPaper)
            .where(
                ComplianceEntryPaper.compliance_entry_id == compliance_entry_id,
                sa.not_(ComplianceEntryPaper.in_effect),
            )
            .values(in_effect=True)
            .execution_options(synchronize_session=False)
        )

    async def copy_papers(
        self, from_entry_ids: Collection[uuid.UUID], to_entry_id: uuid.UUID
    ) -> None:
        """Give `to_entry_id` every paper of these entries too, each set
        joined with its own (ComplianceRepository.copy_evidence does the same
        with their proof)."""
        if not from_entry_ids:
            return
        await self._join_sets(
            sa.select(
                sa.literal(to_entry_id, UUID(as_uuid=True)),
                ComplianceEntryPaper.document_id,
                sa.func.bool_or(ComplianceEntryPaper.in_effect),
                sa.func.bool_or(ComplianceEntryPaper.read_for_latest),
            )
            .where(ComplianceEntryPaper.compliance_entry_id.in_(from_entry_ids))
            .group_by(ComplianceEntryPaper.document_id)
        )

    async def _join_sets(self, rows: sa.Select[uuid.UUID, uuid.UUID, bool, bool]) -> None:
        """Insert these (entry, document, in_effect, read_for_latest). One
        the entry already has joins the sets it was not in."""
        insert = pg_insert(ComplianceEntryPaper).from_select(
            ["compliance_entry_id", "document_id", "in_effect", "read_for_latest"], rows
        )
        await self._session.execute(
            insert.on_conflict_do_update(
                constraint="uq_compliance_entry_paper",
                set_={
                    "in_effect": sa.or_(ComplianceEntryPaper.in_effect, insert.excluded.in_effect),
                    "read_for_latest": sa.or_(
                        ComplianceEntryPaper.read_for_latest, insert.excluded.read_for_latest
                    ),
                },
            )
        )

    async def papers_of(
        self, compliance_entry_ids: Collection[uuid.UUID]
    ) -> dict[uuid.UUID, list[PaperRow]]:
        """Every paper of each of these answers, by name, in one statement.
        Every id asked for is in the answer, with an empty list when no paper
        was read for it.

        The name is the library item's title, which every member may read;
        the file's own name where a document has no item."""
        papers: dict[uuid.UUID, list[PaperRow]] = {cid: [] for cid in compliance_entry_ids}
        if not papers:
            return papers
        title = (
            sa.select(KnowledgeItem.title)
            .join(CompanyDocument, CompanyDocument.knowledge_item_id == KnowledgeItem.id)
            .where(CompanyDocument.document_id == Document.id)
            .order_by(KnowledgeItem.created_at, KnowledgeItem.id)
            .limit(1)
            .correlate(Document)
            .scalar_subquery()
        )
        name = sa.func.coalesce(title, Document.filename).label("name")
        rows = await self._session.execute(
            sa.select(
                ComplianceEntryPaper.compliance_entry_id,
                ComplianceEntryPaper.document_id,
                ComplianceEntryPaper.in_effect,
                ComplianceEntryPaper.read_for_latest,
                Document.doc_type,
                name,
            )
            .join(Document, Document.id == ComplianceEntryPaper.document_id)
            .where(ComplianceEntryPaper.compliance_entry_id.in_(list(papers)))
            .order_by(name, ComplianceEntryPaper.document_id)
        )
        for row in rows:
            papers[row.compliance_entry_id].append(
                PaperRow(
                    document_id=row.document_id,
                    name=row.name,
                    kind=row.doc_type,
                    in_effect=row.in_effect,
                    read_for_latest=row.read_for_latest,
                )
            )
        return papers

    async def answers_closed_by_a_paper(
        self, tender_ids: Collection[uuid.UUID], *, open_kinds: Collection[str]
    ) -> list[tuple[Requirement, ComplianceEntry]]:
        """Every answer of these bids written after reading a paper of any
        other kind than these, each once, with its requirement. Either of its
        two answers: a row of the table is in one set at least. One statement
        however many bids."""
        paper_not_open = (
            sa.select(ComplianceEntryPaper.id)
            .join(Document, Document.id == ComplianceEntryPaper.document_id)
            .where(
                ComplianceEntryPaper.compliance_entry_id == ComplianceEntry.id,
                Document.doc_type.not_in(open_kinds),
            )
            .exists()
        )
        rows = await self._session.execute(
            sa.select(Requirement, ComplianceEntry)
            .join(ComplianceEntry, ComplianceEntry.requirement_id == Requirement.id)
            .where(Requirement.tender_id.in_(tender_ids), paper_not_open)
        )
        return [(row.Requirement, row.ComplianceEntry) for row in rows]
