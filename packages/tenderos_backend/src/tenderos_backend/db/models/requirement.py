import uuid
from datetime import datetime

from sqlalchemy import (
    REAL,
    TIMESTAMP,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    false,
    func,
    true,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from tenderos_backend.db.models.base import Base, CreatedAtMixin, UUIDPrimaryKeyMixin


class RequirementCitation(Base):
    """Plan item 125 (migration 045): every chunk a requirement was found in.

    The chunker carries a chunk's trailing lines into the next one
    (ingestion/chunk.py, OVERLAP_CHARS), so a short requirement there is found
    whole in both. Extraction keeps one row for it and records both chunks
    here. The primary citation is here too and stays in
    requirements.source_chunk_id. A composite key. Deleting the requirement
    deletes its citations; the chunk cannot be deleted while it is cited
    (PR 57b, migration 060: before, the citation went with the chunk). A
    re-parse never deletes a chunk now, it retires it, so a citation always
    names the text the requirement was read from.
    """

    __tablename__ = "requirement_citations"
    __table_args__ = (
        # Extraction asks which requirements cite a given chunk.
        Index("idx_requirement_citations_chunk", "chunk_id"),
    )

    requirement_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("requirements.id", ondelete="CASCADE"),
        primary_key=True,
    )
    chunk_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("document_chunks.id"),
        primary_key=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )


class RequirementKey(Base):
    """Plan item 126 (migration 046): every extraction key that finds a
    requirement.

    Extraction keys a requirement by sha256(document | chunk | normalized
    text) and looks the key up here. A requirement answers to several keys:
    its own, an overlap copy's (plan item 125), and after a manual merge each
    original's, after a split the original's (its first part). Every
    requirement's content_fingerprint is here, split parts' included.
    """

    __tablename__ = "requirement_keys"
    __table_args__ = (
        # Merge and split move and copy a requirement's keys.
        Index("idx_requirement_keys_requirement", "requirement_id"),
    )

    content_fingerprint: Mapped[str] = mapped_column(primary_key=True)
    requirement_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("requirements.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )


class RequirementCodeCounter(Base):
    """Migration 046 (the user's review of PR 39): the last number handed
    out for a display code prefix in a bid ("ELIG" -> 4 after ELIG-004).
    Extraction and split take the next one; a merge deleting a row never
    gives its number out again, as a count of the category's rows did."""

    __tablename__ = "requirement_code_counters"

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), primary_key=True
    )
    prefix: Mapped[str] = mapped_column(primary_key=True)
    last_number: Mapped[int] = mapped_column(Integer, nullable=False)


# PR 57 (migration 059): why a requirement's source is marked. A reason
# names what is true of the requirement's primary source now, never what
# somebody did:
# - replaced: the source's document has a newer version (PR 57b);
# - not_a_source: the source's document is of a kind requirement extraction
#   does not read (core.document_kinds.REQUIREMENT_SOURCES), whether a
#   person set that kind or it was guessed from the file name;
# - text_gone: the file, as it now reads, no longer holds the source's text
#   (its chunk is retired, PR 57b).
# Only the reasons this schema can read from the source are allowed: a
# stored reason nothing can check would be cleared as "no longer true".
# Migration 060 added the two whose columns it added. In
# domain/requirement_source.py's order, widest first.
SOURCE_MARK_REPLACED = "replaced"
SOURCE_MARK_NOT_A_SOURCE = "not_a_source"
SOURCE_MARK_TEXT_GONE = "text_gone"
SOURCE_MARK_REASONS: tuple[str, ...] = (
    SOURCE_MARK_REPLACED,
    SOURCE_MARK_NOT_A_SOURCE,
    SOURCE_MARK_TEXT_GONE,
)


