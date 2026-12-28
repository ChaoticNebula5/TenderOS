"""Migration 066 on a real database at 065.

- requirements keeps why the last check said what it said: two answers and a
  sentence. The database refuses one answer without the other, an answer
  with no check time, a verdict that is not both answers together, and a
  sentence without the answers.
- Nothing is backfilled: a requirement checked before 066 keeps its verdict
  and its check time, and has no answers and no sentence.
- async_operations admits requirement_check, a targeted kind: one active per
  requirement. At 065 the kind is refused. The written-out lists match the
  models'.
- Downgrade refuses, with a count and no id, while a requirement_check
  operation exists; otherwise it restores 065's checks, drops the three
  columns and leaves the verdicts, and upgrade runs again.

Built like test_migration_064_claim_regrounding_operation.py: a scratch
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
from tenderos_backend.db.models.async_operation import (
    BID_WIDE_OPERATION_KINDS,
    OPERATION_KINDS,
    TARGETED_OPERATION_KINDS,
)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIGRATION = (
    REPO_ROOT
    / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
    / "066_why_a_check_failed.py"
)
BEFORE = "065_gate_opened_seq"
AFTER = "066_why_a_check_failed"
KIND = "requirement_check"
NEW_COLUMNS = {"supported_by_source", "mandatory_language_supported", "verification_reasoning"}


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
    name = f"migration_066_{uuid.uuid4().hex[:8]}"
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
    chunk: uuid.UUID


def _bid(db: Scratch) -> Bid:
    org, tender, document, chunk = (uuid.uuid4() for _ in range(4))
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org})
    db.execute(
        "INSERT INTO tenders (id, organization_id, name) VALUES (:id, :org, 'Migration Bid')",
        {"id": tender, "org": org},
    )
    db.execute(
        "INSERT INTO documents (id, tender_id, side, doc_type, filename, storage_key, sha256, "
        "mime_type, file_size_bytes) VALUES (:id, :tender, 'client', 'rfp', 'rfp.txt', :key, "
        ":sha, 'text/plain', 1)",
        {
            "id": document,
            "tender": tender,
            "key": f"test/{document}",
            "sha": uuid.uuid4().hex,
        },
    )
    db.execute(
        "INSERT INTO document_chunks (id, document_id, chunk_index, chunk_text, normalized_text, "
        "content_hash) VALUES (:id, :document, 0, 'Clause.', 'clause.', :hash)",
        {"id": chunk, "document": document, "hash": uuid.uuid4().hex},
    )
    return Bid(org, tender, chunk)


def _requirement(db: Scratch, bid: Bid, *, verified: bool, checked: bool) -> uuid.UUID:
    requirement = uuid.uuid4()
    db.execute(
        "INSERT INTO requirements (id, tender_id, display_code, requirement_text, "
        "normalized_text, category, mandatory, source_chunk_id, content_fingerprint, verified, "
        "verification_checked_at) VALUES (:id, :tender, :code, 'Clause.', 'clause.', "
        "'technical', true, :chunk, :print, :verified, "
        "CASE WHEN :checked THEN now() - interval '3 days' END)",
        {
            "id": requirement,
            "tender": bid.tender,
            "code": f"TEC-{requirement.hex[:6]}",
            "chunk": bid.chunk,
            "print": uuid.uuid4().hex,
            "verified": verified,
            "checked": checked,
        },
    )
    return requirement


def _verdict(db: Scratch, requirement: uuid.UUID) -> tuple:
    (row,) = db.rows(
        "SELECT verified, verification_checked_at FROM requirements WHERE id = :id",
        {"id": requirement},
    )
    return row["verified"], row["verification_checked_at"]


def _answers(db: Scratch, requirement: uuid.UUID) -> tuple:
    (row,) = db.rows(
        "SELECT supported_by_source AS a, mandatory_language_supported AS b, "
        "verification_reasoning AS c FROM requirements WHERE id = :id",
        {"id": requirement},
    )
    return row["a"], row["b"], row["c"]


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


def _requirement_columns(db: Scratch) -> set[str]:
    return {
        row["column_name"]
        for row in db.rows(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'requirements'"
        )
    }


def _requirement_checks(db: Scratch) -> set[str]:
    return {
        row["conname"]
        for row in db.rows(
            "SELECT conname FROM pg_constraint WHERE conrelid = 'requirements'::regclass "
            "AND conname LIKE 'ck_requirement_check_%'"
        )
    }


def _migration() -> ModuleType:
    spec = importlib.util.spec_from_file_location("migration_066", MIGRATION)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_migration_keeps_copies_of_the_models_lists():
    """A migration imports no application code, so its lists are copies."""
    migration = _migration()
    assert migration._BID_WIDE_KINDS == BID_WIDE_OPERATION_KINDS
    assert migration._TARGETED_KINDS == TARGETED_OPERATION_KINDS
    assert migration._KINDS == OPERATION_KINDS
    # Written by hand: what 066 adds, and what its downgrade restores (065's).
    assert TARGETED_OPERATION_KINDS[-1] == KIND
    assert migration._NEW_KIND == KIND
    assert migration._TARGETED_KINDS_BEFORE == ("compliance_check", "reanalysis_rerun")
    assert migration._KINDS_BEFORE == (
        "redteam_run",
        "proposal_generation",
        "commercial_validation",
        "submission_pack",
        "claim_regrounding",
        "compliance_check",
        "reanalysis_rerun",
    )


def test_older_checks_keep_their_verdict_and_say_no_reason(scratch: Scratch):
    bid = _bid(scratch)
    older = {
        "matched": _requirement(scratch, bid, verified=True, checked=True),
        "failed": _requirement(scratch, bid, verified=False, checked=True),
        "never": _requirement(scratch, bid, verified=False, checked=False),
    }
    before = {name: _verdict(scratch, rid) for name, rid in older.items()}

    command.upgrade(scratch.cfg, AFTER)

    assert {name: _verdict(scratch, rid) for name, rid in older.items()} == before
    for name, rid in older.items():
        assert _answers(scratch, rid) == (None, None, None), name


_ANSWER = (
    "UPDATE requirements SET supported_by_source = :a, mandatory_language_supported = :b, "
    "verified = :verified, verification_reasoning = :sentence, "
    "verification_checked_at = CASE WHEN :checked THEN now() END WHERE id = :id"
)


@pytest.fixture
def checked_bid(scratch: Scratch) -> tuple[Scratch, uuid.UUID]:
    command.upgrade(scratch.cfg, AFTER)
    return scratch, _requirement(scratch, _bid(scratch), verified=False, checked=False)


def test_the_database_holds_the_answers_and_the_verdict_together(
    checked_bid: tuple[Scratch, uuid.UUID],
):
    db, requirement = checked_bid

    def write(a, b, verified, *, checked=True, sentence=None) -> None:
        db.execute(
            _ANSWER,
            {
                "a": a,
                "b": b,
                "verified": verified,
                "checked": checked,
                "sentence": sentence,
                "id": requirement,
            },
        )

    # Every pair of answers with the one verdict that is both together.
    for a, b in ((True, True), (True, False), (False, True), (False, False)):
        write(a, b, a and b, sentence="Why.")
        assert _answers(db, requirement) == (a, b, "Why.")
        with pytest.raises(IntegrityError, match="ck_requirement_check_answers_agree"):
            write(a, b, not (a and b))
    # One answer without the other.
    for a, b in ((True, None), (False, None), (None, True), (None, False)):
        with pytest.raises(IntegrityError, match="ck_requirement_check_answers"):
            write(a, b, False)
    # Answers with no check time.
    with pytest.raises(IntegrityError, match="ck_requirement_check_answers_agree"):
        write(False, False, False, checked=False)
    # A sentence with no answers, checked or not.
    for checked in (True, False):
        with pytest.raises(IntegrityError, match="ck_requirement_check_reasoning"):
            write(None, None, False, checked=checked, sentence="Why.")
    # An older check, and none at all, are still valid.
    write(None, None, True)
    write(None, None, False)
    write(None, None, False, checked=False)


def test_the_new_kind_has_a_target_and_one_is_active_per_requirement(scratch: Scratch):
    bid = _bid(scratch)
    first, second = uuid.uuid4(), uuid.uuid4()
    with pytest.raises(IntegrityError, match="ck_async_operation_kind"):
        _operation(scratch, bid, target=first)

    command.upgrade(scratch.cfg, AFTER)

    with pytest.raises(IntegrityError, match="ck_async_operation_target"):
        _operation(scratch, bid)
    _operation(scratch, bid, status="succeeded", target=first)
    _operation(scratch, bid, status="queued", target=first)
    with pytest.raises(IntegrityError, match="uq_async_operation_active"):
        _operation(scratch, bid, status="running", target=first)
    # Another requirement's is its own, and so is its compliance check.
    _operation(scratch, bid, status="queued", target=second)
    _operation(scratch, bid, kind="compliance_check", status="queued", target=first)
    with pytest.raises(IntegrityError, match="ck_async_operation_target"):
        _operation(scratch, bid, kind="submission_pack", target=first)


def test_downgrade_refuses_a_check_and_otherwise_goes_down_and_up(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    bid = _bid(scratch)
    requirement = _requirement(scratch, bid, verified=False, checked=False)
    scratch.execute(
        _ANSWER,
        {
            "a": True,
            "b": True,
            "verified": True,
            "checked": True,
            "sentence": "Why.",
            "id": requirement,
        },
    )
    verdict = _verdict(scratch, requirement)
    operation = _operation(scratch, bid, target=requirement)

    with pytest.raises(
        RuntimeError,
        match=r"refusing to downgrade 066_why_a_check_failed: 1 operation\(s\) of kind "
        r"requirement_check exist",
    ) as refused:
        command.downgrade(scratch.cfg, BEFORE)
    for named in (bid.tender, requirement, operation):
        assert str(named) not in str(refused.value)
    assert _version(scratch) == AFTER
    assert _answers(scratch, requirement) == (True, True, "Why.")

    scratch.execute("DELETE FROM async_operations WHERE id = :id", {"id": operation})
    command.downgrade(scratch.cfg, BEFORE)

    assert _version(scratch) == BEFORE
    assert not NEW_COLUMNS & _requirement_columns(scratch)
    assert _requirement_checks(scratch) == set()
    assert _verdict(scratch, requirement) == verdict, "the verdict stays"
    with pytest.raises(IntegrityError, match="ck_async_operation_kind"):
        _operation(scratch, bid, target=requirement)
    _operation(scratch, bid, kind="compliance_check", target=requirement)
    _operation(scratch, bid, kind="claim_regrounding")

    command.upgrade(scratch.cfg, AFTER)

    assert _version(scratch) == AFTER
    assert NEW_COLUMNS <= _requirement_columns(scratch)
    assert _requirement_checks(scratch) == {
        "ck_requirement_check_answers",
        "ck_requirement_check_answers_agree",
        "ck_requirement_check_reasoning",
    }
    assert _verdict(scratch, requirement) == verdict
    assert _answers(scratch, requirement) == (None, None, None)
    _operation(scratch, bid, status="queued", target=requirement)
