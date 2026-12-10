import uuid
from datetime import datetime

from sqlalchemy import (
    TIMESTAMP,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    UniqueConstraint,
    func,
    text,
    true,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from tenderos_backend.db.models.base import Base, UUIDPrimaryKeyMixin


class ProposalSection(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "proposal_sections"
    __table_args__ = (
        CheckConstraint(
            "status IN ('draft','review','approved')", name="ck_proposal_section_status"
        ),
        UniqueConstraint(
            "tender_id", "section_name", "version", name="uq_proposal_section_version"
        ),
        # PR 52 (migration 056): an editor implies a time; a time with no
        # editor is an edit whose user row was deleted (SET NULL).
        CheckConstraint(
            "last_edited_by IS NULL OR last_edited_at IS NOT NULL",
            name="ck_proposal_section_last_edit",
        ),
    )

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    section_name: Mapped[str] = mapped_column(nullable=False)
    content: Mapped[str] = mapped_column(nullable=False, default="", server_default=text("''"))
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    status: Mapped[str] = mapped_column(
        nullable=False, default="draft", server_default=text("'draft'")
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
    # PR 52 (migration 056): the person who last edited this row's content,
    # and when. Written only by proposal_service.update_section_content. A
    # TenderOS redraft is a new row (version + 1) with neither set, so the
    # name never outlives the text it describes.
    last_edited_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL", name="fk_proposal_sections_last_edited_by"),
        nullable=True,
    )
    last_edited_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)


# PR 58 (migration 061): where a claim sits in its section row's content.
# - located: span_start and span_end are set, and the content's code points
#   [span_start, span_end) are the claim's text;
# - edited: a person's edit changed the claim's text or its boundaries, so
#   its place is not known and it is "not checked since the edit";
# - not_located: a draft gave no span (a draft written without positions);
# - not_recorded: drafted before migration 061.
# A retired claim (retired_at set) has no span and keeps the status it had
# when it was retired, as history.
CLAIM_POSITION_LOCATED = "located"
CLAIM_POSITION_EDITED = "edited"
CLAIM_POSITION_NOT_LOCATED = "not_located"
CLAIM_POSITION_NOT_RECORDED = "not_recorded"
CLAIM_POSITION_STATUSES: tuple[str, ...] = (
    CLAIM_POSITION_LOCATED,
    CLAIM_POSITION_EDITED,
    CLAIM_POSITION_NOT_LOCATED,
    CLAIM_POSITION_NOT_RECORDED,
)


class ProposalClaim(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "proposal_claims"
    __table_args__ = (
        CheckConstraint(
            "claim_type IN ('capability','experience','team','compliance','commercial','other')",
            name="ck_proposal_claim_type",
        ),
        CheckConstraint(
            "grounding_status IN ('grounded','unsupported','needs_review','not_required')",
            name="ck_proposal_claim_grounding_status",
        ),
        CheckConstraint(
            "claim_kind IN ('current','commitment')",
            name="ck_proposal_claim_kind",
        ),
        UniqueConstraint("section_id", "content_fingerprint", name="uq_proposal_claim_fingerprint"),
        # PR 58 (migration 061). Read together, the last two say: a live
        # claim is located exactly when it has a span, and a retired claim
        # has no span whatever its status says.
        CheckConstraint(
            "position_status IN ("
            + ", ".join(f"'{status}'" for status in CLAIM_POSITION_STATUSES)
            + ")",
            name="ck_proposal_claim_position_status",
        ),
        CheckConstraint(
            "(span_start IS NULL) = (span_end IS NULL)", name="ck_proposal_claim_span_pair"
        ),
        CheckConstraint(
            "span_start IS NULL OR (span_start >= 0 AND span_end > span_start)",
            name="ck_proposal_claim_span_order",
        ),
        CheckConstraint(
            f"retired_at IS NOT NULL OR ((position_status = '{CLAIM_POSITION_LOCATED}') "
            "= (span_start IS NOT NULL))",
            name="ck_proposal_claim_span_when_located",
        ),
        CheckConstraint(
            "retired_at IS NULL OR span_start IS NULL",
            name="ck_proposal_claim_retired_unspanned",
        ),
    )

    section_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("proposal_sections.id", ondelete="CASCADE"), nullable=False
    )
    claim_text: Mapped[str] = mapped_column(nullable=False)
    # PR 58 (migration 061): code points into the section row's raw content,
    # start inclusive, end exclusive; both or neither.
    span_start: Mapped[int | None] = mapped_column(Integer, nullable=True)
    span_end: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # One of CLAIM_POSITION_STATUSES. No default in the database: every
    # writer names it (the repository's create_proposal_claim).
    position_status: Mapped[str] = mapped_column(nullable=False)
    # Set when an in-place redraft stops returning the claim; cleared when a
    # later redraft returns it again.
    retired_at: Mapped[datetime | None] = mapped_column(TIMESTAMP(timezone=True), nullable=True)
    claim_type: Mapped[str] = mapped_column(nullable=False)
    is_factual: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default=true()
    )
    # Orthogonal to is_factual, not a replacement - is_factual asks "is this
    # specific and checkable at all"; claim_kind asks "checkable against
    # what we already have (current) or what we're promising for this
    # contract (commitment)". A commitment claim still goes through
    # enforce_claim_grounding exactly like any other is_factual=true claim
    # (unchanged by this addition - see that function's own comment) and
    # still surfaces visibly as "unsupported" when it has no evidence,
    # never silently exempted the way is_factual=false is. This field only
    # changes which bucket a citation-correctness measurement counts a
    # claim into - see KNOWN_LIMITATIONS.md's [B9/B16] entry.
    claim_kind: Mapped[str] = mapped_column(
        nullable=False, default="current", server_default="current"
    )
    grounding_status: Mapped[str] = mapped_column(
        nullable=False, default="needs_review", server_default=text("'needs_review'")
    )
    content_fingerprint: Mapped[str] = mapped_column(nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )


class ProposalClaimEvidence(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "proposal_claim_evidence"
    __table_args__ = (
        UniqueConstraint(
            "proposal_claim_id", "evidence_link_id", name="uq_proposal_claim_evidence"
        ),
    )

    proposal_claim_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("proposal_claims.id", ondelete="CASCADE"), nullable=False
    )
    evidence_link_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("evidence_links.id", ondelete="CASCADE"), nullable=False
    )


class ProposalClaimRequirement(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "proposal_claim_requirements"
    __table_args__ = (
        UniqueConstraint(
            "proposal_claim_id", "requirement_id", name="uq_proposal_claim_requirement"
        ),
    )

    proposal_claim_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("proposal_claims.id", ondelete="CASCADE"), nullable=False
    )
    requirement_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("requirements.id", ondelete="CASCADE"), nullable=False
    )


class ProposalClaimEmployee(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "proposal_claim_employees"
    __table_args__ = (
        UniqueConstraint(
            "proposal_claim_id",
            "employee_knowledge_item_id",
            name="uq_proposal_claim_employee",
        ),
        # 041_lookup_and_range_indexes.py (plan item 90): the knowledge reach
        # lookup (list_tender_ids_projecting) finds rows by item.
        Index("idx_proposal_claim_employees_item", "employee_knowledge_item_id"),
    )

    proposal_claim_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("proposal_claims.id", ondelete="CASCADE"), nullable=False
    )
    employee_knowledge_item_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("knowledge_items.id", ondelete="CASCADE"), nullable=False
    )
