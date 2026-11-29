"""Migration 051 on a real database at 050 (plan item 128): import items gain
the four project links columns, a check constraint on the status, and two
partial indexes. All nullable, nothing backfilled; existing rows keep every
value.

Built like test_migration_050_compliance_text_changed.py: a scratch database
upgraded to 050 with real Alembic, helpers copied (this codebase's convention
for tests), and items inserted with foreign keys off for the seed
(session_replication_role), since only the items' own columns are under
test.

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
from sqlalchemy.exc import IntegrityError
from tenderos_backend.core.config import settings

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "050_compliance_text_changed"
AFTER = "051_import_item_project_links"
_COLUMNS = (
    "id, batch_id, source_ref, status, extracted_payload, target_knowledge_item_id, "
    "source_document_id, error_code, error_message, import_event_id"
)
_NEW_COLUMNS = {
    "project_links_status": "text",
    "project_links_error_code": "text",
    "project_links_event_id": "uuid",
    "project_links_updated_at": "timestamp with time zone",
}
_INDEXES = ("idx_knowledge_import_items_links_pending", "idx_knowledge_import_items_links_failed")
_CHECK = "ck_knowledge_import_item_project_links_status"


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
    name = f"migration_051_{uuid.uuid4().hex[:8]}"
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
    item_id = uuid.uuid4()
    db.execute(
        "INSERT INTO knowledge_import_items (id, batch_id, source_ref, status, "
        "extracted_payload, target_knowledge_item_id, source_document_id, error_code, "
        "error_message, import_event_id) VALUES (:id, :batch, :ref, :status, "
        '\'{"name": "Avery Quill"}\', :target, :document, NULL, NULL, :event)',
        {
            "id": item_id,
            "batch": uuid.uuid4(),
            "ref": f"{uuid.uuid4()}/CV.docx",
            "status": status,
            "target": uuid.uuid4(),
            "document": uuid.uuid4(),
            "event": uuid.uuid4(),
        },
    )
    return item_id


def _columns(db: Scratch) -> dict[str, dict]:
    return {
        row["column_name"]: row
        for row in db.rows(
            "SELECT column_name, data_type, is_nullable, column_default "
            "FROM information_schema.columns WHERE table_name = 'knowledge_import_items' "
            "AND column_name LIKE 'project_links_%'"
        )
    }


def _indexes(db: Scratch) -> dict[str, str]:
    return {
        row["indexname"]: row["indexdef"]
        for row in db.rows(
            "SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'knowledge_import_items' "
            "AND indexname LIKE 'idx_knowledge_import_items_links_%'"
        )
    }


def _checks(db: Scratch) -> list[str]:
    return [
        row["conname"]
        for row in db.rows(
            "SELECT conname FROM pg_constraint WHERE conrelid = 'knowledge_import_items'::regclass "
            "AND contype = 'c' AND conname = :name",
            {"name": _CHECK},
        )
    ]


def _items(db: Scratch) -> list[dict]:
    return db.rows(f"SELECT {_COLUMNS} FROM knowledge_import_items ORDER BY id")


def test_upgrade_adds_nullable_columns_an_index_pair_and_keeps_every_row(scratch: Scratch):
    _item(scratch, "approved")
    _item(scratch, "failed")
    before = _items(scratch)

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    columns = _columns(scratch)
    assert {name: c["data_type"] for name, c in columns.items()} == _NEW_COLUMNS
    assert all(c["is_nullable"] == "YES" and c["column_default"] is None for c in columns.values())
    assert _items(scratch) == before
    assert scratch.rows(
        "SELECT count(*) AS n FROM knowledge_import_items WHERE project_links_status IS NULL "
        "AND project_links_error_code IS NULL AND project_links_event_id IS NULL "
        "AND project_links_updated_at IS NULL"
    ) == [{"n": 2}], "nothing is backfilled (Q7 a)"
    indexes = _indexes(scratch)
    assert sorted(indexes) == sorted(_INDEXES)
    assert "(project_links_updated_at)" in indexes[_INDEXES[0]]
    assert "WHERE (project_links_status = 'pending'::text)" in indexes[_INDEXES[0]]
    assert "(target_knowledge_item_id)" in indexes[_INDEXES[1]]
    assert "WHERE (project_links_status = 'failed'::text)" in indexes[_INDEXES[1]]
    assert _checks(scratch) == [_CHECK]


@pytest.mark.parametrize("value", ["pending", "linked", "failed", None])
def test_the_status_takes_its_three_states_or_null(scratch: Scratch, value):
    command.upgrade(scratch.cfg, AFTER)
    item_id = _item(scratch, "approved")

    scratch.execute(
        "UPDATE knowledge_import_items SET project_links_status = :value WHERE id = :id",
        {"value": value, "id": item_id},
    )

    assert scratch.rows(
        "SELECT project_links_status FROM knowledge_import_items WHERE id = :id", {"id": item_id}
    ) == [{"project_links_status": value}]


@pytest.mark.parametrize("value", ["done", "Pending", ""])
def test_the_check_constraint_refuses_any_other_status(scratch: Scratch, value):
    command.upgrade(scratch.cfg, AFTER)
    item_id = _item(scratch, "approved")

    with pytest.raises(IntegrityError, match=_CHECK):
        scratch.execute(
            "UPDATE knowledge_import_items SET project_links_status = :value WHERE id = :id",
            {"value": value, "id": item_id},
        )


def test_downgrade_drops_what_it_added_keeps_the_rows_and_upgrade_runs_again(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    marked = _item(scratch, "approved")
    scratch.execute(
        "UPDATE knowledge_import_items SET project_links_status = 'failed', "
        "project_links_error_code = 'WORKER_LOST', project_links_event_id = :event, "
        "project_links_updated_at = now() WHERE id = :id",
        {"event": uuid.uuid4(), "id": marked},
    )
    before = _items(scratch)

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.version() == BEFORE
    assert _columns(scratch) == {}
    assert _indexes(scratch) == {}
    assert _checks(scratch) == []
    assert _items(scratch) == before

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert len(_columns(scratch)) == 4
    assert scratch.rows("SELECT project_links_status FROM knowledge_import_items") == [
        {"project_links_status": None}
    ]
