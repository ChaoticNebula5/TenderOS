"""Who set a document's kind, a workbook's unit, a requirement's source mark

PR 57, the first half of item 66's B8: people set and correct a bid
document's kind, a pricing workbook has a unit, and a requirement whose
source is not a document extraction reads is marked until a person has
looked at it.

documents:
- kind_set_by uuid NULL (FK users.id ON DELETE SET NULL) and kind_set_at:
  the person who last set the kind, and when. Both null means the kind is
  the guess made from the file name at upload. ck_document_kind_set runs one
  way only (a setter needs a time): deleting the user nulls the setter and
  leaves the time, which "both or neither" would refuse.
- amount_unit text NULL, one of rupees, lakhs, crores: how a workbook's
  figures are to be read. Only a pricing workbook has one
  (ck_document_amount_unit_kind), so a change of kind away from a workbook
  has to clear the unit in the same statement.
- amount_unit_set_by (the same foreign key shape) and amount_unit_set_at. A
  unit has a time and a time has a unit; a setter needs a time
  (ck_document_amount_unit_set).
- No data: every existing kind is a guess and no unit was ever recorded. No
  index for the two foreign keys: uploaded_by has none, and nothing deletes
  a user.

requirements:
- source_marked_at and source_mark_reason, both or neither
  (ck_requirement_source_mark). The reason names what is true of the
  requirement's primary source now, never what somebody did. This migration
  allows one reason, not_a_source: the source's document is of a kind
  requirement extraction does not read. The next migration widens the list
  together with the columns that make its other reasons readable.
- ck_requirement_source_mark_live: a set-aside requirement is never marked,
  so setting one aside has to clear the mark in the same statement.
- idx_requirements_source_chunk on (source_chunk_id). "The requirements
  whose source is on this document" is what every writer of the mark asks,
  and the table had no index for it.
- Data: every requirement that is not set aside and whose primary source is
  on a document of a kind extraction does not read is marked not_a_source.
  Measured on 2026-12-06 (2,693 development requirements, read-only): 341
  requirements on 111 bids, all on a pricing workbook, extracted before
  workbooks were skipped. Nobody acted, so no history row is written, and
  updated_at, human_reviewed and compliance are left alone.

Downgrade refuses while a bid's document holds a kind other than the six
given from a file name: the code before this reads every kind but the
workbook as tender text, so a bid's resume or bidder document would be read
as requirements by the next extraction. Otherwise it drops all of the
above. It cannot give back what it drops: the marks, the units, and who set
a kind and when. A kind a person set stays in doc_type.

Revision ID: 059_document_kinds
Revises: 058_manual_analysis
Create Date: 2026-12-06 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "059_document_kinds"
down_revision: str | None = "058_manual_analysis"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The same lists as the application's (core/document_kinds.py and the two
# models); a unit test compares them, since a migration must not import
# application code.
_REQUIREMENT_SOURCES = ("rfp", "amendment", "clarification", "annexure", "unclassified")
_PRICING_WORKBOOK = "pricing_workbook"
# Every kind the file-name guess can give a bid's document.
_GUESSED_KINDS = (*_REQUIREMENT_SOURCES, _PRICING_WORKBOOK)
_AMOUNT_UNITS = ("rupees", "lakhs", "crores")
_NOT_A_SOURCE = "not_a_source"
_SOURCE_MARK_REASONS = (_NOT_A_SOURCE,)


def _in(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{value}'" for value in values)


def upgrade() -> None:
    # documents
    op.add_column(
        "documents", sa.Column("kind_set_by", postgresql.UUID(as_uuid=True), nullable=True)
    )
    op.add_column("documents", sa.Column("kind_set_at", sa.TIMESTAMP(timezone=True), nullable=True))
    op.create_foreign_key(
        "fk_documents_kind_set_by",
        "documents",
        "users",
        ["kind_set_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_check_constraint(
        "ck_document_kind_set", "documents", "kind_set_by IS NULL OR kind_set_at IS NOT NULL"
    )
    op.add_column("documents", sa.Column("amount_unit", sa.Text(), nullable=True))
    op.create_check_constraint(
        "ck_document_amount_unit",
        "documents",
        f"amount_unit IS NULL OR amount_unit IN ({_in(_AMOUNT_UNITS)})",
    )
    op.create_check_constraint(
        "ck_document_amount_unit_kind",
        "documents",
        f"amount_unit IS NULL OR doc_type = '{_PRICING_WORKBOOK}'",
    )
    op.add_column(
        "documents", sa.Column("amount_unit_set_by", postgresql.UUID(as_uuid=True), nullable=True)
    )
    op.add_column(
        "documents", sa.Column("amount_unit_set_at", sa.TIMESTAMP(timezone=True), nullable=True)
    )
    op.create_foreign_key(
        "fk_documents_amount_unit_set_by",
        "documents",
        "users",
        ["amount_unit_set_by"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_check_constraint(
        "ck_document_amount_unit_set",
        "documents",
        "(amount_unit IS NULL) = (amount_unit_set_at IS NULL) "
        "AND (amount_unit_set_by IS NULL OR amount_unit_set_at IS NOT NULL)",
    )

    # requirements
    op.add_column(
        "requirements", sa.Column("source_marked_at", sa.TIMESTAMP(timezone=True), nullable=True)
    )
    op.add_column("requirements", sa.Column("source_mark_reason", sa.Text(), nullable=True))
    # Before the constraints below, which then check every row it wrote. A
    # set-aside requirement is left unmarked: nobody is asked to review it.
    op.execute(
        f"""
        UPDATE requirements r
           SET source_marked_at = now(), source_mark_reason = '{_NOT_A_SOURCE}'
          FROM document_chunks c
          JOIN documents d ON d.id = c.document_id
         WHERE c.id = r.source_chunk_id
           AND r.rejected_at IS NULL
           AND d.doc_type NOT IN ({_in(_REQUIREMENT_SOURCES)})
        """
    )
    op.create_check_constraint(
        "ck_requirement_source_mark",
        "requirements",
        "(source_marked_at IS NULL) = (source_mark_reason IS NULL)",
    )
    op.create_check_constraint(
        "ck_requirement_source_mark_reason",
        "requirements",
        f"source_mark_reason IS NULL OR source_mark_reason IN ({_in(_SOURCE_MARK_REASONS)})",
    )
    op.create_check_constraint(
        "ck_requirement_source_mark_live",
        "requirements",
        "source_mark_reason IS NULL OR rejected_at IS NULL",
    )
    op.create_index("idx_requirements_source_chunk", "requirements", ["source_chunk_id"])


def downgrade() -> None:
    # A count only in the message: no id, no file name.
    other_kinds = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT count(*) FROM documents "
                f"WHERE tender_id IS NOT NULL AND doc_type NOT IN ({_in(_GUESSED_KINDS)})"
            )
        )
        .scalar_one()
    )
    if other_kinds:
        raise RuntimeError(
            "refusing to downgrade 059_document_kinds: "
            f"{other_kinds} bid document(s) hold a kind other than {', '.join(_GUESSED_KINDS)}. "
            "The code before 059 reads every kind but the pricing workbook as tender text, "
            "so the next extraction would read them as requirements."
        )

    op.drop_index("idx_requirements_source_chunk", table_name="requirements")
    op.drop_constraint("ck_requirement_source_mark_live", "requirements", type_="check")
    op.drop_constraint("ck_requirement_source_mark_reason", "requirements", type_="check")
    op.drop_constraint("ck_requirement_source_mark", "requirements", type_="check")
    op.drop_column("requirements", "source_mark_reason")
    op.drop_column("requirements", "source_marked_at")

    op.drop_constraint("ck_document_amount_unit_set", "documents", type_="check")
    op.drop_constraint("fk_documents_amount_unit_set_by", "documents", type_="foreignkey")
    op.drop_column("documents", "amount_unit_set_at")
    op.drop_column("documents", "amount_unit_set_by")
    op.drop_constraint("ck_document_amount_unit_kind", "documents", type_="check")
    op.drop_constraint("ck_document_amount_unit", "documents", type_="check")
    op.drop_column("documents", "amount_unit")
    op.drop_constraint("ck_document_kind_set", "documents", type_="check")
    op.drop_constraint("fk_documents_kind_set_by", "documents", type_="foreignkey")
    op.drop_column("documents", "kind_set_at")
    op.drop_column("documents", "kind_set_by")
