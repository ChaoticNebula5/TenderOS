"""Migration 058 on a real database at 057 (PR 56).

- async_operations: a row written before 058 has no target and stays valid.
  One active operation per bid, kind and target: with two connections, a
  second insert for the same target waits for the first and then inserts
  nothing, another target does not wait, and two bid-wide operations (no
  target) conflict as they did before 058. A targeted kind needs a target
  and a bid-wide kind refuses one.
- reanalysis_claims: every existing claim is attempt 1. A re-run is the
  next attempt of the same change; the first delivery's own insert still
  finds its claim. Only a re-run carries an operation, and deleting the
  operation leaves the claim. A failure code is one of four: a class name
  stored before 058 becomes INTERNAL_ERROR and is refused afterwards.
- compliance_entries.analysed_text_hash starts null and takes only a
  SHA-256 in lower-case hex.
- Downgrade refuses while a re-run or an operation of a new kind exists,
  and otherwise drops all of it; upgrade runs again.

Built like test_migration_057_document_files.py: a scratch database
upgraded with real Alembic, helpers copied (this codebase's convention for
tests). Every value is fake. Slower than a typical test: each one runs the
whole migration history.
"""

import importlib.util
import re
import threading
import time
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
from tenderos_backend.db.models.async_operation import (
    ACTIVE_KEY_COLUMNS,
    ACTIVE_PREDICATE_SQL,
)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIGRATION = (
    REPO_ROOT
    / "packages/tenderos_backend/src/tenderos_backend/db/migrations/versions"
    / "058_manual_analysis.py"
)
BEFORE = "057_document_files"
AFTER = "058_manual_analysis"

# The statement AsyncOperationRepository.create_queued issues, written out:
# its conflict target must be one Postgres can match to the index.
_REQUEST = (
    "INSERT INTO async_operations (id, organization_id, tender_id, kind, target_id, status) "
    "VALUES (:id, :org, :tender, :kind, :target, 'queued') "
    "ON CONFLICT (tender_id, kind, target_id) WHERE status IN ('queued','running') DO NOTHING "
    "RETURNING id"
)
# The first delivery's own claim, as ReanalysisClaimRepository.claim issues
# it: no attempt named, the conflict found by the constraint's name.
_FIRST_DELIVERY = (
    "INSERT INTO reanalysis_claims (id, tender_id, knowledge_item_id, state_version, status, "
    "claim_token, locked_until) VALUES (:id, :tender, :item, :version, 'running', :token, "
    "now() + interval '1 hour') ON CONFLICT ON CONSTRAINT uq_reanalysis_claim DO NOTHING "
    "RETURNING attempt"
)
_SOMEONE_WAITING = (
    "SELECT count(*) AS waiting FROM pg_stat_activity "
    "WHERE datname = current_database() AND wait_event_type = 'Lock'"
)
_WAIT_SECONDS = 10.0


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

    def execute_without_foreign_keys(self, sql: str, params: dict | None = None) -> None:
        """For a compliance entry, whose requirement would need a document
        and a chunk behind it. Check constraints still apply."""
        engine = create_engine(self.dsn)
        try:
            with engine.begin() as conn:
                conn.execute(text("SET LOCAL session_replication_role = replica"))
                conn.execute(text(sql), params or {})
        finally:
            engine.dispose()


@pytest.fixture
def scratch(monkeypatch) -> Iterator[Scratch]:
    name = f"migration_058_{uuid.uuid4().hex[:8]}"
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
    db: Scratch, bid: Bid, kind: str, status: str = "succeeded", target: uuid.UUID | None = None
) -> uuid.UUID:
    """One operation row. With no target the column is not named, so the
    same helper writes a row before 058, when the column does not exist."""
    operation = uuid.uuid4()
    columns, values = (
        "id, organization_id, tender_id, kind, status",
        ":id, :org, :tender, :kind, :status",
    )
    params: dict = {
        "id": operation,
        "org": bid.org,
        "tender": bid.tender,
        "kind": kind,
        "status": status,
    }
    if target is not None:
        columns, values = columns + ", target_id", values + ", :target"
        params["target"] = target
    db.execute(f"INSERT INTO async_operations ({columns}) VALUES ({values})", params)
    return operation


