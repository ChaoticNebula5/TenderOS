"""Migration 063 on a real database at 062 (PR 61).

- async_operations admits submission_pack, a bid-wide kind: no target, and
  one active per bid (uq_async_operation_active, unchanged). At 062 the
  kind is refused.
- submission_packs: one row per bid and one per storage key; each check
  refuses its bad row (size, the two hashes, the state, and the sign-off
  gate present exactly when the state is not not_signed_off); changed_files
  and built_at have their defaults.
- Deleting the bid takes its pack, its operations and its gates in one
  statement (the two NO ACTION keys are checked at its end); deleting the
  build's operation alone, or the sign-off's gate alone, is refused; a user
  deleted leaves the pack with no builder.
- The migration's written-out lists match the models'.
- Downgrade refuses, with counts and no id, while a pack row or a
  submission_pack operation exists; otherwise it restores 062, and upgrade
  runs again.

Built like test_migration_062_send_back_limit.py: a scratch database
upgraded with real Alembic, helpers copied (this codebase's convention for
tests). Every value is fake. Slower than a typical test: each one runs the
whole migration history.
"""

import hashlib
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
from tenderos_backend.db.models.submission_pack import PACK_STATES

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIGRATION = (
    REPO_ROOT
    / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
    / "063_submission_packs.py"
)
BEFORE = "062_send_back_limit"
AFTER = "063_submission_packs"
HEX = hashlib.sha256(b"migration 063 test").hexdigest()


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
    name = f"migration_063_{uuid.uuid4().hex[:8]}"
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


def _user(db: Scratch) -> uuid.UUID:
    user = uuid.uuid4()
    db.execute(
        "INSERT INTO users (id, email, password_hash, display_name) "
        "VALUES (:id, :email, 'not-a-hash', 'Migration User')",
        {"id": user, "email": f"{user.hex}@example.com"},
    )
    return user


