"""Migration 048 on a real database at 047 (plan item 122): import items
gain import_event_id, the outbox event a pending resume waits on, and a
partial index on updated_at for pending rows (the reaper's scan and cap).

Built like test_migration_047_reanalysis_claim_failed.py: a scratch database
upgraded to 047 with real Alembic, with helpers copied, this codebase's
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
BEFORE = "047_reanalysis_claim_failed"
AFTER = "048_import_item_event"
INDEX = "idx_knowledge_import_items_pending"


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
    name = f"migration_048_{uuid.uuid4().hex[:8]}"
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


def _item(db: Scratch, status: str) -> uuid.UUID:
    org, batch, item = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Org')", {"id": org})
    db.execute(
        "INSERT INTO knowledge_import_batches (id, organization_id, import_type) "
        "VALUES (:id, :org, 'bulk_resumes')",
        {"id": batch, "org": org},
    )
    db.execute(
        "INSERT INTO knowledge_import_items (id, batch_id, source_ref, status, error_message) "
        "VALUES (:id, :batch, :ref, :status, 'kept')",
        {"id": item, "batch": batch, "ref": f"{uuid.uuid4()}/CV.docx", "status": status},
    )
    return item


def _columns(db: Scratch) -> list[dict]:
    return db.rows(
        "SELECT data_type, is_nullable FROM information_schema.columns "
        "WHERE table_name = 'knowledge_import_items' AND column_name = 'import_event_id'"
    )


def _index(db: Scratch) -> list[dict]:
    return db.rows("SELECT indexdef FROM pg_indexes WHERE indexname = :name", {"name": INDEX})


def test_upgrade_adds_the_event_column_and_the_pending_index_and_keeps_rows(scratch: Scratch):
    pending = _item(scratch, "pending")
    approved = _item(scratch, "approved")
    before = scratch.rows(
        "SELECT id, status, source_ref, error_message, updated_at FROM knowledge_import_items "
        "ORDER BY id"
    )

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert _columns(scratch) == [{"data_type": "uuid", "is_nullable": "YES"}]
    (index,) = _index(scratch)
    assert "(updated_at)" in index["indexdef"]
    assert "WHERE (status = 'pending'::text)" in index["indexdef"]
    assert (
        scratch.rows(
            "SELECT id, status, source_ref, error_message, updated_at FROM knowledge_import_items "
            "ORDER BY id"
        )
        == before
    )
    assert scratch.rows(
        "SELECT count(*) AS n FROM knowledge_import_items "
        "WHERE id IN (:a, :b) AND import_event_id IS NULL",
        {"a": pending, "b": approved},
    ) == [{"n": 2}]
    event = uuid.uuid4()
    scratch.execute(
        "UPDATE knowledge_import_items SET import_event_id = :event WHERE id = :id",
        {"event": event, "id": pending},
    )
    assert scratch.rows(
        "SELECT import_event_id FROM knowledge_import_items WHERE id = :id", {"id": pending}
    ) == [{"import_event_id": event}]


def test_downgrade_removes_both_and_upgrade_runs_again(scratch: Scratch):
    item = _item(scratch, "pending")
    command.upgrade(scratch.cfg, AFTER)
    scratch.execute(
        "UPDATE knowledge_import_items SET import_event_id = :event WHERE id = :id",
        {"event": uuid.uuid4(), "id": item},
    )

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.version() == BEFORE
    assert _columns(scratch) == []
    assert _index(scratch) == []
    assert scratch.rows(
        "SELECT status FROM knowledge_import_items WHERE id = :id", {"id": item}
    ) == [{"status": "pending"}]

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert _columns(scratch) == [{"data_type": "uuid", "is_nullable": "YES"}]
    assert len(_index(scratch)) == 1
