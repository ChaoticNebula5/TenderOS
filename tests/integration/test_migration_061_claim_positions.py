"""Migration 061 on a real database at 060 (PR 58).

- proposal_claims gains span_start, span_end, position_status and
  retired_at. Every existing claim becomes not_recorded with no span, and
  the default is then dropped, so a writer that names no status is refused.
- Each of the five checks refuses its bad row, and only that check: every
  bad row below is built to break the one check it names.
- The correction to stop 1's plan: a retired claim keeps `located` with no
  span, so the located-has-a-span check holds for live claims only.
- Downgrade refuses, with a count and no id, while any claim is retired;
  otherwise it restores 060 and upgrade runs again.

Built like test_migration_060_document_versions.py: a scratch database
upgraded with real Alembic, helpers copied (this codebase's convention for
tests). Every value is fake. Slower than a typical test: each one runs the
whole migration history.
"""

import re
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from tenderos_backend.core.config import settings

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "060_document_versions"
AFTER = "061_claim_positions"

NEW_COLUMNS = {"span_start", "span_end", "position_status", "retired_at"}
NEW_CHECKS = {
    "ck_proposal_claim_position_status",
    "ck_proposal_claim_span_pair",
    "ck_proposal_claim_span_order",
    "ck_proposal_claim_span_when_located",
    "ck_proposal_claim_retired_unspanned",
}
CONTENT = "We hold ISO 27001. We deliver on time."
FIRST = "We hold ISO 27001."


def _sync_dsn(async_dsn: str, database: str | None = None) -> str:
    dsn = async_dsn.replace("postgresql+asyncpg://", "postgresql+psycopg://", 1)
    if database is not None:
        dsn = re.sub(r"/[^/?]+(\?.*)?$", f"/{database}", dsn)
    return dsn


def _execute_as_admin(admin_dsn: str, statement: str) -> None:
    engine = create_engine(admin_dsn, isolation_level="AUTOCOMMIT")
    try:
        with engine.connect() as conn:
            conn.execute(text(statement))
    finally:
        engine.dispose()


@dataclass
class Scratch:
    dsn: str
    cfg: Config

    def rows(self, sql: str, params: dict | None = None) -> list[dict]:
        engine = create_engine(self.dsn)
        try:
            with engine.begin() as conn:
                return [dict(r) for r in conn.execute(text(sql), params or {}).mappings()]
        finally:
            engine.dispose()

    def execute(self, sql: str, params: dict | None = None) -> None:
        engine = create_engine(self.dsn)
        try:
            with engine.begin() as conn:
                conn.execute(text(sql), params or {})
        finally:
            engine.dispose()


@pytest.fixture
def scratch(monkeypatch) -> Iterator[Scratch]:
    name = f"migration_061_{uuid.uuid4().hex[:8]}"
    admin_dsn = _sync_dsn(settings.postgres_dsn)
    _execute_as_admin(admin_dsn, f'CREATE DATABASE "{name}"')
    try:
        monkeypatch.setattr(
            settings, "postgres_dsn", re.sub(r"/[^/?]+(\?.*)?$", f"/{name}", settings.postgres_dsn)
        )
        cfg = Config(str(REPO_ROOT / "alembic.ini"))
        command.upgrade(cfg, BEFORE)
        yield Scratch(dsn=_sync_dsn(admin_dsn, name), cfg=cfg)
    finally:
        _execute_as_admin(admin_dsn, f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


def _section(db: Scratch) -> uuid.UUID:
    """A bid with one drafted section, at whatever revision the database is."""
    org, tender, section = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org})
    db.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Migration Bid')",
        {"id": tender, "org": org},
    )
    db.execute(
        "INSERT INTO proposal_sections (id, tender_id, section_name, content) "
        "VALUES (:id, :tender, 'Compliance and Eligibility', :content)",
        {"id": section, "tender": tender, "content": CONTENT},
    )
    return section


