"""Migration 064 on a real database at 063 (PR 63).

- async_operations admits claim_regrounding, a bid-wide kind: no target, and
  one active per bid (uq_async_operation_active, unchanged), so a finished
  one and a queued follow-up stand side by side. At 063 the kind is refused.
- The migration's written-out lists match the models'.
- Downgrade refuses, with a count and no id, while a claim_regrounding
  operation exists; otherwise it restores 063's check, and upgrade runs
  again.

Built like test_migration_063_submission_packs.py: a scratch database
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
from tenderos_backend.core.config import settings
from tenderos_backend.db.models.async_operation import BID_WIDE_OPERATION_KINDS

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIGRATION = (
    REPO_ROOT
    / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
    / "064_claim_regrounding_operation.py"
)
BEFORE = "063_submission_packs"
AFTER = "064_claim_regrounding_operation"
KIND = "claim_regrounding"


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
    name = f"migration_064_{uuid.uuid4().hex[:8]}"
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


@dataclass(frozen=True)
class Bid:
    org: uuid.UUID
    tender: uuid.UUID


def _bid(db: Scratch) -> Bid:
    org, tender = uuid.uuid4(), uuid.uuid4()
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org})
    db.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Migration Bid')",
        {"id": tender, "org": org},
    )
    return Bid(org, tender)


def _operation(
    db: Scratch,
    bid: Bid,
    kind: str = KIND,
    status: str = "succeeded",
    target: uuid.UUID | None = None,
) -> uuid.UUID:
    operation = uuid.uuid4()
    db.execute(
        "INSERT INTO async_operations (id, organization_id, tender_id, kind, target_id, status) "
        "VALUES (:id, :org, :tender, :kind, :target, :status)",
        {
            "id": operation,
            "org": bid.org,
            "tender": bid.tender,
            "kind": kind,
            "target": target,
            "status": status,
        },
    )
    return operation


def _version(db: Scratch) -> str:
    return db.rows("SELECT version_num FROM alembic_version")[0]["version_num"]


def _migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_064", MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# 064's targeted kinds, as it wrote them. Migration 066 adds requirement_check,
# so the model's are compared with 066's copy
# (test_migration_066_why_a_check_failed.py) and 064's stays history.
_TARGETED_KINDS_AT_064 = ("compliance_check", "reanalysis_rerun")


def test_the_migration_keeps_copies_of_the_models_lists():
    """A migration imports no application code, so its lists are copies."""
    migration = _migration()
    assert migration._BID_WIDE_KINDS == BID_WIDE_OPERATION_KINDS
    assert migration._TARGETED_KINDS == _TARGETED_KINDS_AT_064
    assert migration._KINDS == BID_WIDE_OPERATION_KINDS + _TARGETED_KINDS_AT_064
    # Written by hand: what 064 adds, and what its downgrade restores (063's).
    assert BID_WIDE_OPERATION_KINDS[-1] == KIND
    assert migration._NEW_KIND == KIND
    assert migration._KINDS_BEFORE == (
        "redteam_run",
        "proposal_generation",
        "commercial_validation",
        "submission_pack",
        "compliance_check",
        "reanalysis_rerun",
    )


def test_the_new_kind_is_bid_wide_and_one_is_active_per_bid(scratch: Scratch):
    bid = _bid(scratch)
    with pytest.raises(IntegrityError, match="ck_async_operation_kind"):
        _operation(scratch, bid)

    command.upgrade(scratch.cfg, AFTER)

    # A finished one and its queued follow-up stand together (the cap).
    _operation(scratch, bid, status="succeeded")
    _operation(scratch, bid, status="queued")
    with pytest.raises(IntegrityError, match="uq_async_operation_active"):
        _operation(scratch, bid, status="running")
    with pytest.raises(IntegrityError, match="ck_async_operation_target"):
        _operation(scratch, _bid(scratch), target=uuid.uuid4())
    # Another bid's is its own, and another kind's is not in its way.
    _operation(scratch, _bid(scratch), status="queued")
    _operation(scratch, bid, kind="submission_pack", status="queued")


def test_downgrade_refuses_a_regrounding_and_otherwise_goes_down_and_up(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    bid = _bid(scratch)
    operation = _operation(scratch, bid, status="succeeded")

    with pytest.raises(
        RuntimeError,
        match=r"refusing to downgrade 064_claim_regrounding_operation: 1 operation\(s\) of kind "
        r"claim_regrounding exist",
    ) as refused:
        command.downgrade(scratch.cfg, BEFORE)
    assert str(bid.tender) not in str(refused.value)
    assert str(operation) not in str(refused.value)
    assert _version(scratch) == AFTER

    scratch.execute("DELETE FROM async_operations WHERE id = :id", {"id": operation})
    command.downgrade(scratch.cfg, BEFORE)

    assert _version(scratch) == BEFORE
    with pytest.raises(IntegrityError, match="ck_async_operation_kind"):
        _operation(scratch, bid)
    _operation(scratch, bid, kind="submission_pack")

    command.upgrade(scratch.cfg, AFTER)

    assert _version(scratch) == AFTER
    _operation(scratch, bid, status="queued")
