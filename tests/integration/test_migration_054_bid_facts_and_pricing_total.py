"""Migration 054 on a real database at 053 (PR 50, decision 0146): bid facts
and a pricing sheet's total.

- An existing submission_date becomes 23:59:59 IST of that day with
  due_time_set false; a bid with no date keeps no due; submission_date is
  gone.
- The checks refuse a negative estimate, an untrimmed, empty or 101-character
  tender number, due_time_set without a due, and a total without its source
  (or a source not in the list).
- Downgrade gives the date back as the due's IST calendar date, also for a
  due at 02:00 IST (31 March 20:30 UTC gives 1 April, not 31 March).

Built like test_migration_053_gate_decided_by_role.py: a scratch database
upgraded with real Alembic, helpers copied (this codebase's convention for
tests). Every value is fake. Slower than a typical test: each one runs the
whole migration history.
"""

import re
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from tenderos_backend.core.config import settings

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "053_gate_decided_by_role"
AFTER = "054_bid_facts_and_pricing_total"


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
    name = f"migration_054_{uuid.uuid4().hex[:8]}"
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


def _org(db: Scratch) -> uuid.UUID:
    org = uuid.uuid4()
    db.execute("INSERT INTO organizations (id, name) VALUES (:id, 'Migration Org')", {"id": org})
    return org


def _dated_bid(db: Scratch, org: uuid.UUID, day: date | None) -> uuid.UUID:
    tender = uuid.uuid4()
    db.execute(
        "INSERT INTO tenders (id, organization_id, name, submission_date) "
        "VALUES (:id, :org, 'Migration Bid', :day)",
        {"id": tender, "org": org, "day": day},
    )
    return tender


def _bid(db: Scratch, org: uuid.UUID, **columns) -> uuid.UUID:
    tender = uuid.uuid4()
    names = ", ".join(["id", "organization_id", "name", *columns])
    values = ", ".join([":id", ":org", "'Migration Bid'", *(f":{c}" for c in columns)])
    db.execute(
        f"INSERT INTO tenders ({names}) VALUES ({values})", {"id": tender, "org": org, **columns}
    )
    return tender


def _tender(db: Scratch, tender: uuid.UUID) -> dict:
    return db.rows("SELECT * FROM tenders WHERE id = :id", {"id": tender})[0]


def _pricing_document(db: Scratch, org: uuid.UUID, **columns) -> None:
    tender = _bid(db, org)
    document = uuid.uuid4()
    db.execute(
        "INSERT INTO documents (id, tender_id, side, doc_type, filename, storage_key, sha256, "
        "mime_type, file_size_bytes) VALUES (:id, :tender, 'client', 'rfp', 'prices.xlsx', :key, "
        ":sha, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 1)",
        {"id": document, "tender": tender, "key": uuid.uuid4().hex, "sha": uuid.uuid4().hex},
    )
    names = ", ".join(["id", "tender_id", "document_id", "sheet_name", *columns])
    values = ", ".join([":id", ":tender", ":document", "'Pricing'", *(f":{c}" for c in columns)])
    db.execute(
        f"INSERT INTO pricing_documents ({names}) VALUES ({values})",
        {"id": uuid.uuid4(), "tender": tender, "document": document, **columns},
    )


def _columns(db: Scratch, table: str) -> set[str]:
    return {
        row["column_name"]
        for row in db.rows(
            "SELECT column_name FROM information_schema.columns WHERE table_name = :t",
            {"t": table},
        )
    }


def test_upgrade_moves_each_date_to_the_end_of_that_ist_day(scratch: Scratch):
    org = _org(scratch)
    dated = _dated_bid(scratch, org, date(2027, 3, 31))
    undated = _dated_bid(scratch, org, None)

    command.upgrade(scratch.cfg, AFTER)

    assert scratch.version() == AFTER
    assert "submission_date" not in _columns(scratch, "tenders")
    row = _tender(scratch, dated)
    # 23:59:59 IST is 18:29:59 UTC the same day.
    assert row["submission_due_at"] == datetime(2027, 3, 31, 18, 29, 59, tzinfo=UTC)
    assert row["due_time_set"] is False
    assert (row["tender_number"], row["estimated_value"]) == (None, None)
    row = _tender(scratch, undated)
    assert (row["submission_due_at"], row["due_time_set"]) == (None, False)


def test_the_checks_hold_the_new_columns(scratch: Scratch):
    org = _org(scratch)
    command.upgrade(scratch.cfg, AFTER)

    _bid(scratch, org, tender_number="GEM/2027/B/1", estimated_value="1500000.00")
    _bid(scratch, org, tender_number="A" * 100, estimated_value=0)
    for refused in (
        {"estimated_value": -1},
        {"tender_number": " GEM/2027/B/1"},
        {"tender_number": ""},
        {"tender_number": "A" * 101},
        {"due_time_set": True},
    ):
        with pytest.raises(IntegrityError):
            _bid(scratch, org, **refused)

    _pricing_document(scratch, org, grand_total="44820", grand_total_source="cell")
    _pricing_document(scratch, org, grand_total="12.345", grand_total_source="sum_of_lines")
    _pricing_document(scratch, org)
    for refused in (
        {"grand_total": "1"},
        {"grand_total_source": "cell"},
        {"grand_total": "1", "grand_total_source": "guessed"},
    ):
        with pytest.raises(IntegrityError):
            _pricing_document(scratch, org, **refused)
    stored = scratch.rows(
        "SELECT grand_total FROM pricing_documents WHERE grand_total_source = 'sum_of_lines'"
    )
    assert str(stored[0]["grand_total"]) == "12.345", "no fixed scale: never rounded"


def test_downgrade_gives_back_the_ist_date(scratch: Scratch):
    org = _org(scratch)
    command.upgrade(scratch.cfg, AFTER)
    end_of_day = _bid(
        scratch,
        org,
        submission_due_at=datetime(2027, 3, 31, 18, 29, 59, tzinfo=UTC),
        due_time_set=False,
    )
    # 02:00 IST on 1 April, which is still 31 March in UTC.
    early = _bid(
        scratch,
        org,
        submission_due_at=datetime(2027, 3, 31, 20, 30, tzinfo=UTC),
        due_time_set=True,
    )
    no_due = _bid(scratch, org)

    command.downgrade(scratch.cfg, BEFORE)

    assert scratch.version() == BEFORE
    assert _tender(scratch, end_of_day)["submission_date"] == date(2027, 3, 31)
    assert _tender(scratch, early)["submission_date"] == date(2027, 4, 1)
    assert _tender(scratch, no_due)["submission_date"] is None
    assert not {"tender_number", "estimated_value", "submission_due_at", "due_time_set"} & (
        _columns(scratch, "tenders")
    )
    assert not {"grand_total", "grand_total_source"} & _columns(scratch, "pricing_documents")

    command.upgrade(scratch.cfg, AFTER)
    assert scratch.version() == AFTER
