"""Migration 062 on a real database at 061 (PR 59).

- workflow_runs gains max_send_backs. Every existing run gets 3 (the
  setting's default) and the default is then dropped, so a writer that names
  no limit is refused.
- ck_workflow_run_max_send_backs holds the limit to 0..5, the setting's own
  bounds: both ends allowed, one past each refused.
- The migration's written-out values match the code's on the day.
- Downgrade refuses, with a count and no id, while an active run has a gate
  in changes_requested (a send-back in progress); a run that a send-back
  ended before PR 59 (run status changes_requested) does not count.
  Otherwise it restores 061 and upgrade runs again.

Built like test_migration_061_claim_positions.py: a scratch database
upgraded with real Alembic, helpers copied (this codebase's convention for
tests). Every value is fake. Slower than a typical test: each one runs the
whole migration history.
"""

import importlib.util
import re
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from types import ModuleType

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from tenderos_backend.core.config import Settings, settings
from tenderos_backend.db.models.workflow import ACTIVE_RUN_STATUSES

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIGRATION = (
    REPO_ROOT
    / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
    / "062_send_back_limit.py"
)
BEFORE = "061_claim_positions"
AFTER = "062_send_back_limit"
CHECK = "ck_workflow_run_max_send_backs"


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
    name = f"migration_062_{uuid.uuid4().hex[:8]}"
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


def _run(db: Scratch, status: str, **columns) -> uuid.UUID:
    """A run on its own bid (one active run per bid), at whatever revision
    the database is. max_revisions has had no default since 055."""
    org, tender, run = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org})
    db.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Migration Bid')",
        {"id": tender, "org": org},
    )
    names = ", ".join(
        ["id", "tender_id", "langgraph_thread_id", "status", "prompt_bundle_version"]
        + ["model_config", "max_revisions", "completed_at", *columns]
    )
    ended_at = (
        "CASE WHEN :status IN ('failed', 'cancelled', 'completed', 'changes_requested') "
        "THEN now() END"
    )
    values = ", ".join(
        [":id", ":tender", ":thread", ":status", "'v1'", "'{}'", "2", ended_at]
        + [f":{c}" for c in columns]
    )
    db.execute(
        f"INSERT INTO workflow_runs ({names}) VALUES ({values})",
        {"id": run, "tender": tender, "thread": run.hex, "status": status, **columns},
    )
    return run


def _gate(db: Scratch, run: uuid.UUID, status: str) -> None:
    (row,) = db.rows("SELECT tender_id FROM workflow_runs WHERE id = :id", {"id": run})
    db.execute(
        "INSERT INTO approval_gates (id, tender_id, workflow_run_id, gate_key, gate_type, "
        "status, request_payload, decision_payload, decided_at) VALUES (:id, :tender, :run, "
        ":key, 'requirement_review', :status, '{}', "
        "CASE WHEN :status <> 'pending' THEN jsonb_build_object('notes', 'fake note') END, "
        "CASE WHEN :status <> 'pending' THEN now() END)",
        {
            "id": uuid.uuid4(),
            "tender": row["tender_id"],
            "run": run,
            "key": uuid.uuid4().hex,
            "status": status,
        },
    )


def _version(db: Scratch) -> str:
    return db.rows("SELECT version_num FROM alembic_version")[0]["version_num"]


def _column(db: Scratch) -> dict | None:
    rows = db.rows(
        "SELECT data_type, is_nullable, column_default FROM information_schema.columns "
        "WHERE table_name = 'workflow_runs' AND column_name = 'max_send_backs'"
    )
    return rows[0] if rows else None


def _checks(db: Scratch) -> set[str]:
    return {
        r["conname"]
        for r in db.rows(
            "SELECT conname FROM pg_constraint "
            "WHERE conrelid = 'workflow_runs'::regclass AND contype = 'c'"
        )
    }


def _migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_062", MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _bound(name: str) -> int:
    """The setting's ge or le, from its Field."""
    for item in Settings.model_fields["max_send_backs"].metadata:
        if hasattr(item, name):
            return int(getattr(item, name))
    raise AssertionError(f"max_send_backs has no {name}")


