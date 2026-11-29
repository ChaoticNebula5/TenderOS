"""Migration 050 on a real database at 049 (plan item 127): compliance
entries gain requirement_changed_at, when the requirement's words changed
after the decision was made. Nullable, nothing backfilled; existing rows keep
every value.

Built like test_migration_043_compliance_automated_answer.py, which seeds the
same table: a scratch database upgraded to 049 with real Alembic, helpers
copied (this codebase's convention for tests), and entries inserted with
foreign keys off for the seed (session_replication_role), since only the
entries' own columns are under test.

Slower than a typical test: each one runs the whole migration history.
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
from tenderos_backend.core.config import settings

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "049_task_retry_due"
AFTER = "050_compliance_text_changed"
_COLUMNS = (
    "id, requirement_id, status, automated_status, decided_by, human_approved, "
    "reasoning_summary, confidence"
)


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

    def version(self) -> str:
        return self.rows("SELECT version_num FROM alembic_version")[0]["version_num"]

    def rows(self, sql: str, params: dict | None = None) -> list[dict]:
        engine = create_engine(self.dsn)
        try:
            with engine.connect() as conn:
                return [dict(r) for r in conn.execute(text(sql), params or {}).mappings()]
        finally:
            engine.dispose()

    def execute(self, sql: str, params: dict | None = None) -> None:
        engine = create_engine(self.dsn)
        try:
            with engine.begin() as conn:
                conn.execute(text("SET LOCAL session_replication_role = replica"))
                conn.execute(text(sql), params or {})
        finally:
            engine.dispose()


@pytest.fixture
def scratch(monkeypatch) -> Iterator[Scratch]:
    name = f"migration_050_{uuid.uuid4().hex[:8]}"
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


def _entry(db: Scratch, approved: bool, decided_by: str = "analysis") -> uuid.UUID:
    entry_id = uuid.uuid4()
    db.execute(
        "INSERT INTO compliance_entries (id, requirement_id, status, automated_status, "
        "decided_by, human_approved, reasoning_summary, confidence) VALUES (:id, :requirement, "
        "'fully_compliant', 'evidence_unavailable', :decided_by, :approved, 'Reasoning.', 0.5)",
        {
            "id": entry_id,
            "requirement": uuid.uuid4(),
            "decided_by": decided_by,
            "approved": approved,
        },
    )
    return entry_id


def _column(db: Scratch) -> list[dict]:
    return db.rows(
        "SELECT data_type, is_nullable, column_default FROM information_schema.columns "
        "WHERE table_name = 'compliance_entries' AND column_name = 'requirement_changed_at'"
    )


def _entries(db: Scratch) -> list[dict]:
    return db.rows(f"SELECT {_COLUMNS} FROM compliance_entries ORDER BY id")


def test_upgrade_adds_a_nullable_column_and_keeps_every_row(scratch: Scratch):
    approved = _entry(scratch, approved=True)
    _entry(scratch, approved=False, decided_by="reviewer")
    before = _entries(scratch)

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert _column(scratch) == [
        {"data_type": "timestamp with time zone", "is_nullable": "YES", "column_default": None}
    ]
    assert _entries(scratch) == before
    assert scratch.rows("SELECT count(*) AS n FROM compliance_entries") == [{"n": 2}]
    assert scratch.rows(
        "SELECT count(*) AS n FROM compliance_entries WHERE requirement_changed_at IS NULL"
    ) == [{"n": 2}], "nothing is backfilled"
    scratch.execute(
        "UPDATE compliance_entries SET requirement_changed_at = now() WHERE id = :id",
        {"id": approved},
    )
    assert scratch.rows(
        "SELECT count(*) AS n FROM compliance_entries WHERE requirement_changed_at IS NOT NULL"
    ) == [{"n": 1}]


def test_downgrade_drops_the_column_keeps_the_rows_and_upgrade_runs_again(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    marked = _entry(scratch, approved=False)
    scratch.execute(
        "UPDATE compliance_entries SET requirement_changed_at = now() WHERE id = :id",
        {"id": marked},
    )
    before = _entries(scratch)

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.version() == BEFORE
    assert _column(scratch) == []
    assert _entries(scratch) == before

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert len(_column(scratch)) == 1
    assert scratch.rows("SELECT requirement_changed_at FROM compliance_entries") == [
        {"requirement_changed_at": None}
    ]
