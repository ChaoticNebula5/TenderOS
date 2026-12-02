"""Migration 052 on a real database at 051 (PR 48, decision 0144): every user
gets a display name. A NULL or blank name becomes the email's local part,
cut to 80 characters; a set name is kept; then the column is NOT NULL and
ck_user_display_name holds it trimmed and 1 to 80 characters. Downgrade
drops both and keeps the names.

Built like test_migration_050_compliance_text_changed.py: a scratch database
upgraded to 051 with real Alembic, helpers copied (this codebase's
convention for tests). Every value is fake.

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
BEFORE = "051_import_item_project_links"
AFTER = "052_display_name_required"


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
    name = f"migration_052_{uuid.uuid4().hex[:8]}"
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


def _user(db: Scratch, email: str, display_name: str | None) -> uuid.UUID:
    user_id = uuid.uuid4()
    db.execute(
        "INSERT INTO users (id, email, password_hash, display_name) "
        "VALUES (:id, :email, 'not-a-hash', :name)",
        {"id": user_id, "email": email, "name": display_name},
    )
    return user_id


def _name(db: Scratch, user_id: uuid.UUID) -> str | None:
    return db.rows("SELECT display_name FROM users WHERE id = :id", {"id": user_id})[0][
        "display_name"
    ]


def _nullable(db: Scratch) -> str:
    return db.rows(
        "SELECT is_nullable FROM information_schema.columns "
        "WHERE table_name = 'users' AND column_name = 'display_name'"
    )[0]["is_nullable"]


def _check_exists(db: Scratch) -> bool:
    return bool(db.rows("SELECT 1 FROM pg_constraint WHERE conname = 'ck_user_display_name'"))


def test_upgrade_backfills_missing_names_and_then_requires_one(scratch: Scratch):
    unnamed = _user(scratch, "asha.rao@example.com", None)
    blank = _user(scratch, "blank.name@example.com", "   ")
    long_local = "x" * 90
    too_long = _user(scratch, f"{long_local}@example.com", None)
    named = _user(scratch, "kept@example.com", "Kept Name")

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert _name(scratch, unnamed) == "asha.rao"
    assert _name(scratch, blank) == "blank.name"
    assert _name(scratch, too_long) == "x" * 80
    assert _name(scratch, named) == "Kept Name"
    assert _nullable(scratch) == "NO"
    assert _check_exists(scratch)

    for bad in (None, "", "   ", " Padded", "y" * 81):
        with pytest.raises(IntegrityError):
            _user(scratch, f"{uuid.uuid4().hex}@example.com", bad)
    _user(scratch, f"{uuid.uuid4().hex}@example.com", "z" * 80)


def test_downgrade_drops_the_rule_and_keeps_the_names(scratch: Scratch):
    unnamed = _user(scratch, "dev.user@example.com", None)
    command.upgrade(scratch.cfg, AFTER)

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.version() == BEFORE
    assert _nullable(scratch) == "YES"
    assert not _check_exists(scratch)
    assert _name(scratch, unnamed) == "dev.user", "the backfilled name stays"
    _user(scratch, f"{uuid.uuid4().hex}@example.com", None)

    command.upgrade(scratch.cfg, AFTER)
    assert scratch.version() == AFTER
