"""Migration 065 on a real database at 064: approval_gates gains opened_seq,
the order a run's gates opened in. Existing rows are numbered in the order
"newest" used before (requested_at, then id); the next gate continues past
them; Postgres alone writes it; it is unique within a run.

Built like test_migration_044_readiness_report_generation.py: a scratch
database upgraded to 064 with real Alembic, seeded with raw SQL with foreign
keys off (session_replication_role=replica), so no run or tender rows are
needed. Helpers are copied, this codebase's convention for tests.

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
from sqlalchemy.exc import IntegrityError, ProgrammingError
from tenderos_backend.core.config import settings

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "064_claim_regrounding_operation"
AFTER = "065_gate_opened_seq"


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
    name = f"migration_065_{uuid.uuid4().hex[:8]}"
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


def _gate(db: Scratch, run: uuid.UUID, at: str, gate_id: uuid.UUID | None = None) -> uuid.UUID:
    gate_id = gate_id or uuid.uuid4()
    db.execute(
        "INSERT INTO approval_gates "
        "(id, tender_id, workflow_run_id, gate_key, gate_type, request_payload, requested_at) "
        "VALUES (:id, :tender, :run, :key, 'requirement_review', '{}'::jsonb, :at)",
        {"id": gate_id, "tender": uuid.uuid4(), "run": run, "key": gate_id.hex, "at": at},
    )
    return gate_id


def _numbers(db: Scratch) -> dict[uuid.UUID, int]:
    return {
        row["id"]: row["opened_seq"] for row in db.rows("SELECT id, opened_seq FROM approval_gates")
    }


def _newest_by_the_clock(db: Scratch, run: uuid.UUID) -> uuid.UUID:
    return db.rows(
        "SELECT id FROM approval_gates WHERE workflow_run_id = :r "
        "ORDER BY requested_at DESC, id DESC LIMIT 1",
        {"r": run},
    )[0]["id"]


def _newest_by_number(db: Scratch, run: uuid.UUID) -> uuid.UUID:
    return db.rows(
        "SELECT id FROM approval_gates WHERE workflow_run_id = :r ORDER BY opened_seq DESC LIMIT 1",
        {"r": run},
    )[0]["id"]


def _columns(db: Scratch) -> dict[str, dict]:
    return {
        row["column_name"]: row
        for row in db.rows(
            "SELECT column_name, data_type, is_nullable, identity_generation "
            "FROM information_schema.columns "
            "WHERE table_schema = 'public' AND table_name = 'approval_gates'"
        )
    }


def _sequences(db: Scratch) -> int:
    return db.rows(
        "SELECT count(*) AS n FROM pg_class WHERE relkind = 'S' AND relname LIKE 'approval_gates%'"
    )[0]["n"]


def test_upgrade_numbers_existing_gates_in_todays_order_and_continues_past_them(
    scratch: Scratch,
):
    first_run, second_run = uuid.uuid4(), uuid.uuid4()
    # Ids against the stamps: the earliest gate has the largest id, and the
    # rows are written in neither order.
    ids = sorted((uuid.uuid4() for _ in range(4)), key=lambda value: value.hex)
    tie_low, tie_high, middle, earliest = ids
    _gate(scratch, first_run, "2026-12-01 11:00:00+00", tie_high)
    _gate(scratch, second_run, "2026-12-01 10:30:00+00", middle)
    _gate(scratch, first_run, "2026-12-01 10:00:00+00", earliest)
    _gate(scratch, first_run, "2026-12-01 11:00:00+00", tie_low)
    newest_before = {run: _newest_by_the_clock(scratch, run) for run in (first_run, second_run)}

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert _numbers(scratch) == {earliest: 1, middle: 2, tie_low: 3, tie_high: 4}
    assert {run: _newest_by_number(scratch, run) for run in newest_before} == newest_before
    column = _columns(scratch)["opened_seq"]
    assert (column["data_type"], column["is_nullable"]) == ("bigint", "NO")

    # The clock has stepped back behind every gate: the number has not.
    later = _gate(scratch, first_run, "2026-11-30 00:00:00+00")
    assert _numbers(scratch)[later] == 5
    assert _newest_by_number(scratch, first_run) == later


def test_only_postgres_writes_the_number_and_it_is_unique_in_a_run(scratch: Scratch):
    run = uuid.uuid4()
    command.upgrade(scratch.cfg, AFTER)
    gate = _gate(scratch, run, "2026-12-01 10:00:00+00")

    with pytest.raises(ProgrammingError, match="can only be updated to DEFAULT"):
        scratch.execute("UPDATE approval_gates SET opened_seq = 9 WHERE id = :id", {"id": gate})
    assert _numbers(scratch) == {gate: 1}

    # Past the identity's own refusal, the key still holds within a run.
    repeat = (
        "INSERT INTO approval_gates "
        "(id, tender_id, workflow_run_id, gate_key, gate_type, request_payload, opened_seq) "
        "OVERRIDING SYSTEM VALUE "
        "VALUES (:id, :tender, :run, 'repeat', 'requirement_review', '{}'::jsonb, 1)"
    )
    with pytest.raises(IntegrityError, match="uq_gate_opened_seq"):
        scratch.execute(repeat, {"id": uuid.uuid4(), "tender": uuid.uuid4(), "run": run})


def test_upgrade_on_an_empty_table_starts_at_one(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)

    first = _gate(scratch, uuid.uuid4(), "2026-12-01 10:00:00+00")

    assert _numbers(scratch) == {first: 1}


def test_downgrade_removes_the_number_and_keeps_the_gates_and_upgrade_runs_again(
    scratch: Scratch,
):
    run = uuid.uuid4()
    first = _gate(scratch, run, "2026-12-01 10:00:00+00")
    columns_before = set(_columns(scratch))
    command.upgrade(scratch.cfg, AFTER)
    second = _gate(scratch, run, "2026-12-01 11:00:00+00")

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.version() == BEFORE
    assert set(_columns(scratch)) == columns_before
    assert _sequences(scratch) == 0, "the column's own sequence goes with it"
    stamps = scratch.rows("SELECT id FROM approval_gates ORDER BY requested_at")
    assert [row["id"] for row in stamps] == [first, second]

    command.upgrade(scratch.cfg, AFTER)

    assert _numbers(scratch) == {first: 1, second: 2}
