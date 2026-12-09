import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    TIMESTAMP,
    Boolean,
    CheckConstraint,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    UniqueConstraint,
    false,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column

from tenderos_backend.db.models.base import Base, UUIDPrimaryKeyMixin


class PricingDocument(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "pricing_documents"
    __table_args__ = (
        UniqueConstraint("document_id", "sheet_name", name="uq_pricing_document_sheet"),
        CheckConstraint(
            "(grand_total IS NULL AND grand_total_source IS NULL) OR "
            "(grand_total IS NOT NULL AND grand_total_source IS NOT NULL "
            "AND grand_total_source IN ('cell','sum_of_lines'))",
            name="ck_pricing_grand_total_source",
        ),
        CheckConstraint(
            "rows_checked IS NULL OR rows_checked >= 0",
            name="ck_pricing_document_rows_checked",
        ),
    )

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("documents.id", ondelete="CASCADE"), nullable=False
    )
    sheet_name: Mapped[str] = mapped_column(nullable=False)
    # PR 50: written at each validation (commercial_service): the one
    # currency every priced row carries, else None. Never set before PR 50.
    currency: Mapped[str | None] = mapped_column(nullable=True)
    # PR 50 (migration 054, decision 0146): the sheet's total as the workbook
    # holds it, never rounded, and where it came from: 'cell' (the Total
    # row's own number) or 'sum_of_lines' (the supported =SUM formula, summed
    # from the lines). Both None when it cannot be read
    # (pricing_checks.workbook_total).
    grand_total: Mapped[Decimal | None] = mapped_column(Numeric, nullable=True)
    grand_total_source: Mapped[str | None] = mapped_column(nullable=True)
    # PR 54 (migration 057, decision 0150): the line rows the last
    # validation's checks ran over, the Total row not counted. Written with
    # the total, at each validation. Null until then: counting stored cells
    # would say rows exist, not that a check ran.
    rows_checked: Mapped[int | None] = mapped_column(Integer, nullable=True)


# PR 54: which column of the sheet a stored cell is, as the parser read it
# from the header row (parse_pricing_workbook.ParsedPricingCell.role).
# Sorted, as in migration 057.
PRICING_CELL_ROLES: tuple[str, ...] = (
    "currency",
    "grand_total",
    "line_total",
    "quantity",
    "unit_cost",
)


class PricingLineItem(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "pricing_line_items"
    __table_args__ = (
        UniqueConstraint("pricing_document_id", "cell_ref", name="uq_pricing_line_item_cell"),
        UniqueConstraint(
            "pricing_document_id", "content_fingerprint", name="uq_pricing_line_item_fingerprint"
        ),
        CheckConstraint(
            "role IS NULL OR role IN (" + ", ".join(f"'{r}'" for r in PRICING_CELL_ROLES) + ")",
            name="ck_pricing_line_item_role",
        ),
        Index("idx_pricing_line_items_document_row", "pricing_document_id", "row_number"),
    )

    pricing_document_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("pricing_documents.id", ondelete="CASCADE"), nullable=False
    )
    cell_ref: Mapped[str] = mapped_column(nullable=False)
    description: Mapped[str | None] = mapped_column(nullable=True)
    raw_value: Mapped[str | None] = mapped_column(nullable=True)
    numeric_value: Mapped[float | None] = mapped_column(Numeric, nullable=True)
    formula: Mapped[str | None] = mapped_column(nullable=True)
    currency: Mapped[str | None] = mapped_column(nullable=True)
    content_fingerprint: Mapped[str] = mapped_column(nullable=False)
    # PR 54 (migration 057): the sheet row the cell sits on and the column
    # it is, so stored cells can be served as rows without parsing the
    # workbook again. A cell stored before PR 54 has its row (from
    # cell_ref) and no role until the sheet is validated again, when
    # commercial_service._persist_pricing_cells fills both.
    row_number: Mapped[int | None] = mapped_column(Integer, nullable=True)
    role: Mapped[str | None] = mapped_column(nullable=True)


class PricingFinding(UUIDPrimaryKeyMixin, Base):
    __tablename__ = "pricing_findings"
    __table_args__ = (
        CheckConstraint(
            "finding_type IN ("
            "'missing_cell','formula_error','wrong_total','currency_mismatch',"
            "'duplicate_cost','cross_doc_mismatch','unpriced_requirement',"
            "'needs_human_review'"
            ")",
            name="ck_pricing_finding_type",
        ),
        CheckConstraint(
            "severity IN ('critical','major','minor')", name="ck_pricing_finding_severity"
        ),
        UniqueConstraint("tender_id", "content_fingerprint", name="uq_pricing_finding_fingerprint"),
        # PR 57b (migration 060): a sheet is not deleted while a finding
        # names it, and every deleted sheet looks its findings up here.
        Index(
            "idx_pricing_findings_pricing_document",
            "pricing_document_id",
            postgresql_where=text("pricing_document_id IS NOT NULL"),
        ),
    )

    tender_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tenders.id", ondelete="CASCADE"), nullable=False
    )
    finding_type: Mapped[str] = mapped_column(nullable=False)
    # B16 Group 6: which uploaded document this finding came from. NULL
    # for cross_doc_mismatch by design (that finding type's two documents
    # are already both named, symmetrically, via item_a_ref/item_b_ref
    # below); set at creation time for every other finding type. See
    # migration 015's own docstring for why this is a real provenance
    # gap being closed, not only grounding enablement, and why it can't
    # be backfilled for pre-existing rows. PR 57b (migration 060): no ON
    # DELETE. The sheet cannot be deleted while a finding names it.
    pricing_document_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("pricing_documents.id"), nullable=True
    )
    item_a_ref: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    item_b_ref: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    delta: Mapped[float | None] = mapped_column(Numeric, nullable=True)
    severity: Mapped[str] = mapped_column(
        nullable=False, default="major", server_default=text("'major'")
    )
    note: Mapped[str] = mapped_column(nullable=False)
    content_fingerprint: Mapped[str] = mapped_column(nullable=False)
    resolved: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default=false()
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )
