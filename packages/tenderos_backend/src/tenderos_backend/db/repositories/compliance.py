import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date

import sqlalchemy as sa
from sqlalchemy import delete, literal, or_, select, update
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.db.models.compliance import (
    DOCUMENT_EXCERPT,
    ComplianceEntry,
    ComplianceEvidence,
    EvidenceLink,
)
from tenderos_backend.db.models.document import CHUNK_ORIGIN_SYNTHETIC, Document, DocumentChunk
from tenderos_backend.db.models.knowledge import KnowledgeItem, PastProject
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.repositories.documents import loadable_text


@dataclass(frozen=True)
class EvidenceSourceRow:
    """One evidence link as ComplianceRepository.evidence_sources read it.
    `excerpt` is None when the link has none (has_excerpt False) or when the
    caller may not load it. The location and document fields are None for a
    link with no chunk. PR 57b: `no_longer_in_file` is whether the chunk is
    retired (the file as it now reads no longer holds it), and
    `document_superseded` whether its document has a newer version; both
    False for a link with no chunk."""

    evidence_link_id: uuid.UUID
    source_kind: str
    verified: bool
    validity_status: str
    knowledge_item_id: uuid.UUID | None
    knowledge_item_title: str | None
    valid_until: date | None
    has_excerpt: bool
    excerpt: str | None
    chunk_id: uuid.UUID | None
    synthetic: bool
    page_num: int | None
    sheet_name: str | None
    heading_path: list[str] | None
    document_id: uuid.UUID | None
    document_filename: str | None
    document_kind: str | None
    page_count: int | None
    on_bid: bool
    is_past_project: bool
    client_name: str | None
    start_date: date | None
    end_date: date | None
    no_longer_in_file: bool = False
    document_superseded: bool = False


class ComplianceRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ------------------------------------------------------------------
    # evidence_links
    # ------------------------------------------------------------------

    async def create_evidence_link(
        self,
        tender_id: uuid.UUID,
        source_kind: str,
        content_fingerprint: str,
        knowledge_item_id: uuid.UUID | None = None,
        source_chunk_id: uuid.UUID | None = None,
        excerpt: str | None = None,
        confidence: float | None = None,
        verified: bool = False,
        validity_status: str = "unknown",
    ) -> EvidenceLink:
        link = EvidenceLink(
            tender_id=tender_id,
            knowledge_item_id=knowledge_item_id,
            source_chunk_id=source_chunk_id,
            source_kind=source_kind,
            excerpt=excerpt,
            confidence=confidence,
            verified=verified,
            validity_status=validity_status,
            content_fingerprint=content_fingerprint,
        )
        self._session.add(link)
        await self._session.flush()
        return link

    async def set_item_less_links_on_document(self, document_id: uuid.UUID, *, valid: bool) -> int:
        """PR 57b: the evidence links on the document's chunks that have no
        knowledge item (a resolved pricing finding's note is the only kind
        on a bid document), set invalid and unverified when the document is
        replaced, or valid and verified again when the replacement is
        removed (D8). Those are the stored values every reader already
        judges such a link by, so no reader changes.

        Exact both ways because only _materialize_one_pricing_evidence_link
        (which creates them valid and verified), the replace and the
        restore write these two values on a link with no knowledge item
        (tests/unit/test_item_less_link_writers.py). Links with a knowledge
        item are the library's evidence and are never touched here. Returns
        how many links changed, so the caller bumps the state version only
        then (the graph projects both values)."""
        status = "valid" if valid else "invalid"
        chunks = select(DocumentChunk.id).where(DocumentChunk.document_id == document_id)
        result = await self._session.execute(
            update(EvidenceLink)
            .where(
                EvidenceLink.knowledge_item_id.is_(None),
                EvidenceLink.source_chunk_id.in_(chunks),
                or_(EvidenceLink.validity_status != status, EvidenceLink.verified != valid),
            )
            .values(validity_status=status, verified=valid)
            .returning(EvidenceLink.id)
            .execution_options(synchronize_session="fetch")
        )
        return len(result.all())

    async def get_evidence_link(self, evidence_link_id: uuid.UUID) -> EvidenceLink | None:
        return await self._session.get(EvidenceLink, evidence_link_id)

    async def get_evidence_links(self, evidence_link_ids: list[uuid.UUID]) -> list[EvidenceLink]:
        """PR 62: these evidence links in one statement, in the order given,
        each once; an id with no row is left out. An empty list queries
        nothing. For the claim trace, whose statement count must not grow
        with the number of cited links (test_citation_query_counts.py)."""
        ids = list(dict.fromkeys(evidence_link_ids))
        if not ids:
            return []
        result = await self._session.execute(select(EvidenceLink).where(EvidenceLink.id.in_(ids)))
        by_id = {link.id: link for link in result.scalars().all()}
        return [by_id[link_id] for link_id in ids if link_id in by_id]

    async def get_evidence_link_by_fingerprint(
        self, tender_id: uuid.UUID, content_fingerprint: str
    ) -> EvidenceLink | None:
        result = await self._session.execute(
            select(EvidenceLink).where(
                EvidenceLink.tender_id == tender_id,
                EvidenceLink.content_fingerprint == content_fingerprint,
            )
        )
        return result.scalar_one_or_none()

    async def list_evidence_links_for_tender(self, tender_id: uuid.UUID) -> list[EvidenceLink]:
        # B10: the graph projector needs every evidence_links row for the
        # tender (valid, invalid, and unverified alike) - D7's coverage
        # re-evaluation has to see the full set to compute valid_path_count
        # correctly, not just the currently-valid subset.
        result = await self._session.execute(
            select(EvidenceLink).where(EvidenceLink.tender_id == tender_id)
        )
        return list(result.scalars().all())

    async def refresh_evidence_link_signals(
        self, evidence_link_id: uuid.UUID, verified: bool, validity_status: str
    ) -> bool:
        """Plan item 88: rewrite a link's stored verified and validity_status
        to what a compliance evaluation just computed for its source. True
        only when a value actually changed (one conditional UPDATE, so an
        unchanged link writes nothing). The caller must commit this together
        with the bid's state-version bump: the link is projected into the
        bid's graph, so a changed link makes it stale (since plan item 93
        readiness computes on every generate and no longer depends on it)."""
        result = await self._session.execute(
            update(EvidenceLink)
            .where(
                EvidenceLink.id == evidence_link_id,
                or_(
                    EvidenceLink.verified.is_distinct_from(verified),
                    EvidenceLink.validity_status.is_distinct_from(validity_status),
                ),
            )
            .values(verified=verified, validity_status=validity_status)
            .returning(EvidenceLink.id)
        )
        return result.scalar_one_or_none() is not None

    # ------------------------------------------------------------------
    # compliance_entries
    # ------------------------------------------------------------------

    async def create_compliance_entry(
        self,
        requirement_id: uuid.UUID,
        status: str,
        reasoning_summary: str | None = None,
        confidence: float | None = None,
        analysed_text_hash: str | None = None,
    ) -> ComplianceEntry:
        # A new entry is always the analysis's answer (an override edits an
        # existing one), so its automated_* columns start as its own values
        # and decided_by as 'analysis' (plan item 121).
        # analysed_text_hash (PR 56): the wording that answer was made for,
        # or None when the caller did not say.
        entry = ComplianceEntry(
            requirement_id=requirement_id,
            status=status,
            reasoning_summary=reasoning_summary,
            automated_status=status,
            automated_reasoning_summary=reasoning_summary,
            decided_by="analysis",
            confidence=confidence,
            analysed_text_hash=analysed_text_hash,
        )
        self._session.add(entry)
        await self._session.flush()
        return entry

    async def get_compliance_entry(self, compliance_entry_id: uuid.UUID) -> ComplianceEntry | None:
        return await self._session.get(ComplianceEntry, compliance_entry_id)

    async def get_compliance_entry_for_update(
        self, compliance_entry_id: uuid.UUID
    ) -> ComplianceEntry | None:
        """The entry, its row locked until this transaction ends (plan item
        59). Approve and override read their entry this way, and a
        re-evaluation reads it the same way by requirement
        (get_compliance_entry_by_requirement_for_update), so each judges the
        entry as the others left it. populate_existing: a row already in the
        session is refreshed from the locked read. Lock order: the entry,
        then the tender (the bump)."""
        result = await self._session.execute(
            select(ComplianceEntry)
            .where(ComplianceEntry.id == compliance_entry_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def get_compliance_entry_by_requirement_for_update(
        self, requirement_id: uuid.UUID
    ) -> ComplianceEntry | None:
        """get_compliance_entry_by_requirement with the entry's row locked,
        as get_compliance_entry_for_update. None, with nothing locked, when
        the requirement has no entry yet."""
        result = await self._session.execute(
            select(ComplianceEntry)
            .where(ComplianceEntry.requirement_id == requirement_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def lock_compliance_entries_by_requirements(
        self, requirement_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, ComplianceEntry]:
        """These requirements' entries keyed by requirement, their rows
        locked FOR UPDATE in entry id order (plan item 126). A merge or split
        takes them before the requirements: approve, override and
        re-evaluation lock the entry first too, and a re-evaluation then
        writes rows referencing the requirement, so locking the requirement
        first could wait on it in a cycle."""
        if not requirement_ids:
            return {}
        result = await self._session.execute(
            select(ComplianceEntry)
            .where(ComplianceEntry.requirement_id.in_(requirement_ids))
            .order_by(ComplianceEntry.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return {entry.requirement_id: entry for entry in result.scalars().all()}

    async def copy_evidence(
        self, from_entry_ids: list[uuid.UUID], to_entry_id: uuid.UUID
    ) -> list[uuid.UUID]:
        """Attach to `to_entry_id` every evidence link of these entries it
        lacks (plan item 126: the entry a merge keeps gains the dropped
        entries' evidence). Returns the links added."""
        if not from_entry_ids:
            return []
        source = (
            select(literal(to_entry_id, UUID(as_uuid=True)), ComplianceEvidence.evidence_link_id)
            .where(ComplianceEvidence.compliance_entry_id.in_(from_entry_ids))
            .distinct()
        )
        result = await self._session.execute(
            pg_insert(ComplianceEvidence)
            .from_select(["compliance_entry_id", "evidence_link_id"], source)
            .on_conflict_do_nothing(constraint="uq_compliance_evidence")
            .returning(ComplianceEvidence.evidence_link_id)
        )
        return sorted(result.scalars().all())

    async def delete_compliance_entry(self, compliance_entry_id: uuid.UUID) -> None:
        """Plan item 126: a merge drops the entries it does not keep. Its
        evidence attachments cascade; the evidence links stay (other entries
        and claims may cite them)."""
        await self._session.execute(
            delete(ComplianceEntry)
            .where(ComplianceEntry.id == compliance_entry_id)
            .execution_options(synchronize_session=False)
        )

    async def get_compliance_entry_by_requirement(
        self, requirement_id: uuid.UUID
    ) -> ComplianceEntry | None:
        # requirement_id is UNIQUE on this table (Part C) - this is the
        # lookup the compliance node uses on every run to decide whether a
        # requirement already has an entry (re-evaluate in place) or needs
        # one created, which is what makes retry idempotent at the
        # repository layer rather than relying on the caller to remember.
        result = await self._session.execute(
            select(ComplianceEntry).where(ComplianceEntry.requirement_id == requirement_id)
        )
        return result.scalar_one_or_none()

    async def requirement_ids_with_entries(
        self, requirement_ids: list[uuid.UUID]
    ) -> set[uuid.UUID]:
        """PR 55: which of these requirements have a compliance entry, for
        the requirement responses' compliance_checked. Ids only, one query
        for the whole list; an empty list queries nothing."""
        if not requirement_ids:
            return set()
        result = await self._session.execute(
            select(ComplianceEntry.requirement_id).where(
                ComplianceEntry.requirement_id.in_(requirement_ids)
            )
        )
        return set(result.scalars().all())

    async def list_compliance_entries_by_requirement_ids(
        self, requirement_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, ComplianceEntry]:
        # readiness_service.py's own blocker 1 (unresolved mandatory
        # requirement) used to call get_compliance_entry_by_requirement
        # once per requirement in a loop - O(requirements) sequential
        # round-trips, invisible on a small synthetic tender but real cost
        # on hundreds of real requirements, and paid twice per check since
        # evaluate_readiness runs from both the manual generate route and
        # the orchestration node. One IN-list query, keyed by
        # requirement_id (UNIQUE on this table, so the mapping is 1:1)
        # for the caller to look up in memory instead.
        if not requirement_ids:
            return {}
        result = await self._session.execute(
            select(ComplianceEntry).where(ComplianceEntry.requirement_id.in_(requirement_ids))
        )
        return {entry.requirement_id: entry for entry in result.scalars().all()}

    async def list_compliance_entries_for_tender(
        self, tender_id: uuid.UUID, include_rejected: bool = False
    ) -> list[ComplianceEntry]:
        """compliance_entries has no tender_id column of its own (Part C) -
        every entry is reached through its one-to-one requirement, so
        listing "for a tender" means joining through Requirement rather
        than a direct WHERE.

        Plan item 97: an entry whose requirement is rejected is out of scope
        for the bid, as RequirementRepository.list_for_tender leaves the
        requirement itself out. Nothing is deleted; the filter reads
        rejected_at here, so the compliance matrix and gate, readiness,
        drafting and the graph projection all leave the entry out, and a
        requirement brought back would bring its entry back."""
        stmt = (
            select(ComplianceEntry)
            .join(Requirement, Requirement.id == ComplianceEntry.requirement_id)
            .where(Requirement.tender_id == tender_id)
        )
        if not include_rejected:
            stmt = stmt.where(Requirement.rejected_at.is_(None))
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    async def update_compliance_entry(
        self, compliance_entry_id: uuid.UUID, **fields: object
    ) -> ComplianceEntry:
        entry = await self._session.get(ComplianceEntry, compliance_entry_id)
        if entry is None:
            raise ValueError(f"ComplianceEntry {compliance_entry_id} not found")
        for key, value in fields.items():
            setattr(entry, key, value)
        await self._session.flush()
        # Same DetachedInstanceError concern RequirementRepository.update_fields
        # documents - updated_at/last_evaluated_at both carry onupdate/
        # server_default values a plain flush() doesn't pull back into the
        # Python object, and routes serialize this object after the
        # UnitOfWork's session has already closed.
        await self._session.refresh(entry)
        return entry

    # ------------------------------------------------------------------
    # compliance_evidence (junction)
    # ------------------------------------------------------------------

    async def link_evidence(
        self, compliance_entry_id: uuid.UUID, evidence_link_id: uuid.UUID
    ) -> None:
        # ON CONFLICT DO NOTHING on uq_compliance_evidence - re-running
        # compliance analysis for a requirement that already has this exact
        # evidence attached (retry) must not raise IntegrityError, and must
        # not create a second row either. Same idempotent-retry shape B6's
        # relationship import needed for uq_knowledge_relationship_fingerprint.
        stmt = (
            pg_insert(ComplianceEvidence)
            .values(compliance_entry_id=compliance_entry_id, evidence_link_id=evidence_link_id)
            .on_conflict_do_nothing(constraint="uq_compliance_evidence")
        )
        await self._session.execute(stmt)
        await self._session.flush()

    async def list_evidence_for_compliance_entry(
        self, compliance_entry_id: uuid.UUID
    ) -> list[EvidenceLink]:
        result = await self._session.execute(
            select(EvidenceLink)
            .join(ComplianceEvidence, ComplianceEvidence.evidence_link_id == EvidenceLink.id)
            .where(ComplianceEvidence.compliance_entry_id == compliance_entry_id)
        )
        return list(result.scalars().all())

    async def list_evidence_link_ids_for_compliance_entry(
        self, compliance_entry_id: uuid.UUID
    ) -> list[uuid.UUID]:
        """The entry's evidence, as ids only (PR 53): the trace reads each
        link's excerpt through evidence_sources, by the caller's role, so it
        does not load the rows and their excerpts here. In the order the
        links were made, so the trace lists them the same way each time."""
        result = await self._session.execute(
            select(EvidenceLink.id)
            .join(ComplianceEvidence, ComplianceEvidence.evidence_link_id == EvidenceLink.id)
            .where(ComplianceEvidence.compliance_entry_id == compliance_entry_id)
            .order_by(EvidenceLink.created_at, EvidenceLink.id)
        )
        return list(result.scalars().all())

    async def evidence_sources(
        self, evidence_link_ids: Collection[uuid.UUID], *, access: TextAccess
    ) -> dict[uuid.UUID, EvidenceSourceRow]:
        """PR 53 (decision 0149): each evidence link with what both traces
        show of it: its excerpt, the chunk and document it was drawn from,
        its knowledge item and, for a past project, the client and dates. One
        statement however many links, in place of up to four per link.

        `access` is required. The excerpt is a stored copy of the chunk's
        text, so it is selected through the same CASE as a chunk's text
        (documents.loadable_text): an excerpt this caller may not read comes
        back None and never leaves the database. The kind is read through
        the live chunk, at request time, so a document re-kinded later is
        judged by its kind now.

        A link with no chunk has no document to judge it by. One with a
        knowledge item (a sentence talent_service wrote) is read as stored.
        PR 57b: a document excerpt with no chunk is withheld from every
        role and its excerpt is never selected: it is text copied from a
        document nobody can name, so no rule can say who may read it.
        Migration 060 keeps a link's chunk from being deleted, so this is
        the second guard, not the first.
        """
        ids = set(evidence_link_ids)
        if not ids:
            return {}
        on_bid = Document.tender_id.is_not(None)
        no_chunk = DocumentChunk.id.is_(None)
        stranded = sa.and_(no_chunk, EvidenceLink.source_kind == DOCUMENT_EXCERPT)
        excerpt = sa.case(
            (
                sa.or_(
                    sa.and_(no_chunk, sa.not_(stranded)),
                    loadable_text(access, on_bid=on_bid),
                ),
                EvidenceLink.excerpt,
            ),
            else_=None,
        )
        result = await self._session.execute(
            select(
                EvidenceLink.id.label("evidence_link_id"),
                EvidenceLink.source_kind,
                EvidenceLink.verified,
                EvidenceLink.validity_status,
                EvidenceLink.knowledge_item_id,
                EvidenceLink.excerpt.is_not(None).label("has_excerpt"),
                excerpt.label("excerpt"),
                DocumentChunk.id.label("chunk_id"),
                DocumentChunk.origin,
                DocumentChunk.page_num,
                DocumentChunk.sheet_name,
                DocumentChunk.heading_path,
                Document.id.label("document_id"),
                Document.filename,
                Document.doc_type,
                Document.page_count,
                on_bid.label("on_bid"),
                DocumentChunk.retired_at.is_not(None).label("retired"),
                Document.superseded_at.is_not(None).label("superseded"),
                KnowledgeItem.title,
                KnowledgeItem.valid_until,
                PastProject.knowledge_item_id.label("past_project_id"),
                PastProject.client_name,
                PastProject.start_date,
                PastProject.end_date,
            )
            .select_from(EvidenceLink)
            .outerjoin(DocumentChunk, DocumentChunk.id == EvidenceLink.source_chunk_id)
            .outerjoin(Document, Document.id == DocumentChunk.document_id)
            .outerjoin(KnowledgeItem, KnowledgeItem.id == EvidenceLink.knowledge_item_id)
            .outerjoin(PastProject, PastProject.knowledge_item_id == KnowledgeItem.id)
            .where(EvidenceLink.id.in_(ids))
        )
        return {
            row.evidence_link_id: EvidenceSourceRow(
                evidence_link_id=row.evidence_link_id,
                source_kind=row.source_kind,
                verified=row.verified,
                validity_status=row.validity_status,
                knowledge_item_id=row.knowledge_item_id,
                knowledge_item_title=row.title,
                valid_until=row.valid_until,
                has_excerpt=row.has_excerpt,
                excerpt=row.excerpt,
                chunk_id=row.chunk_id,
                synthetic=row.origin == CHUNK_ORIGIN_SYNTHETIC,
                page_num=row.page_num,
                sheet_name=row.sheet_name,
                heading_path=None if row.chunk_id is None else list(row.heading_path or []),
                document_id=row.document_id,
                document_filename=row.filename,
                document_kind=row.doc_type,
                page_count=row.page_count,
                on_bid=bool(row.on_bid) if row.document_id is not None else False,
                is_past_project=row.past_project_id is not None,
                client_name=row.client_name,
                start_date=row.start_date,
                end_date=row.end_date,
                no_longer_in_file=bool(row.retired),
                document_superseded=bool(row.superseded),
            )
            for row in result
        }

    async def list_evidence_for_compliance_entries(
        self, compliance_entry_ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, list[EvidenceLink]]:
        # readiness_service.py's own blocker 2 (compliant decision without
        # valid evidence) - same "one query instead of one per item" fix
        # as list_compliance_entries_by_requirement_ids above, for the
        # sibling loop. Selects the junction's own compliance_entry_id
        # alongside EvidenceLink (unlike the single-entry method above,
        # which doesn't need it) so results can be grouped back in memory -
        # every requested id is present in the returned dict, even with an
        # empty list, so a caller doesn't need `.get(id, [])` at every
        # call site to tell "no evidence" from "id not in the batch."
        result: dict[uuid.UUID, list[EvidenceLink]] = {cid: [] for cid in compliance_entry_ids}
        if not compliance_entry_ids:
            return result
        rows = await self._session.execute(
            select(ComplianceEvidence.compliance_entry_id, EvidenceLink)
            .join(EvidenceLink, EvidenceLink.id == ComplianceEvidence.evidence_link_id)
            .where(ComplianceEvidence.compliance_entry_id.in_(compliance_entry_ids))
        )
        for compliance_entry_id, evidence_link in rows.all():
            result[compliance_entry_id].append(evidence_link)
        return result

    async def unlink_all_evidence(self, compliance_entry_id: uuid.UUID) -> None:
        # Used when a re-evaluation (e.g. an on-demand re-run after the
        # requirement's evidence selection changed) needs to replace the
        # entry's evidence set rather than accumulate stale links from a
        # previous run alongside new ones - delete-then-relink rather than
        # trying to diff old vs. new.
        result = await self._session.execute(
            select(ComplianceEvidence).where(
                ComplianceEvidence.compliance_entry_id == compliance_entry_id
            )
        )
        for row in result.scalars().all():
            await self._session.delete(row)
        await self._session.flush()