def _claim(
    db: Scratch,
    bid: Bid,
    *,
    item: uuid.UUID | None = None,
    version: int = 1,
    status: str = "completed",
    code: str | None = None,
    attempt: int | None = None,
    operation: uuid.UUID | None = None,
) -> uuid.UUID:
    """One claim row, ended as `status` says. attempt and operation are
    named only when given, so the helper also writes a row before 058."""
    claim = uuid.uuid4()
    columns = (
        "id, tender_id, knowledge_item_id, state_version, status, claim_token, locked_until, "
        "completed_at, failed_at, error_code"
    )
    values = (
        ":id, :tender, :item, :version, :status, :token, now() + interval '1 hour', "
        "CASE WHEN :status = 'completed' THEN now() END, "
        "CASE WHEN :status = 'failed' THEN now() END, :code"
    )
    params: dict = {
        "id": claim,
        "tender": bid.tender,
        "item": item or uuid.uuid4(),
        "version": version,
        "status": status,
        "token": uuid.uuid4(),
        "code": code,
    }
    if attempt is not None:
        columns, values = columns + ", attempt", values + ", :attempt"
        params["attempt"] = attempt
    if operation is not None:
        columns, values = columns + ", operation_id", values + ", :operation"
        params["operation"] = operation
    db.execute(f"INSERT INTO reanalysis_claims ({columns}) VALUES ({values})", params)
    return claim


def _entry(db: Scratch) -> uuid.UUID:
    entry = uuid.uuid4()
    db.execute_without_foreign_keys(
        "INSERT INTO compliance_entries (id, requirement_id, status, automated_status) "
        "VALUES (:id, :requirement, 'fully_compliant', 'fully_compliant')",
        {"id": entry, "requirement": uuid.uuid4()},
    )
    return entry


def _columns(db: Scratch, table: str) -> set[str]:
    return {
        row["column_name"]
        for row in db.rows(
            "SELECT column_name FROM information_schema.columns WHERE table_name = :t", {"t": table}
        )
    }


def _constraints(db: Scratch) -> set[str]:
    return {row["conname"] for row in db.rows("SELECT conname FROM pg_constraint")}


def _index(db: Scratch, name: str) -> str | None:
    rows = db.rows("SELECT indexdef FROM pg_indexes WHERE indexname = :n", {"n": name})
    return rows[0]["indexdef"] if rows else None


def _version(db: Scratch) -> str:
    return db.rows("SELECT version_num FROM alembic_version")[0]["version_num"]


@dataclass(frozen=True)
class Second:
    """What the second of two requests did."""

    waited: bool  # it waited on a lock while the first's transaction was open
    inserted: int  # rows it inserted once it could go on


def _request_params(bid: Bid, kind: str, target: uuid.UUID | None) -> dict:
    return {
        "id": uuid.uuid4(),
        "org": bid.org,
        "tender": bid.tender,
        "kind": kind,
        "target": target,
    }


def _two_requests(db: Scratch, first: dict, second: dict) -> Second:
    """Two connections. The first inserts and keeps its transaction open;
    the second then sends its insert from another thread. The test thread
    polls pg_stat_activity until a session of this database waits on a lock
    or the second has finished, commits the first, and reads what the second
    inserted. Ordered by the lock, not by a sleep: the 0.05 s is only the
    poll's interval."""
    first_engine, second_engine = create_engine(db.dsn), create_engine(db.dsn)
    outcome: dict = {}

    def send_second() -> None:
        try:
            with second_engine.begin() as conn:
                outcome["inserted"] = len(conn.execute(text(_REQUEST), second).all())
        except Exception as exc:  # reported on the test's own thread below
            outcome["error"] = exc

    writer = threading.Thread(target=send_second, daemon=True)
    try:
        with first_engine.connect() as conn:
            transaction = conn.begin()
            assert len(conn.execute(text(_REQUEST), first).all()) == 1, "the first was not inserted"
            writer.start()
            waited = False
            deadline = time.monotonic() + _WAIT_SECONDS
            while writer.is_alive() and time.monotonic() < deadline:
                if db.rows(_SOMEONE_WAITING)[0]["waiting"] > 0:
                    waited = True
                    break
                time.sleep(0.05)
            transaction.commit()
        writer.join(timeout=_WAIT_SECONDS)
        assert not writer.is_alive(), "the second insert never finished"
    finally:
        first_engine.dispose()
        second_engine.dispose()
    if "error" in outcome:
        raise outcome["error"]
    return Second(waited=waited, inserted=outcome["inserted"])


