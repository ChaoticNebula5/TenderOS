"""Which proof an answer rests on, and which TenderOS's latest answer cites

compliance_evidence:
- in_effect boolean NOT NULL: the answer in effect rests on the link.
- cited_by_latest boolean NOT NULL: TenderOS's latest answer cites it.
- ck_compliance_evidence_in_a_set: a row is in one of the two at least.

Before this a link was only ever added to an answer, so an answer kept the
proof of every earlier one and nothing said which it rests on now.

What the rows of before get: both, true. Nothing stored says which answer
cited a link, so nothing is guessed and no bid reads differently after this
migration. An answer lets go of its older proof the next time its requirement
is checked.

No default is left on either column: a writer has to say which set it means.

Downgrade drops the check and the two columns and keeps every row, so an
answer again reads as resting on every link it has, a link only TenderOS's
latest answer cites included. That is what 066's code does with them.

Revision ID: 067_compliance_proof_sets
Revises: 066_why_a_check_failed
Create Date: 2026-12-30 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "067_compliance_proof_sets"
down_revision: str | None = "066_why_a_check_failed"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The default fills the rows that exist, in the statement that adds the
    # column, and is taken away again.
    for name in ("in_effect", "cited_by_latest"):
        op.add_column(
            "compliance_evidence",
            sa.Column(name, sa.Boolean(), nullable=False, server_default=sa.true()),
        )
        op.alter_column("compliance_evidence", name, server_default=None)
    op.create_check_constraint(
        "ck_compliance_evidence_in_a_set", "compliance_evidence", "in_effect OR cited_by_latest"
    )


def downgrade() -> None:
    op.drop_constraint("ck_compliance_evidence_in_a_set", "compliance_evidence", type_="check")
    op.drop_column("compliance_evidence", "cited_by_latest")
    op.drop_column("compliance_evidence", "in_effect")
