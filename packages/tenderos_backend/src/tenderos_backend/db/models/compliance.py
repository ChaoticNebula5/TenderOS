import uuid
from datetime import datetime

from sqlalchemy import (
    REAL,
    TIMESTAMP,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    UniqueConstraint,
    false,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from tenderos_backend.db.models.base import Base, CreatedAtMixin, UUIDPrimaryKeyMixin

# The evidence a resolved pricing finding's note gives (commercial_service):
# text copied from a bid document's chunk, with no knowledge item.
DOCUMENT_EXCERPT = "document_excerpt"
# The source kinds whose excerpt is always a passage of a document: the above,
# and the company's own papers, which have a knowledge item too. Only the
# passage's chunk says which document, and so who may read it. PR 57b: one
# that has lost its chunk is withheld from every role
# (cited_sources.STRANDED_EXCERPT_RULE).
COPIED_FROM_A_DOCUMENT = frozenset({DOCUMENT_EXCERPT, "company_document"})


class EvidenceLink(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    __tablename__ = "evidence_links"
    __table_args__ = (
        CheckConstraint(
            "source_kind IN ("
            "'employee','certification','past_project','capability',"
            "'company_document','client_reference','partner','document_excerpt'"
            ")",
            name="ck_evidence_link_source_kind",
        ),
        CheckConstraint(
            "validity_status IN ('valid','invalid','expired','unknown')",
            name="ck_evidence_link_validity_status",
        ),
        CheckConstraint(
            "knowledge_item_id IS NOT NULL OR source_chunk_id IS NOT NULL",
            name="ck_evidence_link_has_source",
        ),
        UniqueConstraint("tender_id", "content_fingerprint", name="uq_evidence_link_fingerprint"),
        # 041_lookup_and_range_indexes.py (plan item 90): the knowledge reach
        # lookup (list_tender_ids_projecting) finds rows by item.
        Index("idx_evidence_links_knowledge_item", "knowledge_item_id"),
        # PR 57b (migration 060): a chunk is not deleted while a link names
        # it, and every deleted chunk looks its links up here, as removing a
        # document does.
        Index(
            "idx_evidence_links_source_chunk",
            "source_chunk_id",
            postgresql_where=text("source_chunk_id IS NOT NULL"),
        ),
    )

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    knowledge_item_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("knowledge_items.id", ondelete="SET NULL"), nullable=True
    )
    # PR 57b (migration 060): no ON DELETE. A link never loses its chunk:
    # the chunk cannot be deleted while the link names it (before, the link
    # was left with no chunk, and a document excerpt with no text).
    source_chunk_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("document_chunks.id"), nullable=True
    )
    source_kind: Mapped[str] = mapped_column(nullable=False)
    excerpt: Mapped[str | None] = mapped_column(nullable=True)
    confidence: Mapped[float | None] = mapped_column(REAL, nullable=True)
    verified: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    validity_status: Mapped[str] = mapped_column(
        nullable=False, default="unknown", server_default=text("'unknown'")
    )
    content_fingerprint: Mapped[str] = mapped_column(nullable=False)


# PR 51: the values ck_compliance_entry_status allows, in the order a tally
# lists them (gate_summary_service.compliance_review_summary).
COMPLIANCE_ENTRY_STATUSES = (
    "fully_compliant",
    "partially_compliant",
    "non_compliant",
    "clarification_required",
    "evidence_unavailable",
    "not_reviewed",
)