def test_the_migrations_values_match_the_code():
    # A migration keeps the values it was written with, so they are written
    # out there; this is what keeps them equal to the code's on the day.
    migration = _migration()
    assert migration._BACKFILL_MAX_SEND_BACKS == Settings.model_fields["max_send_backs"].default
    assert migration._MIN_SEND_BACKS == _bound("ge") == 0
    assert migration._MAX_SEND_BACKS == _bound("le") == 5
    assert set(migration._ACTIVE_RUN_STATUSES) == set(ACTIVE_RUN_STATUSES)


def test_existing_runs_get_three_and_the_default_is_dropped(scratch: Scratch):
    runs = {_run(scratch, "waiting_for_human"), _run(scratch, "completed")}

    command.upgrade(scratch.cfg, AFTER)

    rows = scratch.rows("SELECT id, max_send_backs FROM workflow_runs")
    assert {r["id"]: r["max_send_backs"] for r in rows} == dict.fromkeys(runs, 3)
    assert _column(scratch) == {
        "data_type": "integer",
        "is_nullable": "NO",
        "column_default": None,
    }
    assert CHECK in _checks(scratch)

    # A writer that names no limit is refused: the default is gone.
    with pytest.raises(IntegrityError, match="max_send_backs"):
        _run(scratch, "queued")


@pytest.mark.parametrize("limit", [-1, 6])
def test_the_check_refuses_a_limit_outside_zero_to_five(scratch: Scratch, limit: int):
    command.upgrade(scratch.cfg, AFTER)

    with pytest.raises(IntegrityError, match=CHECK):
        _run(scratch, "queued", max_send_backs=limit)


@pytest.mark.parametrize("limit", [0, 5])
def test_the_check_allows_both_ends(scratch: Scratch, limit: int):
    command.upgrade(scratch.cfg, AFTER)

    run = _run(scratch, "queued", max_send_backs=limit)

    (row,) = scratch.rows("SELECT max_send_backs FROM workflow_runs WHERE id = :id", {"id": run})
    assert row["max_send_backs"] == limit


def test_the_downgrade_refuses_while_a_send_back_is_in_progress(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    # Two active runs sent back, one of them twice: counted once each.
    waiting = _run(scratch, "waiting_for_human", max_send_backs=3)
    _gate(scratch, waiting, "changes_requested")
    _gate(scratch, waiting, "changes_requested")
    _gate(scratch, waiting, "pending")
    running = _run(scratch, "running", max_send_backs=3)
    _gate(scratch, running, "changes_requested")
    # Not in progress: an active run with only approved gates, and a run a
    # send-back ended before PR 59.
    _gate(scratch, _run(scratch, "queued", max_send_backs=3), "approved")
    _gate(scratch, _run(scratch, "changes_requested", max_send_backs=3), "changes_requested")

    with pytest.raises(RuntimeError, match="refusing to downgrade 062_send_back_limit") as info:
        command.downgrade(scratch.cfg, BEFORE)

    message = str(info.value)
    assert "2 active run(s)" in message
    # A count only: no id of any row.
    for run in (waiting, running):
        assert run.hex not in message and str(run) not in message
    assert _version(scratch) == AFTER


def test_the_downgrade_restores_061_and_the_upgrade_runs_again(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    ended = _run(scratch, "changes_requested", max_send_backs=1)
    _gate(scratch, ended, "changes_requested")

    command.downgrade(scratch.cfg, BEFORE)

    assert _version(scratch) == BEFORE
    assert _column(scratch) is None
    assert CHECK not in _checks(scratch)
    # A writer before 062 works again.
    _run(scratch, "queued")

    command.upgrade(scratch.cfg, AFTER)

    assert _version(scratch) == AFTER
    # The limit was given up on the way down: every run gets 3 again.
    rows = scratch.rows("SELECT id, max_send_backs FROM workflow_runs")
    assert len(rows) == 2
    assert {r["max_send_backs"] for r in rows} == {3}
    assert ended in {r["id"] for r in rows}
