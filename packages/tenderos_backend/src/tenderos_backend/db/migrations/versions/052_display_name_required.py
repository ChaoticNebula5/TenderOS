"""users.display_name: required, trimmed, 1 to 80 characters

PR 48, item 66's B2a (decision 0144). A person is named by their display
name everywhere a screen says who they are, and nothing falls back to their
email. Registration now requires a name; this migration gives every
existing user one:

- a NULL or blank name becomes the email's local part, cut to 80 characters
  (development data only; 409 of 417 users in the development database on
  2026-12-02, all NULL);
- the column becomes NOT NULL;
- ck_user_display_name: the name equals its own btrim (no surrounding
  spaces) and is 1 to 80 characters. The rest of the rule (no control
  characters) is core/display_name.py, which Postgres cannot express.

Downgrade drops the check and NOT NULL. The backfilled names stay: nothing
records which rows were backfilled.

Revision ID: 052_display_name_required
Revises: 051_import_item_project_links
Create Date: 2026-12-02 00:00:00

"""

from collections.abc import Sequence

from alembic import op

revision: str = "052_display_name_required"  # alembic_version holds 32 characters
down_revision: str | None = "051_import_item_project_links"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute(
        "UPDATE users SET display_name = left(split_part(email, '@', 1), 80) "
        "WHERE display_name IS NULL OR btrim(display_name) = ''"
    )
    op.alter_column("users", "display_name", nullable=False)
    op.create_check_constraint(
        "ck_user_display_name",
        "users",
        "display_name = btrim(display_name) AND char_length(display_name) BETWEEN 1 AND 80",
    )


def downgrade() -> None:
    op.drop_constraint("ck_user_display_name", "users", type_="check")
    op.alter_column("users", "display_name", nullable=True)
