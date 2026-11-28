"""Migration 049 on a real database at 048 (plan item 123a): workflow tasks
gain retry_due_at (when a waiting retry is due), and max_attempts' default
goes from 2 to 4, the ceiling for a provider failure. Existing rows keep
their values.

Built like test_migration_048_import_item_event.py: a scratch database
upgraded to 048 with real Alembic, with helpers copied, this codebase's
convention for tests. Rows are seeded with their real parents, foreign keys
on.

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
BEFORE = "048_import_item_event"
AFTER = "049_task_retry_due"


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
                conn.execute(text(sql), params or {})
        finally:
            engine.dispose()


@pytest.fixture
def scratch(monkeypatch) -> Iterator[Scratch]:
    name = f"migration_049_{uuid.uuid4().hex[:8]}"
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


def _run(db: Scratch) -> uuid.UUID:
    org, tender, run = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Org')", {"id": org})
    db.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Bid')",
        {"id": tender, "org": org},
    )
    db.execute(
        "INSERT INTO workflow_runs (id, tender_id, langgraph_thread_id, status, "
        "prompt_bundle_version, model_config) VALUES "
        "(:id, :tender, :thread, 'running', 'v1', '{}'::jsonb)",
        {"id": run, "tender": tender, "thread": str(run)},
    )
    return run


def _task(db: Scratch, run: uuid.UUID) -> uuid.UUID:
    """A task inserted with no max_attempts, so it takes the column default."""
    task = uuid.uuid4()
    db.execute(
        "INSERT INTO workflow_tasks (id, workflow_run_id, task_key, task_type, assigned_agent, "
        "status) VALUES (:id, :run, :key, 'requirement_extraction', 'requirements', 'failed')",
        {"id": task, "run": run, "key": f"requirement_extraction:{task}"},
    )
    return task


def _retry_due_column(db: Scratch) -> list[dict]:
    return db.rows(
        "SELECT data_type, is_nullable FROM information_schema.columns "
        "WHERE table_name = 'workflow_tasks' AND column_name = 'retry_due_at'"
    )


def _max_attempts(db: Scratch, task: uuid.UUID) -> int:
    return db.rows("SELECT max_attempts FROM workflow_tasks WHERE id = :id", {"id": task})[0][
        "max_attempts"
    ]


def test_upgrade_adds_retry_due_and_a_default_of_four_and_keeps_rows(scratch: Scratch):
    run = _run(scratch)
    old = _task(scratch, run)
    before = scratch.rows(
        "SELECT id, status, attempt_count, max_attempts, error_code FROM workflow_tasks"
    )
    assert _max_attempts(scratch, old) == 2

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert _retry_due_column(scratch) == [
        {"data_type": "timestamp with time zone", "is_nullable": "YES"}
    ]
    assert (
        scratch.rows(
            "SELECT id, status, attempt_count, max_attempts, error_code FROM workflow_tasks"
        )
        == before
    )
    assert scratch.rows("SELECT retry_due_at FROM workflow_tasks WHERE id = :id", {"id": old}) == [
        {"retry_due_at": None}
    ]
    new = _task(scratch, run)
    assert _max_attempts(scratch, new) == 4
    scratch.execute("UPDATE workflow_tasks SET retry_due_at = now() WHERE id = :id", {"id": new})
    assert scratch.rows(
        "SELECT count(*) AS n FROM workflow_tasks WHERE id = :id AND retry_due_at IS NOT NULL",
        {"id": new},
    ) == [{"n": 1}]


def test_downgrade_removes_the_column_and_restores_the_default_and_upgrade_runs_again(
    scratch: Scratch,
):
    run = _run(scratch)
    command.upgrade(scratch.cfg, AFTER)
    kept = _task(scratch, run)
    scratch.execute("UPDATE workflow_tasks SET retry_due_at = now() WHERE id = :id", {"id": kept})

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.version() == BEFORE
    assert _retry_due_column(scratch) == []
    assert _max_attempts(scratch, kept) == 4, "a row keeps the value it was written with"
    assert _max_attempts(scratch, _task(scratch, run)) == 2

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert len(_retry_due_column(scratch)) == 1
    assert _max_attempts(scratch, _task(scratch, run)) == 4