class Requirement(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    __tablename__ = "requirements"
    __table_args__ = (
        CheckConstraint(
            "category IN ("
            "'technical','staffing','experience','commercial',"
            "'eligibility','submission','legal','security','other'"
            ")",
            name="ck_requirement_category",
        ),
        UniqueConstraint("tender_id", "content_fingerprint", name="uq_requirement_fingerprint"),
        # 035_requirement_check_time.py (plan item 59, Q5).
        CheckConstraint(
            "verified = false OR verification_checked_at IS NOT NULL",
            name="ck_requirement_verified_has_check_time",
        ),
        # Migration 066: the last check's two answers, both or neither; with
        # them there is a check time and `verified` is both together; no
        # sentence without them.
        CheckConstraint(
            "(supported_by_source IS NULL) = (mandatory_language_supported IS NULL)",
            name="ck_requirement_check_answers",
        ),
        CheckConstraint(
            "supported_by_source IS NULL OR (verification_checked_at IS NOT NULL "
            "AND verified = (supported_by_source AND mandatory_language_supported))",
            name="ck_requirement_check_answers_agree",
        ),
        CheckConstraint(
            "verification_reasoning IS NULL OR supported_by_source IS NOT NULL",
            name="ck_requirement_check_reasoning",
        ),
        # 004_requirements.py
        Index("idx_requirements_tender_category", "tender_id", "category", "mandatory"),
        # PR 57 (migration 059): the source mark. A time and a reason, both
        # or neither; the reason is one of SOURCE_MARK_REASONS; a set-aside
        # requirement is never marked, so setting one aside clears the mark
        # in the same statement or is refused here.
        CheckConstraint(
            "(source_marked_at IS NULL) = (source_mark_reason IS NULL)",
            name="ck_requirement_source_mark",
        ),
        CheckConstraint(
            "source_mark_reason IS NULL OR source_mark_reason IN ("
            + ", ".join(f"'{reason}'" for reason in SOURCE_MARK_REASONS)
            + ")",
            name="ck_requirement_source_mark_reason",
        ),
        CheckConstraint(
            "source_mark_reason IS NULL OR rejected_at IS NULL",
            name="ck_requirement_source_mark_live",
        ),
        # "The requirements whose source is on this document": what every
        # writer of the mark asks, through the document's chunks.
        Index("idx_requirements_source_chunk", "source_chunk_id"),
    )

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    display_code: Mapped[str] = mapped_column(nullable=False)
    requirement_text: Mapped[str] = mapped_column(nullable=False)
    normalized_text: Mapped[str] = mapped_column(nullable=False)
    category: Mapped[str] = mapped_column(nullable=False)
    mandatory: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    source_chunk_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("document_chunks.id"), nullable=False
    )
    confidence: Mapped[float | None] = mapped_column(REAL, nullable=True)
    verified: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    # When a verdict was last written, from the database clock. With
    # verified: not checked yet (false, null), verification failed (false, a
    # time), verified (true, a time). A text edit sets both back.
    verification_checked_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )
    # Migration 066: why the last check said what `verified` says, written
    # with it by RequirementRepository.set_verdict_for_text only. Null when
    # there is no verdict, and for a verdict from before 066 or whose source
    # chunk has moved since. The sentence may quote the page, so it is served
    # by the page's own rule and goes nowhere else: no audit row, log, graph
    # or pack. The response's field has another name on purpose, so no schema
    # can pick this column up by itself.
    supported_by_source: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    mandatory_language_supported: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    verification_reasoning: Mapped[str | None] = mapped_column(Text, nullable=True)
    human_reviewed: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    rejected_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    # PR 57 (migration 059): set while the requirement's primary source is
    # in a state a person has not yet looked at (SOURCE_MARK_REASONS). The
    # time is when it was marked, not when the source changed: for a row
    # migration 059 marked, nothing changed. It does not touch
    # human_reviewed or compliance. Cleared by a person's confirm, edit or
    # set aside.
    source_marked_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )
    source_mark_reason: Mapped[str | None] = mapped_column(nullable=True)
    content_fingerprint: Mapped[str] = mapped_column(nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )


class SubmissionItem(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "submission_items"
    __table_args__ = (
        CheckConstraint(
            "status IN ('missing','present','needs_review','not_applicable')",
            name="ck_submission_item_status",
        ),
        UniqueConstraint("tender_id", "content_fingerprint", name="uq_submission_item_fingerprint"),
    )

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(nullable=False)
    mandatory: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )
    source_chunk_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("document_chunks.id"), nullable=True
    )
    matched_document_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id"), nullable=True
    )
    status: Mapped[str] = mapped_column(nullable=False, default="missing", server_default="missing")
    content_fingerprint: Mapped[str] = mapped_column(nullable=False)


# Who raised a question (ClarificationItem.raised_by): the reading of the
# tender's documents, or an answer about one requirement.
RAISED_BY_EXTRACTION = "extraction"
RAISED_BY_COMPLIANCE = "compliance"


class ClarificationItem(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    __tablename__ = "clarification_items"
    __table_args__ = (
        CheckConstraint(
            "status IN ('open','answered','waived','closed')",
            name="ck_clarification_item_status",
        ),
        CheckConstraint(
            "raised_by IN ('extraction','compliance')",
            name="ck_clarification_item_raised_by",
        ),
        UniqueConstraint(
            "tender_id", "content_fingerprint", name="uq_clarification_item_fingerprint"
        ),
    )

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    requirement_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("requirements.id", ondelete="CASCADE"), nullable=True
    )
    question: Mapped[str] = mapped_column(nullable=False)
    reason: Mapped[str | None] = mapped_column(nullable=True)
    # Migration 068. No default: a writer has to say. A compliance answer's
    # questions are closed and opened again with the answer
    # (compliance_service._settle_questions); the extraction's never are.
    raised_by: Mapped[str] = mapped_column(nullable=False)
    status: Mapped[str] = mapped_column(nullable=False, default="open", server_default="open")
    resolution: Mapped[str | None] = mapped_column(nullable=True)
    content_fingerprint: Mapped[str] = mapped_column(nullable=False)