class ComplianceEntry(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "compliance_entries"
    __table_args__ = (
        CheckConstraint(
            "status IN ("
            "'fully_compliant','partially_compliant','non_compliant',"
            "'clarification_required','evidence_unavailable','not_reviewed'"
            ")",
            name="ck_compliance_entry_status",
        ),
        CheckConstraint(
            "automated_status IN ("
            "'fully_compliant','partially_compliant','non_compliant',"
            "'clarification_required','evidence_unavailable','not_reviewed'"
            ")",
            name="ck_compliance_entry_automated_status",
        ),
        CheckConstraint(
            "decided_by IN ('analysis','reviewer')",
            name="ck_compliance_entry_decided_by",
        ),
        # PR 56 (migration 058): a SHA-256 in lower-case hex, or nothing.
        CheckConstraint(
            "analysed_text_hash IS NULL OR analysed_text_hash ~ '^[0-9a-f]{64}$'",
            name="ck_compliance_entry_analysed_text_hash",
        ),
        # Migration 068: domain/compliance_look.py's LoweredBecause names what
        # each one means.
        CheckConstraint(
            "automated_lowered_because IN ("
            "'none_cited','expired','unverified','withdrawn','none_valid','only_part_valid'"
            ")",
            name="ck_compliance_entry_automated_lowered_because",
        ),
        # Every deleted question looks its answer up here (ON DELETE SET
        # NULL below).
        Index(
            "idx_compliance_entries_asked_clarification",
            "asked_clarification_id",
            postgresql_where=text("asked_clarification_id IS NOT NULL"),
        ),
    )

    requirement_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("requirements.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    # The decision in effect: the analysis's answer, or a reviewer's override
    # (decided_by says which). Readiness, proposals and the graph read these.
    status: Mapped[str] = mapped_column(nullable=False)
    reasoning_summary: Mapped[str | None] = mapped_column(nullable=True)
    # Plan item 121: the analysis's own last answer, after the sufficiency
    # check, kept beside the decision so a re-evaluation compares the
    # analysis with itself, never with a reviewer's override (migration 043).
    automated_status: Mapped[str] = mapped_column(nullable=False)
    automated_reasoning_summary: Mapped[str | None] = mapped_column(nullable=True)
    # Migration 068: why automated_status is lower than the model proposed,
    # which automated_reasoning_summary cannot say: that is the model's own
    # sentence for the answer it proposed. Written on every evaluation. Null:
    # not lowered, or the answer is from before 068.
    automated_lowered_because: Mapped[str | None] = mapped_column(nullable=True)
    # Migration 068: the question the analysis's latest answer asks, whatever
    # its status. Written on every evaluation. Null: it asks none, or the
    # answer is from before 068 and nothing says.
    asked_clarification_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("clarification_items.id", ondelete="SET NULL"),
        nullable=True,
    )
    decided_by: Mapped[str] = mapped_column(
        nullable=False, default="analysis", server_default=text("'analysis'")
    )
    confidence: Mapped[float | None] = mapped_column(REAL, nullable=True)
    human_approved: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # Plan item 127 (migration 050): when the requirement's words changed
    # after this decision was made (an edit, a merge or a split). Set with the
    # approval cleared; readiness blocks on it until a person approves or
    # overrides the entry, which clears it. A re-evaluation leaves it.
    requirement_changed_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )
    last_evaluated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )
    # PR 56 (migration 058): the hash of the wording the analysis's last
    # answer was made for, after the same normalisation an edit is compared
    # with (requirement_service._comparable). Null on an entry written
    # before 058, and after any write that was given no wording: unknown,
    # never an older answer's hash. requirement_changed_at says a person has
    # not decided for the current words; this says whether the analysis has
    # answered them.
    analysed_text_hash: Mapped[str | None] = mapped_column(nullable=True)
    # Which answer this is: a person's act names the time their page read, and
    # another time refuses it (compliance_service, ComplianceEntryChangedError).
    # So every write that changes what a person sees of the answer has to move
    # it. A write of this row does by itself (onupdate); one that changes only
    # its proof has to say so, as a merge does.
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )


class ComplianceEvidence(UUIDPrimaryKeyMixin, Base):
    """The proof of an answer, in two sets (migration 067).

    in_effect: the answer in effect (ComplianceEntry.status, whoever gave it)
    rests on the link. cited_by_latest: TenderOS's latest answer cites it.
    They are the same set until a person's answer stands and TenderOS answers
    again; a link can be in both, so one column could not say it. A row in
    neither set is deleted (ck_compliance_evidence_in_a_set).

    Neither has a default: a writer has to say which set it means. What moves
    them is ComplianceRepository.set_latest_evidence and the methods beside
    it."""

    __tablename__ = "compliance_evidence"
    __table_args__ = (
        UniqueConstraint("compliance_entry_id", "evidence_link_id", name="uq_compliance_evidence"),
        CheckConstraint("in_effect OR cited_by_latest", name="ck_compliance_evidence_in_a_set"),
    )

    compliance_entry_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("compliance_entries.id", ondelete="CASCADE"), nullable=False
    )
    evidence_link_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evidence_links.id", ondelete="CASCADE"), nullable=False
    )
    in_effect: Mapped[bool] = mapped_column(Boolean, nullable=False)
    cited_by_latest: Mapped[bool] = mapped_column(Boolean, nullable=False)


class ComplianceEntryPaper(UUIDPrimaryKeyMixin, Base):
    """A company paper the model was given a page of for an answer, cited or
    not (migration 069). A sentence can only hold what its writer was given,
    so these say who may read it: whoever may open every one of them, by the
    kind each has now (domain/services/closed_answers.py).

    The same two sets as ComplianceEvidence's, and neither has a default.
    in_effect: what the answer in effect was written after reading.
    read_for_latest: what TenderOS's latest answer was. A row in neither is
    deleted (ck_compliance_entry_paper_in_a_set).

    No cascade from the document: deleting a paper must not open what was
    written from it. Written and read by CompliancePaperRepository only."""

    __tablename__ = "compliance_entry_papers"
    __table_args__ = (
        UniqueConstraint("compliance_entry_id", "document_id", name="uq_compliance_entry_paper"),
        CheckConstraint("in_effect OR read_for_latest", name="ck_compliance_entry_paper_in_a_set"),
        # A deleted document looks its rows up here, as the key makes it.
        Index("idx_compliance_entry_papers_document", "document_id"),
    )

    compliance_entry_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("compliance_entries.id", ondelete="CASCADE"), nullable=False
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id"), nullable=False
    )
    in_effect: Mapped[bool] = mapped_column(Boolean, nullable=False)
    read_for_latest: Mapped[bool] = mapped_column(Boolean, nullable=False)
