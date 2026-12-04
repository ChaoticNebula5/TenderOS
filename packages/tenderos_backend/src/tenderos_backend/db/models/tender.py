import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    TIMESTAMP,
    BigInteger,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Numeric,
    false,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from tenderos_backend.db.models.base import Base, CreatedAtMixin, UUIDPrimaryKeyMixin

# PR 51 (migration 055, decision 0147): a bid's status. Nothing in the
# workflow writes it; a person does, through PATCH. "created" is the one
# open status (the Home read lists open bids); the other four close a bid.
# ck_tender_status lists these, so a new status needs a migration.
OPEN_TENDER_STATUSES = ("created",)
CLOSED_TENDER_STATUSES = ("submitted", "withdrawn", "won", "lost")
TENDER_STATUSES = OPEN_TENDER_STATUSES + CLOSED_TENDER_STATUSES


class Tender(UUIDPrimaryKeyMixin, CreatedAtMixin, Base):
    __tablename__ = "tenders"
    __table_args__ = (
        Index("idx_tenders_org_status", "organization_id", "status"),
        # PR 50 (migration 054, decision 0146).
        CheckConstraint(
            "tender_number IS NULL OR (tender_number = btrim(tender_number) "
            "AND char_length(tender_number) BETWEEN 1 AND 100)",
            name="ck_tender_number_trimmed",
        ),
        CheckConstraint(
            "estimated_value IS NULL OR estimated_value >= 0",
            name="ck_tender_estimated_value_not_negative",
        ),
        CheckConstraint(
            "due_time_set = false OR submission_due_at IS NOT NULL",
            name="ck_tender_due_time_needs_due",
        ),
        CheckConstraint(
            "status IN (" + ",".join(f"'{s}'" for s in TENDER_STATUSES) + ")",
            name="ck_tender_status",
        ),
    )

    organization_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("organizations.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(nullable=False)
    client_name: Mapped[str | None] = mapped_column(nullable=True)
    # PR 50: the bid's published facts (core/bid_facts.py has the rules).
    # Not unique: a re-tender can carry the same number.
    tender_number: Mapped[str | None] = mapped_column(nullable=True)
    # INR, rupees and paise.
    estimated_value: Mapped[Decimal | None] = mapped_column(Numeric(16, 2), nullable=True)
    # The due time as an instant, shown in IST (core/ist.py). due_time_set
    # false: a date was given without a time and this is 23:59:59 IST of it.
    submission_due_at: Mapped[datetime | None] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )
    due_time_set: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    status: Mapped[str] = mapped_column(nullable=False, default="created", server_default="created")
    state_version: Mapped[int] = mapped_column(
        BigInteger, nullable=False, default=0, server_default="0"
    )
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id"), nullable=True
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