def _operation(
    db: Scratch,
    bid: Bid,
    kind: str = "submission_pack",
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


def _sign_off(db: Scratch, bid: Bid) -> uuid.UUID:
    """An approved final sign-off on a completed run of the bid."""
    run, gate = uuid.uuid4(), uuid.uuid4()
    db.execute(
        "INSERT INTO workflow_runs (id, tender_id, langgraph_thread_id, status, "
        "prompt_bundle_version, model_config, max_revisions, max_send_backs, completed_at) "
        "VALUES (:id, :tender, :thread, 'completed', 'v1', '{}', 2, 3, now())",
        {"id": run, "tender": bid.tender, "thread": run.hex},
    )
    db.execute(
        "INSERT INTO approval_gates (id, tender_id, workflow_run_id, gate_key, gate_type, "
        "status, request_payload, decision_payload, decided_at) VALUES (:id, :tender, :run, "
        ":key, 'final_readiness', 'approved', '{}', "
        "jsonb_build_object('decision', 'approved'), now())",
        {"id": gate, "tender": bid.tender, "run": run, "key": gate.hex},
    )
    return gate


def _pack(
    db: Scratch,
    bid: Bid,
    operation: uuid.UUID,
    *,
    state: str = "not_signed_off",
    gate: uuid.UUID | None = None,
    key: str | None = None,
    size: int = 1024,
    sha256: str = HEX,
    basis_hash: str = HEX,
    built_by: uuid.UUID | None = None,
) -> None:
    db.execute(
        "INSERT INTO submission_packs (tender_id, operation_id, built_by, storage_key, "
        "file_size_bytes, sha256, state, sign_off_gate_id, basis, basis_hash, manifest) "
        "VALUES (:tender, :operation, :built_by, :key, :size, :sha256, :state, :gate, "
        "'{\"format\": 1, \"files\": {}}', :basis_hash, '[]')",
        {
            "tender": bid.tender,
            "operation": operation,
            "built_by": built_by,
            "key": key or f"tenders/{bid.tender}/submission-packs/{operation}.zip",
            "size": size,
            "sha256": sha256,
            "state": state,
            "gate": gate,
            "basis_hash": basis_hash,
        },
    )


def _count(db: Scratch, table: str, bid: Bid) -> int:
    (row,) = db.rows(f"SELECT count(*) AS n FROM {table} WHERE tender_id = :t", {"t": bid.tender})
    return row["n"]


def _version(db: Scratch) -> str:
    return db.rows("SELECT version_num FROM alembic_version")[0]["version_num"]


def _migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_063", MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# 063's bid-wide kinds, as it wrote them. PR 63 (migration 064) adds
# claim_regrounding to the model's bid-wide kinds, so the model is compared
# with 064's copy (test_migration_064_claim_regrounding_operation.py) and
# 063's copy stays history. So do its targeted kinds since migration 066 added
# requirement_check (test_migration_066_why_a_check_failed.py).
_BID_WIDE_KINDS_AT_063 = (
    "redteam_run",
    "proposal_generation",
    "commercial_validation",
    "submission_pack",
)
_TARGETED_KINDS_AT_063 = ("compliance_check", "reanalysis_rerun")


def test_the_migration_keeps_copies_of_the_models_lists():
    """A migration imports no application code, so its lists are copies."""
    migration = _migration()
    assert migration._BID_WIDE_KINDS == _BID_WIDE_KINDS_AT_063
    assert migration._TARGETED_KINDS == _TARGETED_KINDS_AT_063
    assert migration._KINDS == _BID_WIDE_KINDS_AT_063 + _TARGETED_KINDS_AT_063
    assert migration._PACK_STATES == PACK_STATES
    # Written by hand: what 063 adds, and what its downgrade restores.
    assert _BID_WIDE_KINDS_AT_063[-1] == "submission_pack"
    assert migration._KINDS_BEFORE == (
        "redteam_run",
        "proposal_generation",
        "commercial_validation",
        "compliance_check",
        "reanalysis_rerun",
    )


def test_the_new_kind_is_bid_wide_and_one_build_is_active_per_bid(scratch: Scratch):
    bid = _bid(scratch)
    with pytest.raises(IntegrityError, match="ck_async_operation_kind"):
        _operation(scratch, bid)

    command.upgrade(scratch.cfg, AFTER)

    _operation(scratch, bid, status="succeeded")
    _operation(scratch, bid, status="queued")
    with pytest.raises(IntegrityError, match="uq_async_operation_active"):
        _operation(scratch, bid, status="running")
    with pytest.raises(IntegrityError, match="ck_async_operation_target"):
        _operation(scratch, _bid(scratch), target=uuid.uuid4())
    # Another bid's build is its own.
    _operation(scratch, _bid(scratch), status="queued")


def test_one_pack_per_bid_and_each_check_refuses_its_row(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    bid, other = _bid(scratch), _bid(scratch)
    operation = _operation(scratch, bid)
    _pack(scratch, bid, operation)

    stored = scratch.rows(
        "SELECT changed_files, built_at IS NOT NULL AS stamped FROM submission_packs "
        "WHERE tender_id = :t",
        {"t": bid.tender},
    )
    assert stored == [{"changed_files": [], "stamped": True}]

    with pytest.raises(IntegrityError, match="uq_submission_pack_tender"):
        _pack(scratch, bid, operation, key="another/key.zip")
    other_operation = _operation(scratch, other)
    with pytest.raises(IntegrityError, match="uq_submission_pack_storage_key"):
        _pack(
            scratch,
            other,
            other_operation,
            key=f"tenders/{bid.tender}/submission-packs/{operation}.zip",
        )

    # Each bad row breaks one check only. A state outside the four is given
    # a gate, so the sign-off check holds for it and only the state check
    # can refuse it.
    gate = _sign_off(scratch, other)
    bad_hashes = (HEX + "0", HEX[:-1], HEX.upper(), "g" + HEX[1:], "")
    cases: list[tuple[str, dict]] = [
        ("ck_submission_pack_size", {"size": 0}),
        ("ck_submission_pack_size", {"size": -1}),
        *(("ck_submission_pack_sha256", {"sha256": h}) for h in bad_hashes),
        *(("ck_submission_pack_basis_hash", {"basis_hash": h}) for h in bad_hashes),
        ("ck_submission_pack_state", {"state": "signed off", "gate": gate}),
        ("ck_submission_pack_state", {"state": "changed", "gate": gate}),
    ]
    for constraint, values in cases:
        with pytest.raises(IntegrityError, match=constraint):
            _pack(scratch, other, other_operation, **values)

    # The sign-off gate is named exactly when there is a sign-off.
    for state in ("signed_off", "changed_since_sign_off", "sign_off_unrecorded"):
        with pytest.raises(IntegrityError, match="ck_submission_pack_sign_off"):
            _pack(scratch, other, other_operation, state=state)
    with pytest.raises(IntegrityError, match="ck_submission_pack_sign_off"):
        _pack(scratch, other, other_operation, state="not_signed_off", gate=gate)
    for state in ("signed_off", "changed_since_sign_off", "sign_off_unrecorded"):
        _pack(scratch, other, other_operation, state=state, gate=gate)
        scratch.execute("DELETE FROM submission_packs WHERE tender_id = :t", {"t": other.tender})


def test_the_bid_takes_its_pack_with_it_and_nothing_else_does(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    bid = _bid(scratch)
    builder = _user(scratch)
    operation = _operation(scratch, bid)
    gate = _sign_off(scratch, bid)
    _pack(scratch, bid, operation, state="signed_off", gate=gate, built_by=builder)

    # The build's operation, or the sign-off's gate, alone: refused.
    with pytest.raises(IntegrityError, match="submission_packs_operation_id_fkey"):
        scratch.execute("DELETE FROM async_operations WHERE id = :id", {"id": operation})
    with pytest.raises(IntegrityError, match="submission_packs_sign_off_gate_id_fkey"):
        scratch.execute("DELETE FROM approval_gates WHERE id = :id", {"id": gate})

    # The builder's account goes: the pack stays, with no builder.
    scratch.execute("DELETE FROM users WHERE id = :id", {"id": builder})
    assert scratch.rows(
        "SELECT built_by FROM submission_packs WHERE tender_id = :t", {"t": bid.tender}
    ) == [{"built_by": None}]

    # The bid goes: its pack, its operation and its gate go in the same
    # statement (NO ACTION is checked at the statement's end).
    scratch.execute("DELETE FROM tenders WHERE id = :id", {"id": bid.tender})
    for table in ("submission_packs", "async_operations", "approval_gates"):
        assert _count(scratch, table, bid) == 0, table


def test_the_organisation_takes_its_bids_packs_with_it(scratch: Scratch):
    """The other cascade that reaches a pack: an organisation delete goes
    through its tenders to their packs, operations and gates in one
    statement. The pack's two NO ACTION keys (to the build and to the
    sign-off) are checked at that statement's end, when the rows they name
    are gone too, so the delete succeeds. Another organisation's pack
    stays."""
    command.upgrade(scratch.cfg, AFTER)
    bid, kept = _bid(scratch), _bid(scratch)
    second = Bid(bid.org, uuid.uuid4())
    scratch.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Second Bid')",
        {"id": second.tender, "org": second.org},
    )
    for each in (bid, second, kept):
        gate = _sign_off(scratch, each)
        _pack(scratch, each, _operation(scratch, each), state="signed_off", gate=gate)

    scratch.execute("DELETE FROM organizations WHERE id = :id", {"id": bid.org})

    for each in (bid, second):
        for table in ("submission_packs", "async_operations", "approval_gates"):
            assert _count(scratch, table, each) == 0, table
    for table in ("submission_packs", "async_operations", "approval_gates"):
        assert _count(scratch, table, kept) == 1, table


def test_downgrade_refuses_a_pack_or_a_build_and_otherwise_goes_down_and_up(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    bid = _bid(scratch)
    operation = _operation(scratch, bid, status="succeeded")
    _pack(scratch, bid, operation)

    with pytest.raises(
        RuntimeError,
        match=r"refusing to downgrade 063_submission_packs: 1 submission pack\(s\) and 1 ",
    ) as refused:
        command.downgrade(scratch.cfg, BEFORE)
    assert str(bid.tender) not in str(refused.value)
    assert str(operation) not in str(refused.value)
    assert _version(scratch) == AFTER

    # The pack gone, its ended build still refuses: it does not fit 062.
    scratch.execute("DELETE FROM submission_packs")
    with pytest.raises(RuntimeError, match=r": 0 submission pack\(s\) and 1 operation"):
        command.downgrade(scratch.cfg, BEFORE)
    assert _version(scratch) == AFTER
    scratch.execute("DELETE FROM async_operations WHERE id = :id", {"id": operation})

    command.downgrade(scratch.cfg, BEFORE)

    assert _version(scratch) == BEFORE
    assert scratch.rows("SELECT to_regclass('submission_packs') AS t") == [{"t": None}]
    with pytest.raises(IntegrityError, match="ck_async_operation_kind"):
        _operation(scratch, bid)
    _operation(scratch, bid, kind="redteam_run")

    command.upgrade(scratch.cfg, AFTER)

    assert _version(scratch) == AFTER
    _operation(scratch, bid, status="queued")
