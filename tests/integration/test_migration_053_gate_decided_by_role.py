"""Migration 053 on a real database at 052 (PR 49, decision 0145): gates gain
decided_by_role. No backfill: a gate decided before 053 keeps a null role
("role not recorded"); ck_gate_decided_by_role allows a role only with a
decider, and only one of the seven roles. Downgrade drops both.

Built like test_migration_052_display_name_required.py: a scratch database
upgraded to 052 with real Alembic, helpers copied (this codebase's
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
from tenderos_backend.core.enums import Role

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "052_display_name_required"
AFTER = "053_gate_decided_by_role"

# Every role the app knows. The migration lists them literally (a migration is
# a snapshot); a role added to the enum without a migration for
# ck_gate_decided_by_role fails here.
ROLES = [role.value for role in Role]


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
    name = f"migration_053_{uuid.uuid4().hex[:8]}"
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


@dataclass
class Bid:
    user_id: uuid.UUID
    tender_id: uuid.UUID
    run_id: uuid.UUID


def _bid(db: Scratch) -> Bid:
    """An organization, a user, a tender and a run, as rows."""
    org_id, user_id, tender_id, run_id = (uuid.uuid4() for _ in range(4))
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org_id})
    db.execute(
        "INSERT INTO users (id, email, password_hash, display_name) "
        "VALUES (:id, :email, 'x', 'Migration User')",
        {"id": user_id, "email": f"{user_id.hex}@example.com"},
    )
    db.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Migration Bid')",
        {"id": tender_id, "org": org_id},
    )
    db.execute(
        "INSERT INTO workflow_runs (id, tender_id, langgraph_thread_id, status, "
        "prompt_bundle_version, model_config) "
        "VALUES (:id, :tender, :thread, 'running', 'v1', '{}')",
        {"id": run_id, "tender": tender_id, "thread": f"thread-{run_id.hex}"},
    )
    return Bid(user_id=user_id, tender_id=tender_id, run_id=run_id)


def _gate(
    db: Scratch,
    bid: Bid,
    *,
    status: str = "pending",
    decided_by: uuid.UUID | None = None,
    role: str | None = None,
    with_role_column: bool = True,
) -> uuid.UUID:
    gate_id = uuid.uuid4()
    columns = "id, tender_id, workflow_run_id, gate_key, gate_type, status, request_payload, "
    columns += "decided_by" + (", decided_by_role" if with_role_column else "")
    values = ":id, :tender, :run, :key, 'requirement_review', :status, '{}', :decided_by"
    values += ", :role" if with_role_column else ""
    db.execute(
        f"INSERT INTO approval_gates ({columns}) VALUES ({values})",
        {
            "id": gate_id,
            "tender": bid.tender_id,
            "run": bid.run_id,
            "key": f"requirement_review:plan-{gate_id.hex[:8]}",
            "status": status,
            "decided_by": decided_by,
            "role": role,
        },
    )
    return gate_id


def _role(db: Scratch, gate_id: uuid.UUID) -> str | None:
    return db.rows("SELECT decided_by_role FROM approval_gates WHERE id = :id", {"id": gate_id})[0][
        "decided_by_role"
    ]


def _column_exists(db: Scratch) -> bool:
    return bool(
        db.rows(
            "SELECT 1 FROM information_schema.columns "
            "WHERE table_name = 'approval_gates' AND column_name = 'decided_by_role'"
        )
    )


def _check_exists(db: Scratch) -> bool:
    return bool(db.rows("SELECT 1 FROM pg_constraint WHERE conname = 'ck_gate_decided_by_role'"))


def test_upgrade_leaves_earlier_decisions_without_a_role_and_then_checks_it(scratch: Scratch):
    bid = _bid(scratch)
    decided = _gate(scratch, bid, status="approved", decided_by=bid.user_id, with_role_column=False)
    pending = _gate(scratch, bid, with_role_column=False)

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert _check_exists(scratch)
    # No backfill: the decision before 053 reads "role not recorded".
    assert _role(scratch, decided) is None
    assert _role(scratch, pending) is None

    for role in ROLES:
        _gate(scratch, bid, status="approved", decided_by=bid.user_id, role=role)
    with pytest.raises(IntegrityError):
        _gate(scratch, bid, status="approved", decided_by=bid.user_id, role="owner")
    with pytest.raises(IntegrityError):
        _gate(scratch, bid, status="rejected", decided_by=None, role="admin")


def test_downgrade_drops_the_role_and_its_check(scratch: Scratch):
    bid = _bid(scratch)
    command.upgrade(scratch.cfg, AFTER)
    _gate(scratch, bid, status="approved", decided_by=bid.user_id, role="approver")

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.version() == BEFORE
    assert not _column_exists(scratch)
    assert not _check_exists(scratch)

    command.upgrade(scratch.cfg, AFTER)
    assert scratch.version() == AFTER
    assert _column_exists(scratch)