def _migration():
    spec = importlib.util.spec_from_file_location("migration_058", MIGRATION)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# 058's kinds, as it wrote them. PR 61 (migration 063) adds submission_pack
# to the model's bid-wide kinds, so the model is compared with 063's copy
# (test_migration_063_submission_packs.py) and 058's copy stays history. So do
# its targeted kinds since migration 066 added requirement_check
# (test_migration_066_why_a_check_failed.py compares the model's).
_BID_WIDE_KINDS_AT_058 = ("redteam_run", "proposal_generation", "commercial_validation")
_TARGETED_KINDS_AT_058 = ("compliance_check", "reanalysis_rerun")


def test_the_migration_and_the_model_name_the_same_kinds_and_key():
    """A migration imports no application code, so its lists are copies."""
    migration = _migration()
    assert migration._BID_WIDE_KINDS == _BID_WIDE_KINDS_AT_058
    assert migration._TARGETED_KINDS == _TARGETED_KINDS_AT_058
    assert migration._KINDS == _BID_WIDE_KINDS_AT_058 + _TARGETED_KINDS_AT_058
    assert migration._ACTIVE == ACTIVE_PREDICATE_SQL
    # Written by hand: the request's conflict target.
    assert ACTIVE_KEY_COLUMNS == ("tender_id", "kind", "target_id")
    assert f"({', '.join(ACTIVE_KEY_COLUMNS)}) WHERE {ACTIVE_PREDICATE_SQL}" in _REQUEST


def test_rows_written_before_058_keep_their_meaning(scratch: Scratch):
    bid = _bid(scratch)
    ended = _operation(scratch, bid, "redteam_run", "succeeded")
    active = _operation(scratch, bid, "proposal_generation", "running")
    completed = _claim(scratch, bid, status="completed")
    lost = _claim(scratch, bid, status="failed", code="WORKER_LOST")
    entry = _entry(scratch)

    command.upgrade(scratch.cfg, AFTER)

    assert {
        row["id"]: row["target_id"]
        for row in scratch.rows("SELECT id, target_id FROM async_operations")
    } == {ended: None, active: None}
    assert {
        row["id"]: (row["attempt"], row["operation_id"], row["error_code"])
        for row in scratch.rows(
            "SELECT id, attempt, operation_id, error_code FROM reanalysis_claims"
        )
    } == {completed: (1, None, None), lost: (1, None, "WORKER_LOST")}
    assert scratch.rows(
        "SELECT analysed_text_hash FROM compliance_entries WHERE id = :id", {"id": entry}
    ) == [{"analysed_text_hash": None}]

    # The operation that was active before 058 still holds its bid and kind.
    with pytest.raises(IntegrityError, match="uq_async_operation_active"):
        _operation(scratch, bid, "proposal_generation", "queued")


