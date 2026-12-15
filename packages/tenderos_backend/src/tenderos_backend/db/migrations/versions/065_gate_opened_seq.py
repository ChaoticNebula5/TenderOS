"""approval_gates.opened_seq: a run's newest gate by a number, not a clock

A run's gates were ordered by requested_at, the database's now() at the
insert, and that clock can step back: a gate opened after another could sort
before it. The re-drive tool, the run reaper, the outbox cleanup, the Home
read and the gates read all pick a gate by that order. opened_seq is the
number the database gives each gate as it is inserted. A run has one gate
open at a time, so within a run that is the order its gates opened in.

An identity column, not a sequence the code calls (as 044 needed for a
report that is reused): a gate row is never opened twice, so one number at
the insert is enough, and GENERATED ALWAYS makes Postgres refuse any other
write to it.

Upgrade:
1. adds opened_seq, nullable;
2. numbers the existing rows in today's order (requested_at, then id);
3. sets it NOT NULL and makes it GENERATED ALWAYS AS IDENTITY, which creates
   the sequence it owns. Adding the column as an identity in step 1 would
   number the rows in the order they lie on disk;
4. moves that sequence past the largest number;
5. adds the unique key (workflow_run_id, opened_seq), whose index serves
   every read of a run's gates in order.

A run whose gates a clock step had already put out of order keeps that
order: nothing stored says otherwise.

Downgrade drops the key and the column; the column's sequence goes with it.
requested_at is still written, so the order returns to it, and no row is
lost.

Revision ID: 065_gate_opened_seq
Revises: 064_claim_regrounding_operation
Create Date: 2026-12-15 00:00:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "065_gate_opened_seq"
down_revision: str | None = "064_claim_regrounding_operation"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_BACKFILL = """
UPDATE approval_gates g
SET opened_seq = numbered.n
FROM (
    SELECT id, row_number() OVER (ORDER BY requested_at, id) AS n
    FROM approval_gates
) numbered
WHERE g.id = numbered.id
"""

# setval(seq, n, true) makes the next number n + 1; with no rows, setval(seq,
# 1, false) makes it 1.
_ADVANCE = """
SELECT CASE
    WHEN max(opened_seq) IS NULL
        THEN setval(pg_get_serial_sequence('approval_gates', 'opened_seq'), 1, false)
    ELSE setval(pg_get_serial_sequence('approval_gates', 'opened_seq'), max(opened_seq), true)
END
FROM approval_gates
"""


def upgrade() -> None:
    op.add_column("approval_gates", sa.Column("opened_seq", sa.BigInteger(), nullable=True))
    op.execute(_BACKFILL)
    op.alter_column("approval_gates", "opened_seq", nullable=False)
    op.execute(
        "ALTER TABLE approval_gates ALTER COLUMN opened_seq ADD GENERATED ALWAYS AS IDENTITY"
    )
    op.execute(_ADVANCE)
    op.create_unique_constraint(
        "uq_gate_opened_seq", "approval_gates", ["workflow_run_id", "opened_seq"]
    )


def downgrade() -> None:
    op.drop_constraint("uq_gate_opened_seq", "approval_gates", type_="unique")
    op.drop_column("approval_gates", "opened_seq")
