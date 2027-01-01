"""Which company papers an answer was written after reading

compliance_entry_papers, one row for an answer and a document:
- compliance_entry_id uuid NOT NULL, a compliance_entries row, deleted with it.
- document_id uuid NOT NULL, a documents row. No cascade: a paper that was
  read for an answer cannot be deleted, because the row is what keeps the
  answer's sentence from people who may not open the paper.
- in_effect boolean NOT NULL: the answer in effect was written after reading
  it.
- read_for_latest boolean NOT NULL: TenderOS's latest answer was.
- uq_compliance_entry_paper: one row for each pair.
- ck_compliance_entry_paper_in_a_set: a row is in one of the two at least.
- idx_compliance_entry_papers_document, for a document's deletion.

What the answers of before get: nothing. No company paper could be in a
library, so none was read for them.

No default on either column: a writer has to say which set it means.

What is locked while it runs: the table is new and empty. Its two keys lock
compliance_entries and documents against writes for a moment, and no row of
either is read.

Downgrade drops the table. Code from before it serves every answer's sentence
to every member, so it is refused while a row names a money paper. A row that
names an ordinary paper is lost, and with it the knowledge that an answer has
to close if the paper is found to be a money paper later.

Revision ID: 069_compliance_entry_papers
Revises: 068_compliance_lowered_question
Create Date: 2026-12-31 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "069_compliance_entry_papers"
down_revision: str | None = "068_compliance_lowered_question"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# core/document_kinds.MONEY_PAPER_KINDS as it was. A migration imports no
# application code; tests/unit/test_document_kind_lists.py holds the two equal.
_MONEY_PAPER_KINDS = (
    "audited_accounts",
    "bank_guarantee",
    "company_unsorted",
    "tax_paper",
    "turnover_certificate",
)


def upgrade() -> None:
    op.create_table(
        "compliance_entry_papers",
        sa.Column(
            "id",
            postgresql.UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        sa.Column(
            "compliance_entry_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("compliance_entries.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "document_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("documents.id"),
            nullable=False,
        ),
        sa.Column("in_effect", sa.Boolean(), nullable=False),
        sa.Column("read_for_latest", sa.Boolean(), nullable=False),
        sa.UniqueConstraint("compliance_entry_id", "document_id", name="uq_compliance_entry_paper"),
        sa.CheckConstraint(
            "in_effect OR read_for_latest", name="ck_compliance_entry_paper_in_a_set"
        ),
    )
    op.create_index(
        "idx_compliance_entry_papers_document", "compliance_entry_papers", ["document_id"]
    )


def downgrade() -> None:
    # Counts only in the message: no id and no paper's name.
    closed = (
        op.get_bind()
        .execute(
            sa.text(
                "SELECT count(DISTINCT p.compliance_entry_id) FROM compliance_entry_papers p "
                "JOIN documents d ON d.id = p.document_id WHERE d.doc_type = ANY(:kinds)"
            ),
            {"kinds": list(_MONEY_PAPER_KINDS)},
        )
        .scalar_one()
    )
    if closed:
        raise RuntimeError(
            f"refusing to downgrade 069_compliance_entry_papers: {closed} answer(s) were "
            "written after reading a money paper. The code before 069 would show their "
            "sentences to every member."
        )
    op.drop_table("compliance_entry_papers")