def test_one_active_operation_per_target_and_one_per_bid_wide_kind(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    bid = _bid(scratch)
    requirement, another = uuid.uuid4(), uuid.uuid4()

    # A second check of the same requirement waits for the first request's
    # commit, then inserts nothing: one model call, never two.
    same_target = _two_requests(
        scratch,
        _request_params(bid, "compliance_check", requirement),
        _request_params(bid, "compliance_check", requirement),
    )
    assert same_target == Second(waited=True, inserted=0)

    # A check of another requirement of the same bid does not wait.
    other_target = _two_requests(
        scratch,
        _request_params(bid, "reanalysis_rerun", requirement),
        _request_params(bid, "reanalysis_rerun", another),
    )
    assert other_target == Second(waited=False, inserted=1)

    # A bid-wide kind has no target, and two nulls must still conflict: the
    # rule the old two-column index held (NULLS NOT DISTINCT).
    bid_wide = _two_requests(
        scratch,
        _request_params(bid, "redteam_run", None),
        _request_params(bid, "redteam_run", None),
    )
    assert bid_wide == Second(waited=True, inserted=0)

    # The same target under another kind, and on another bid, is its own key.
    other_bid = _bid(scratch)
    for params in (
        _request_params(bid, "reanalysis_rerun", uuid.uuid4()),
        _request_params(other_bid, "compliance_check", requirement),
        _request_params(other_bid, "redteam_run", None),
    ):
        assert len(scratch.rows(_REQUEST, params)) == 1

    # An ended operation frees its key.
    assert scratch.rows(_REQUEST, _request_params(bid, "compliance_check", requirement)) == []
    scratch.execute(
        "UPDATE async_operations SET status = 'succeeded' WHERE tender_id = :tender "
        "AND kind = 'compliance_check' AND target_id = :target",
        {"tender": bid.tender, "target": requirement},
    )
    assert len(scratch.rows(_REQUEST, _request_params(bid, "compliance_check", requirement))) == 1


def test_a_targeted_kind_names_its_row_and_a_bid_wide_kind_names_none(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)
    bid = _bid(scratch)

    # 058's own bid-wide kinds: its kind check refuses any added later.
    for kind in _BID_WIDE_KINDS_AT_058:
        _operation(scratch, bid, kind)
        with pytest.raises(IntegrityError, match="ck_async_operation_target"):
            _operation(scratch, bid, kind, target=uuid.uuid4())
    for kind in _TARGETED_KINDS_AT_058:
        _operation(scratch, bid, kind, target=uuid.uuid4())
        with pytest.raises(IntegrityError, match="ck_async_operation_target"):
            _operation(scratch, bid, kind)
    for kind in ("compliance_recheck", "Compliance_Check", ""):
        with pytest.raises(IntegrityError, match="ck_async_operation_kind"):
            _operation(scratch, bid, kind, target=uuid.uuid4())

    # The target has no foreign key: it named no row here, and was accepted.
    assert "target_id" in _columns(scratch, "async_operations")
    assert not scratch.rows(
        "SELECT 1 FROM pg_constraint WHERE conrelid = 'async_operations'::regclass "
        "AND contype = 'f' AND pg_get_constraintdef(oid) LIKE '%target_id%'"
    )


def test_a_rerun_is_the_next_attempt_of_the_same_change(scratch: Scratch):
    bid = _bid(scratch)
    item = uuid.uuid4()
    failed = _claim(scratch, bid, item=item, version=7, status="failed", code="WORKER_LOST")

    command.upgrade(scratch.cfg, AFTER)

    # The first delivery's own insert names no attempt: it is attempt 1, so
    # a second delivery of the failed change still finds its claim and
    # inserts nothing, and a new change is claimed as attempt 1.
    delivery = {"id": uuid.uuid4(), "tender": bid.tender, "item": item, "token": uuid.uuid4()}
    assert scratch.rows(_FIRST_DELIVERY, {**delivery, "version": 7}) == []
    assert scratch.rows(_FIRST_DELIVERY, {**delivery, "version": 8}) == [{"attempt": 1}]

    # The re-run: the same change, attempt 2, with its operation. The failed
    # row is left as it ended.
    operation = _operation(scratch, bid, "reanalysis_rerun", "running", target=item)
    rerun = _claim(scratch, bid, item=item, version=7, attempt=2, operation=operation)
    assert scratch.rows(
        "SELECT status, attempt FROM reanalysis_claims WHERE id = :id", {"id": failed}
    ) == [{"status": "failed", "attempt": 1}]

    # One row per attempt.
    with pytest.raises(IntegrityError, match="uq_reanalysis_claim"):
        _claim(scratch, bid, item=item, version=7, attempt=2)
    _claim(scratch, bid, item=item, version=7, attempt=3)
    for attempt in (0, -1):
        with pytest.raises(IntegrityError, match="ck_reanalysis_claim_attempt"):
            _claim(scratch, bid, item=item, version=9, attempt=attempt)

    # Only a re-run carries an operation, and it must be a real one.
    with pytest.raises(IntegrityError, match="ck_reanalysis_claim_operation_rerun"):
        _claim(scratch, bid, item=item, version=9, attempt=1, operation=operation)
    with pytest.raises(IntegrityError, match="fk_reanalysis_claims_operation_id"):
        _claim(scratch, bid, item=item, version=9, attempt=2, operation=uuid.uuid4())

    # Deleting the operation leaves the claim, without it.
    scratch.execute("DELETE FROM async_operations WHERE id = :id", {"id": operation})
    assert scratch.rows(
        "SELECT status, attempt, operation_id FROM reanalysis_claims WHERE id = :id", {"id": rerun}
    ) == [{"status": "completed", "attempt": 2, "operation_id": None}]


def test_a_failure_code_is_one_of_four_and_a_class_name_becomes_internal_error(scratch: Scratch):
    bid = _bid(scratch)
    cases = {
        # status, the code before 058, the code after
        "worker_lost": ("failed", "WORKER_LOST", "WORKER_LOST"),
        "graph_stale": ("failed", "GRAPH_STALE", "GRAPH_STALE"),
        "class_name": ("failed", "_Neo4jDown", "INTERNAL_ERROR"),
        "integrity": ("failed", "IntegrityError", "INTERNAL_ERROR"),
        "lower_case": ("failed", "graph_stale", "INTERNAL_ERROR"),
        "completed": ("completed", None, None),
        "running": ("running", None, None),
    }
    claims = {
        name: _claim(scratch, bid, status=status, code=before)
        for name, (status, before, _after) in cases.items()
    }

    command.upgrade(scratch.cfg, AFTER)

    stored = {
        row["id"]: (row["status"], row["error_code"])
        for row in scratch.rows("SELECT id, status, error_code FROM reanalysis_claims")
    }
    assert {name: stored[claim] for name, claim in claims.items()} == {
        name: (status, after) for name, (status, _before, after) in cases.items()
    }

    # Afterwards a class name is refused, and each of the four is accepted.
    for code in ("_Neo4jDown", "IntegrityError", "internal_error", ""):
        with pytest.raises(IntegrityError, match="ck_reanalysis_claim_error_code"):
            _claim(scratch, bid, status="failed", code=code)
    for code in ("EVALUATION_FAILED", "GRAPH_STALE", "INTERNAL_ERROR", "WORKER_LOST"):
        _claim(scratch, bid, status="failed", code=code)


def test_the_analysed_wording_hash_is_a_sha256_in_lower_case_hex_or_nothing(scratch: Scratch):
    entry = _entry(scratch)

    command.upgrade(scratch.cfg, AFTER)

    def set_hash(value: str | None) -> None:
        scratch.execute(
            "UPDATE compliance_entries SET analysed_text_hash = :hash WHERE id = :id",
            {"hash": value, "id": entry},
        )

    set_hash("0123456789abcdef" * 4)
    set_hash(None)
    for value in (
        "0123456789abcdef" * 4 + "0",  # 65 characters
        ("0123456789abcdef" * 4)[:-1],  # 63
        "0123456789ABCDEF" * 4,  # upper case
        "g123456789abcdef" * 4,  # not hex
        "",
        "sha256:" + "0" * 57,
    ):
        with pytest.raises(IntegrityError, match="ck_compliance_entry_analysed_text_hash"):
            set_hash(value)


def test_the_indexes_and_the_key_are_as_written(scratch: Scratch):
    command.upgrade(scratch.cfg, AFTER)

    active = _index(scratch, "uq_async_operation_active")
    assert active is not None and active.startswith("CREATE UNIQUE INDEX"), active
    assert "(tender_id, kind, target_id) NULLS NOT DISTINCT WHERE" in active, active
    assert "'queued'" in active and "'running'" in active, active

    by_kind = _index(scratch, "idx_async_operations_tender_kind_created")
    assert by_kind is not None and by_kind.endswith("(tender_id, kind, created_at)"), by_kind

    by_operation = _index(scratch, "idx_reanalysis_claims_operation_id")
    assert by_operation is not None, by_operation
    assert by_operation.endswith("(operation_id) WHERE (operation_id IS NOT NULL)"), by_operation

    key = _index(scratch, "uq_reanalysis_claim")
    assert key is not None
    assert key.endswith("(tender_id, knowledge_item_id, state_version, attempt)"), key


ADDED_CONSTRAINTS = {
    "ck_async_operation_target",
    "ck_compliance_entry_analysed_text_hash",
    "ck_reanalysis_claim_attempt",
    "ck_reanalysis_claim_error_code",
    "ck_reanalysis_claim_operation_rerun",
    "fk_reanalysis_claims_operation_id",
}
ADDED_INDEXES = ("idx_async_operations_tender_kind_created", "idx_reanalysis_claims_operation_id")


def test_downgrade_refuses_a_rerun_or_a_new_kind_and_otherwise_goes_down_and_up(scratch: Scratch):
    bid = _bid(scratch)
    item = uuid.uuid4()
    class_name = _claim(scratch, bid, item=item, version=3, status="failed", code="_Neo4jDown")
    entry = _entry(scratch)

    command.upgrade(scratch.cfg, AFTER)
    assert ADDED_CONSTRAINTS <= _constraints(scratch)

    # A second attempt does not fit the old key: refused, and nothing moved.
    rerun = _claim(scratch, bid, item=item, version=3, attempt=2)
    with pytest.raises(RuntimeError, match="refusing to downgrade 058_manual_analysis: 1 .* 0 "):
        command.downgrade(scratch.cfg, BEFORE)
    assert _version(scratch) == AFTER
    assert "attempt" in _columns(scratch, "reanalysis_claims")
    scratch.execute("DELETE FROM reanalysis_claims WHERE id = :id", {"id": rerun})

    # An operation of a new kind does not fit the old kinds: refused too,
    # even ended.
    check = _operation(scratch, bid, "compliance_check", "succeeded", target=uuid.uuid4())
    with pytest.raises(RuntimeError, match="refusing to downgrade 058_manual_analysis: 0 .* 1 "):
        command.downgrade(scratch.cfg, BEFORE)
    assert _version(scratch) == AFTER
    scratch.execute("DELETE FROM async_operations WHERE id = :id", {"id": check})

    scratch.execute(
        "UPDATE compliance_entries SET analysed_text_hash = :hash WHERE id = :id",
        {"hash": "ab" * 32, "id": entry},
    )

    command.downgrade(scratch.cfg, BEFORE)

    assert _version(scratch) == BEFORE
    assert "target_id" not in _columns(scratch, "async_operations")
    assert not {"attempt", "operation_id"} & _columns(scratch, "reanalysis_claims")
    assert "analysed_text_hash" not in _columns(scratch, "compliance_entries")
    assert not ADDED_CONSTRAINTS & _constraints(scratch)
    assert [_index(scratch, name) for name in ADDED_INDEXES] == [None, None]
    # The old key and the old index are back.
    active = _index(scratch, "uq_async_operation_active")
    assert active is not None and "(tender_id, kind) WHERE" in active, active
    assert "NULLS NOT DISTINCT" not in active
    key = _index(scratch, "uq_reanalysis_claim")
    assert key is not None and key.endswith("(tender_id, knowledge_item_id, state_version)"), key
    with pytest.raises(IntegrityError, match="ck_async_operation_kind"):
        _operation(scratch, bid, "compliance_check")
    # The fixed code stays: the class name is not restored.
    assert scratch.rows(
        "SELECT error_code FROM reanalysis_claims WHERE id = :id", {"id": class_name}
    ) == [{"error_code": "INTERNAL_ERROR"}]

    command.upgrade(scratch.cfg, AFTER)

    assert _version(scratch) == AFTER
    assert scratch.rows(
        "SELECT attempt, error_code FROM reanalysis_claims WHERE id = :id", {"id": class_name}
    ) == [{"attempt": 1, "error_code": "INTERNAL_ERROR"}]
    assert scratch.rows(
        "SELECT analysed_text_hash FROM compliance_entries WHERE id = :id", {"id": entry}
    ) == [{"analysed_text_hash": None}]
