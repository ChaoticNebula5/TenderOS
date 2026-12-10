"""Where a proposal claim sits in its section's text, and its retirement

PR 58 (B9, claim positions): every sentence of a drafted section is a claim,
and each claim records the span of its section row's content it is. A
person's edit keeps a claim's span when its text is unchanged and clears it
otherwise; an in-place redraft retires the claims it no longer returns.

proposal_claims:
- span_start integer NULL, span_end integer NULL: code points into the
  section row's raw content, start inclusive, end exclusive.
- position_status text NOT NULL: located (the span is set and slices to the
  claim's text), edited (a person's edit changed its text or boundaries),
  not_located (a draft gave no span), not_recorded (drafted before this
  migration). Added with the default not_recorded, which fills every
  existing row (development, 10 Dec: 1,270), then the default is dropped,
  so every writer after this names the status.
- retired_at timestamptz NULL: set when an in-place redraft stops returning
  the claim. A retired claim keeps its position_status as history: what it
  was when it was retired.
- ck_proposal_claim_position_status: one of the four.
- ck_proposal_claim_span_pair: both ends or neither.
- ck_proposal_claim_span_order: a span starts at 0 or later and is not
  empty.
- ck_proposal_claim_span_when_located: a live claim is located exactly when
  it has a span. Scoped to live claims, because a retired claim keeps
  `located` with no span.
- ck_proposal_claim_retired_unspanned: a retired claim has no span (it is
  not in the text).

No index: the readers of current claims go by section_id, which leads
uq_proposal_claim_fingerprint. No check that the span slices to the claim's
text: a check cannot read the section row. Persist and the edit enforce it.

Downgrade refuses, with counts only, while any claim is retired: the schema
before this would serve a retired claim as current. Otherwise it drops all
of the above; positions are given up, as the schema before had none.

Revision ID: 061_claim_positions
Revises: 060_document_versions
Create Date: 2026-12-10 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "061_claim_positions"
down_revision: str | None = "060_document_versions"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The same list as the application's (db/models/proposal.py's
# CLAIM_POSITION_STATUSES); tests/unit/test_claim_position_statuses.py
# compares them, since a migration must not import application code.
_LOCATED = "located"
_EDITED = "edited"
_NOT_LOCATED = "not_located"
_NOT_RECORDED = "not_recorded"
_POSITION_STATUSES = (_LOCATED, _EDITED, _NOT_LOCATED, _NOT_RECORDED)


def _in(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{value}'" for value in values)


# (name, condition), in the order they are added.
_CHECKS = (
    (
        "ck_proposal_claim_position_status",
        f"position_status IN ({_in(_POSITION_STATUSES)})",
    ),
    ("ck_proposal_claim_span_pair", "(span_start IS NULL) = (span_end IS NULL)"),
    (
        "ck_proposal_claim_span_order",
        "span_start IS NULL OR (span_start >= 0 AND span_end > span_start)",
    ),
    (
        "ck_proposal_claim_span_when_located",
        f"retired_at IS NOT NULL OR ((position_status = '{_LOCATED}') = (span_start IS NOT NULL))",
    ),
    ("ck_proposal_claim_retired_unspanned", "retired_at IS NULL OR span_start IS NULL"),
)


def upgrade() -> None:
    op.add_column("proposal_claims", sa.Column("span_start", sa.Integer(), nullable=True))
    op.add_column("proposal_claims", sa.Column("span_end", sa.Integer(), nullable=True))
    op.add_column(
        "proposal_claims",
        sa.Column(
            "position_status",
            sa.Text(),
            nullable=False,
            server_default=sa.text(f"'{_NOT_RECORDED}'"),
        ),
    )
    op.alter_column("proposal_claims", "position_status", server_default=None)
    op.add_column(
        "proposal_claims", sa.Column("retired_at", sa.TIMESTAMP(timezone=True), nullable=True)
    )
    for name, condition in _CHECKS:
        op.create_check_constraint(name, "proposal_claims", condition)


def downgrade() -> None:
    # Counts only in the message: no id.
    retired = (
        op.get_bind()
        .execute(sa.text("SELECT count(*) FROM proposal_claims WHERE retired_at IS NOT NULL"))
        .scalar_one()
    )
    if retired:
        raise RuntimeError(
            f"refusing to downgrade 061_claim_positions: {retired} retired claim(s). "
            "The schema before 061 would serve them as current."
        )

    for name, _condition in reversed(_CHECKS):
        op.drop_constraint(name, "proposal_claims", type_="check")
    op.drop_column("proposal_claims", "retired_at")
    op.drop_column("proposal_claims", "position_status")
    op.drop_column("proposal_claims", "span_end")
    op.drop_column("proposal_claims", "span_start")