def _claim_at_060(db: Scratch, section: uuid.UUID, claim_text: str = FIRST) -> uuid.UUID:
    """A claim as every writer before 061 made it: no position at all."""
    claim = uuid.uuid4()
    db.execute(
        "INSERT INTO proposal_claims "
        "(id, section_id, claim_text, claim_type, grounding_status, content_fingerprint) "
        "VALUES (:id, :section, :text, 'compliance', 'grounded', :fp)",
        {"id": claim, "section": section, "text": claim_text, "fp": uuid.uuid4().hex},
    )
    return claim


def _claim(
    db: Scratch,
    section: uuid.UUID,
    status: str,
    span: tuple[int | None, int | None] = (None, None),
    *,
    retired: bool = False,
) -> uuid.UUID:
    """A claim after 061, with its position named."""
    claim = uuid.uuid4()
    db.execute(
        "INSERT INTO proposal_claims "
        "(id, section_id, claim_text, claim_type, grounding_status, content_fingerprint, "
        " position_status, span_start, span_end, retired_at) "
        "VALUES (:id, :section, :text, 'compliance', 'grounded', :fp, :status, :start, :end, "
        " CASE WHEN :retired THEN now() END)",
        {
            "id": claim,
            "section": section,
            "text": FIRST,
            "fp": uuid.uuid4().hex,
            "status": status,
            "start": span[0],
            "end": span[1],
            "retired": retired,
        },
    )
    return claim


def _version(db: Scratch) -> str:
    return db.rows("SELECT version_num FROM alembic_version")[0]["version_num"]


def _columns(db: Scratch) -> dict[str, dict]:
    return {
        r["column_name"]: r
        for r in db.rows(
            "SELECT column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns WHERE table_name = 'proposal_claims'"
        )
    }


def _checks(db: Scratch) -> set[str]:
    return {
        r["conname"]
        for r in db.rows(
            "SELECT conname FROM pg_constraint "
            "WHERE conrelid = 'proposal_claims'::regclass AND contype = 'c'"
        )
    }


def test_existing_claims_become_not_recorded_and_the_default_is_dropped(scratch: Scratch):
    section = _section(scratch)
    claims = {_claim_at_060(scratch, section), _claim_at_060(scratch, section, "Second.")}

    command.upgrade(scratch.cfg, AFTER)

    rows = scratch.rows(
        "SELECT id, position_status, span_start, span_end, retired_at FROM proposal_claims"
    )
    assert {r["id"] for r in rows} == claims
    for row in rows:
        assert row["position_status"] == "not_recorded"
        assert (row["span_start"], row["span_end"], row["retired_at"]) == (None, None, None)

    columns = _columns(scratch)
    assert {
        name: (columns[name]["data_type"], columns[name]["is_nullable"]) for name in NEW_COLUMNS
    } == {
        "span_start": ("integer", "YES"),
        "span_end": ("integer", "YES"),
        "position_status": ("text", "NO"),
        "retired_at": ("timestamp with time zone", "YES"),
    }
    assert columns["position_status"]["column_default"] is None
    assert NEW_CHECKS <= _checks(scratch)

    # A writer that names no status is refused: the default is gone.
    with pytest.raises(IntegrityError, match="position_status"):
        _claim_at_060(scratch, section)


@pytest.mark.parametrize(
    ("status", "span", "retired", "check"),
    [
        ("somewhere", (None, None), False, "ck_proposal_claim_position_status"),
        ("located", (0, None), False, "ck_proposal_claim_span_pair"),
        ("not_located", (None, 5), False, "ck_proposal_claim_span_pair"),
        ("located", (3, 3), False, "ck_proposal_claim_span_order"),
        ("located", (-1, 5), False, "ck_proposal_claim_span_order"),
        ("located", (None, None), False, "ck_proposal_claim_span_when_located"),
        ("not_located", (0, 18), False, "ck_proposal_claim_span_when_located"),
        ("edited", (0, 18), False, "ck_proposal_claim_span_when_located"),
        ("located", (0, 18), True, "ck_proposal_claim_retired_unspanned"),
    ],
)
def test_each_check_refuses_its_bad_row(
    scratch: Scratch, status: str, span: tuple, retired: bool, check: str
):
    section = _section(scratch)
    command.upgrade(scratch.cfg, AFTER)

    with pytest.raises(IntegrityError, match=check):
        _claim(scratch, section, status, span, retired=retired)


