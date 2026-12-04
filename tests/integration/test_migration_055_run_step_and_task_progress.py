"""Migration 055 on a real database at 054 (PR 51, decision 0147): where a
run is, its revisions, extraction progress, and a bid's status.

- A run waiting for a person takes the step of its pending review; every
  other run keeps no step. revision_count is the run's red-team passes less
  one, at least 0 and at most the limit; max_revisions is 2 for every
  existing run and has no default afterwards.
- The checks refuse a step outside the list (a terminal status included), a
  revision count above its limit, half a progress count or done above
  total, and a bid status outside the five.
- The migration's own lists match the code's (core/enums.py RUN_STEPS, the
  tender model's statuses, orchestration/gates.py GATE_TYPES).
- Downgrade drops every column and constraint, and upgrade runs again.

Built like test_migration_054_bid_facts_and_pricing_total.py: a scratch
database upgraded with real Alembic, helpers copied (this codebase's
convention for tests). Every value is fake. Slower than a typical test: each
one runs the whole migration history.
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
from tenderos_backend.core.config import settings
from tenderos_backend.core.enums import RUN_STEPS
from tenderos_backend.db.models.tender import TENDER_STATUSES
from tenderos_backend.orchestration.gates import GATE_TYPES

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "054_bid_facts_and_pricing_total"
AFTER = "055_run_step_and_task_progress"
MIGRATION = (
    REPO_ROOT
    / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
    / "055_run_step_and_task_progress.py"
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
                conn.execute(text(sql), params or {})
        finally:
            engine.dispose()


@pytest.fixture
def scratch(monkeypatch) -> Iterator[Scratch]:
    name = f"migration_055_{uuid.uuid4().hex[:8]}"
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


def _bid(db: Scratch, status: str = "created") -> uuid.UUID:
    org = uuid.uuid4()
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org})
    tender = uuid.uuid4()
    db.execute(
        "INSERT INTO tenders (id, organization_id, name, status) "
        "VALUES (:id, :org, 'Migration Bid', :status)",
        {"id": tender, "org": org, "status": status},
    )
    return tender


def _run(db: Scratch, status: str, **columns) -> uuid.UUID:
    run = uuid.uuid4()
    names = ", ".join(
        ["id", "tender_id", "langgraph_thread_id", "status", "prompt_bundle_version"]
        + ["model_config", *columns]
    )
    values = ", ".join(
        [":id", ":tender", ":thread", ":status", "'v1'", "'{}'"] + [f":{c}" for c in columns]
    )
    db.execute(
        f"INSERT INTO workflow_runs ({names}) VALUES ({values})",
        {"id": run, "tender": _bid(db), "thread": run.hex, "status": status, **columns},
    )
    return run


def _tender_of(db: Scratch, run: uuid.UUID) -> uuid.UUID:
    return db.rows("SELECT tender_id FROM workflow_runs WHERE id = :id", {"id": run})[0][
        "tender_id"
    ]


def _gate(db: Scratch, run: uuid.UUID, gate_type: str, status: str) -> None:
    db.execute(
        "INSERT INTO approval_gates (id, tender_id, workflow_run_id, gate_key, gate_type, "
        "status, request_payload) VALUES (:id, :tender, :run, :key, :type, :status, '{}')",
        {
            "id": uuid.uuid4(),
            "tender": _tender_of(db, run),
            "run": run,
            "key": uuid.uuid4().hex,
            "type": gate_type,
            "status": status,
        },
    )


def _passes(db: Scratch, run: uuid.UUID, count: int) -> None:
    for _ in range(count):
        db.execute(
            "INSERT INTO redteam_passes (id, tender_id, workflow_run_id, outcome, graph_checks) "
            "VALUES (:id, :tender, :run, 'completed', 'skipped')",
            {"id": uuid.uuid4(), "tender": _tender_of(db, run), "run": run},
        )


def _task(db: Scratch, run: uuid.UUID, **columns) -> None:
    names = ", ".join(
        ["id", "workflow_run_id", "task_key", "task_type", "assigned_agent", *columns]
    )
    values = ", ".join(
        [":id", ":run", ":key", "'requirement_extraction'", "'requirements'"]
        + [f":{c}" for c in columns]
    )
    db.execute(
        f"INSERT INTO workflow_tasks ({names}) VALUES ({values})",
        {"id": uuid.uuid4(), "run": run, "key": uuid.uuid4().hex, **columns},
    )


def _row(db: Scratch, run: uuid.UUID) -> dict:
    return db.rows(
        "SELECT step, revision_count, max_revisions FROM workflow_runs WHERE id = :id",
        {"id": run},
    )[0]


def _columns(db: Scratch, table: str) -> set[str]:
    return {
        row["column_name"]
        for row in db.rows(
            "SELECT column_name FROM information_schema.columns WHERE table_name = :t",
            {"t": table},
        )
    }


def _constraints(db: Scratch) -> set[str]:
    return {row["conname"] for row in db.rows("SELECT conname FROM pg_constraint")}


def _migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_055", MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_migrations_lists_match_the_code():
    # A migration keeps the values it was written with, so they are written
    # out there; this is what keeps them equal to the code's on the day.
    migration = _migration()
    assert set(migration._STEPS) == set(RUN_STEPS)
    assert len(migration._STEPS) == len(RUN_STEPS) == 14
    assert migration._TENDER_STATUSES == TENDER_STATUSES
    assert set(migration._GATE_STEPS) == set(GATE_TYPES)
    assert set(migration._GATE_STEPS.values()) <= set(RUN_STEPS)


def test_upgrade_fills_each_runs_step_revisions_and_limit(scratch: Scratch):
    waiting = _run(scratch, "waiting_for_human")
    _gate(scratch, waiting, "requirement_review", "approved")
    _gate(scratch, waiting, "compliance_review", "pending")
    _passes(scratch, waiting, 1)
    revised_twice = _run(scratch, "completed")
    _gate(scratch, revised_twice, "final_readiness", "approved")
    _passes(scratch, revised_twice, 3)
    over_the_limit = _run(scratch, "failed")
    _passes(scratch, over_the_limit, 4)
    running = _run(scratch, "running")
    # A pending gate on a run that is not waiting (none exist in
    # development data) gives no step: only a waiting run is at a review.
    _gate(scratch, running, "resource_selection", "pending")

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert _row(scratch, waiting) == {
        "step": "awaiting_compliance_review",
        "revision_count": 0,
        "max_revisions": 2,
    }
    assert _row(scratch, revised_twice) == {"step": None, "revision_count": 2, "max_revisions": 2}
    assert _row(scratch, over_the_limit)["revision_count"] == 2, "capped at the limit"
    assert _row(scratch, running) == {"step": None, "revision_count": 0, "max_revisions": 2}
    default = scratch.rows(
        "SELECT column_default FROM information_schema.columns "
        "WHERE table_name = 'workflow_runs' AND column_name = 'max_revisions'"
    )
    assert default == [{"column_default": None}], "every new run writes the setting's value"


def test_the_checks_hold_the_new_columns(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)

    run = _run(scratch, "running", step="red_teaming", revision_count=1, max_revisions=1)
    _run(scratch, "completed", step="awaiting_final_approval", max_revisions=0)
    for refused in (
        {"step": "created", "max_revisions": 2},
        {"step": "ready", "max_revisions": 2},
        {"step": "failed", "max_revisions": 2},
        {"revision_count": 3, "max_revisions": 2},
        {"revision_count": -1, "max_revisions": 2},
        {},  # no max_revisions: no default
    ):
        with pytest.raises(IntegrityError):
            _run(scratch, "failed", **refused)

    _task(scratch, run)
    _task(scratch, run, progress_done=0, progress_total=0)
    _task(scratch, run, progress_done=3, progress_total=3)
    for refused in (
        {"progress_done": 1},
        {"progress_total": 4},
        {"progress_done": 5, "progress_total": 4},
        {"progress_done": -1, "progress_total": 4},
    ):
        with pytest.raises(IntegrityError):
            _task(scratch, run, **refused)

    for status in TENDER_STATUSES:
        _bid(scratch, status)
    with pytest.raises(IntegrityError):
        _bid(scratch, "draft")


def test_downgrade_drops_it_all_and_upgrade_runs_again(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    run = _run(scratch, "running", step="drafting", max_revisions=2)
    _task(scratch, run, progress_done=1, progress_total=2)

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.version() == BEFORE
    assert not {"step", "revision_count", "max_revisions"} & _columns(scratch, "workflow_runs")
    assert not {"progress_done", "progress_total"} & _columns(scratch, "workflow_tasks")
    assert not {
        "ck_workflow_run_step",
        "ck_workflow_run_revisions",
        "ck_workflow_task_progress",
        "ck_tender_status",
    } & _constraints(scratch)
    indexes = scratch.rows("SELECT indexname FROM pg_indexes WHERE tablename = 'workflow_runs'")
    assert "idx_workflow_runs_tender_latest" not in {row["indexname"] for row in indexes}

    command.upgrade(scratch.cfg, AFTER)
    assert scratch.version() == AFTER
    assert _row(scratch, run) == {"step": None, "revision_count": 0, "max_revisions": 2}