@pytest.mark.parametrize(
    ("status", "span", "retired"),
    [
        ("located", (0, 18), False),
        ("edited", (None, None), False),
        ("not_located", (None, None), False),
        ("not_recorded", (None, None), False),
        # The correction: a retired claim keeps the status it had, with no
        # span, so a retired located claim is allowed.
        ("located", (None, None), True),
        ("edited", (None, None), True),
    ],
)
def test_a_live_claim_is_located_exactly_when_spanned_and_a_retired_one_keeps_its_status(
    scratch: Scratch, status: str, span: tuple, retired: bool
):
    section = _section(scratch)
    command.upgrade(scratch.cfg, AFTER)

    claim = _claim(scratch, section, status, span, retired=retired)

    (row,) = scratch.rows(
        "SELECT position_status, span_start, span_end, retired_at IS NOT NULL AS retired "
        "FROM proposal_claims WHERE id = :id",
        {"id": claim},
    )
    assert (row["position_status"], (row["span_start"], row["span_end"]), row["retired"]) == (
        status,
        span,
        retired,
    )


def test_a_located_span_slices_to_its_claim_in_code_points(scratch: Scratch):
    """The read-back persist's tests use: Postgres's substring counts code
    points from 1, so [start, end) is `from start + 1 for end - start`."""
    section = _section(scratch)
    command.upgrade(scratch.cfg, AFTER)
    claim = _claim(scratch, section, "located", (0, len(FIRST)))

    (row,) = scratch.rows(
        "SELECT substring(s.content from c.span_start + 1 for c.span_end - c.span_start) "
        "= c.claim_text AS slices FROM proposal_claims c "
        "JOIN proposal_sections s ON s.id = c.section_id WHERE c.id = :id",
        {"id": claim},
    )
    assert row["slices"] is True


def test_the_downgrade_refuses_while_a_claim_is_retired(scratch: Scratch):
    section = _section(scratch)
    command.upgrade(scratch.cfg, AFTER)
    retired = _claim(scratch, section, "located", retired=True)

    with pytest.raises(RuntimeError, match="refusing to downgrade 061_claim_positions") as info:
        command.downgrade(scratch.cfg, BEFORE)

    assert "1 retired claim(s)" in str(info.value)
    # A count only: no id of any row.
    assert retired.hex not in str(info.value) and str(retired) not in str(info.value)
    assert _version(scratch) == AFTER


def test_the_downgrade_restores_060_and_the_upgrade_runs_again(scratch: Scratch):
    section = _section(scratch)
    command.upgrade(scratch.cfg, AFTER)
    located = _claim(scratch, section, "located", (0, len(FIRST)))

    command.downgrade(scratch.cfg, BEFORE)

    assert _version(scratch) == BEFORE
    assert not (NEW_COLUMNS & _columns(scratch).keys())
    assert not (NEW_CHECKS & _checks(scratch))
    # A writer before 061 works again.
    _claim_at_060(scratch, section, "Third.")

    command.upgrade(scratch.cfg, AFTER)

    assert _version(scratch) == AFTER
    # Positions were given up on the way down: every claim is not_recorded.
    statuses = scratch.rows("SELECT id, position_status, span_start FROM proposal_claims")
    assert len(statuses) == 2
    assert {(r["position_status"], r["span_start"]) for r in statuses} == {("not_recorded", None)}
    assert located in {r["id"] for r in statuses}
