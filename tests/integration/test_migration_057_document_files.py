"""Migration 057 on a real database at 056 (PR 54, decision 0150).

- documents.uploaded_by is filled from each document's EARLIEST upload row
  written by a person who still exists. A later row by someone else (a
  resume replaced, an upload met again), an agent's row, another action's
  row and a row whose user is gone do not name the uploader. Deleting the
  uploader afterwards leaves null.
- document_ingestion_runs.error_code: only a failed run carries a code, and
  only one of the six. A run that is not failed loses whatever code it held
  (a run that failed once and later succeeded). A failed run's class name is
  mapped; a failed run with none gets INTERNAL_ERROR. error_message is gone.
- pricing_line_items.row_number is read from cell_ref where that is letters
  then digits, else left null; role starts null and takes only the five
  roles. The row index exists.
- documents.sheet_count and pricing_documents.rows_checked refuse a negative
  number.
- Downgrade drops all of it and upgrade runs again.

Built like test_migration_056_section_last_edit.py: a scratch database
upgraded with real Alembic, helpers copied (this codebase's convention for
tests). Every value is fake. Slower than a typical test: each one runs the
whole migration history.
"""

import re
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from tenderos_backend.core.config import settings

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
BEFORE = "056_section_last_edit"
AFTER = "057_document_files"
T0 = datetime(2026, 11, 1, 9, 0, tzinfo=UTC)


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
    name = f"migration_057_{uuid.uuid4().hex[:8]}"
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
        "VALUES (:id, :email, 'x', 'Migration User')",
        {"id": user, "email": f"{user.hex}@example.test"},
    )
    return user


def _document(db: Scratch, bid: Bid, *, library: bool = False) -> uuid.UUID:
    document = uuid.uuid4()
    db.execute(
        "INSERT INTO documents (id, tender_id, organization_id, side, doc_type, filename, "
        "storage_key, sha256) VALUES (:id, :tender, :org, :side, :kind, 'file.pdf', :key, :sha)",
        {
            "id": document,
            "tender": None if library else bid.tender,
            "org": bid.org if library else None,
            "side": "company" if library else "client",
            "kind": "resume" if library else "rfp",
            "key": f"test/{document.hex}",
            "sha": document.hex,
        },
    )
    return document


def _audit(
    db: Scratch,
    bid: Bid,
    document: uuid.UUID,
    actor: uuid.UUID | str,
    when: timedelta,
    *,
    action: str = "upload_client_docs",
    actor_type: str = "user",
    target_type: str = "document",
) -> None:
    db.execute(
        "INSERT INTO audit_events (id, organization_id, tender_id, actor_type, actor_id, action, "
        "target_type, target_id, created_at) VALUES (:id, :org, :tender, :type, :actor, :action, "
        ":target_type, :document, :at)",
        {
            "id": uuid.uuid4(),
            "org": bid.org,
            "tender": bid.tender,
            "type": actor_type,
            "actor": str(actor),
            "action": action,
            "target_type": target_type,
            "document": document,
            "at": T0 + when,
        },
    )


def _run(
    db: Scratch,
    document: uuid.UUID,
    status: str,
    code: str | None = None,
    message: str | None = None,
) -> uuid.UUID:
    run = uuid.uuid4()
    db.execute(
        "INSERT INTO document_ingestion_runs (id, document_id, status, parser_version, "
        "error_code, error_message) VALUES (:id, :document, :status, 'v1', :code, :message)",
        {"id": run, "document": document, "status": status, "code": code, "message": message},
    )
    return run


def _sheet(db: Scratch, bid: Bid, document: uuid.UUID) -> uuid.UUID:
    sheet = uuid.uuid4()
    db.execute(
        "INSERT INTO pricing_documents (id, tender_id, document_id, sheet_name) "
        "VALUES (:id, :tender, :document, 'Schedule')",
        {"id": sheet, "tender": bid.tender, "document": document},
    )
    return sheet


def _cell(db: Scratch, sheet: uuid.UUID, cell_ref: str) -> uuid.UUID:
    cell = uuid.uuid4()
    db.execute(
        "INSERT INTO pricing_line_items (id, pricing_document_id, cell_ref, content_fingerprint) "
        "VALUES (:id, :sheet, :ref, :fingerprint)",
        {"id": cell, "sheet": sheet, "ref": cell_ref, "fingerprint": cell.hex},
    )
    return cell


def _uploaders(db: Scratch) -> dict[uuid.UUID, uuid.UUID | None]:
    return {
        row["id"]: row["uploaded_by"] for row in db.rows("SELECT id, uploaded_by FROM documents")
    }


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


def test_the_uploader_is_the_earliest_person_who_uploaded_the_document(scratch: Scratch):
    bid = _bid(scratch)
    first, later, gone = _user(scratch), _user(scratch), uuid.uuid4()

    # Uploaded by `first`; met again later by `later` (an upload of the same
    # bytes writes its row on the same document). The earliest row wins.
    met_twice = _document(scratch, bid)
    _audit(scratch, bid, met_twice, later, timedelta(minutes=9))
    _audit(scratch, bid, met_twice, first, timedelta(minutes=1))

    # An agent's row before the person's does not name the uploader, nor
    # does an earlier row of another action or on another kind of target.
    with_noise = _document(scratch, bid)
    _audit(scratch, bid, with_noise, "ingestion", timedelta(minutes=1), actor_type="agent")
    _audit(scratch, bid, with_noise, first, timedelta(minutes=2), action="reprocess_document")
    _audit(scratch, bid, with_noise, first, timedelta(minutes=3), target_type="tender")
    _audit(scratch, bid, with_noise, later, timedelta(minutes=4))

    # A library document, by its own action.
    library = _document(scratch, bid, library=True)
    _audit(scratch, bid, library, later, timedelta(minutes=1), action="upload_knowledge_docs")

    # The earliest uploader's user is gone: no uploader, never the next one.
    by_gone = _document(scratch, bid)
    _audit(scratch, bid, by_gone, gone, timedelta(minutes=1))
    _audit(scratch, bid, by_gone, later, timedelta(minutes=2))

    # No upload row at all.
    unrecorded = _document(scratch, bid)

    command.upgrade(scratch.cfg, AFTER)

    assert _uploaders(scratch) == {
        met_twice: first,
        with_noise: later,
        library: later,
        by_gone: None,
        unrecorded: None,
    }

    # Deleting the uploader's user leaves the document, with no uploader.
    scratch.execute("DELETE FROM audit_events")
    scratch.execute("DELETE FROM users WHERE id = :id", {"id": first})
    assert _uploaders(scratch)[met_twice] is None


def test_only_a_failed_run_keeps_a_code_and_only_one_of_the_six(scratch: Scratch):
    bid = _bid(scratch)
    marker = "ZXSTATEMENT DELETE FROM document_chunks [parameters: ('secret',)]"
    cases = {
        # failed runs: the class name mapped.
        "bad_zip": ("failed", "BadZipFile", "File is not a zip file", "FILE_UNREADABLE"),
        "unsupported": (
            "failed",
            "ValueError",
            "Unsupported document extension: notes.csv",
            "UNSUPPORTED_TYPE",
        ),
        "other_value_error": ("failed", "ValueError", "bad xref table", "INTERNAL_ERROR"),
        "integrity": ("failed", "IntegrityError", marker, "INTERNAL_ERROR"),
        "no_code": ("failed", None, None, "INTERNAL_ERROR"),
        # Not failed: whatever code it held is cleared, never mapped. A run
        # that failed once and later succeeded is not a failure.
        "succeeded_after_failing": ("completed", "BadZipFile", "File is not a zip file", None),
        "running_again": ("running", "IntegrityError", marker, None),
        "clean": ("completed", None, None, None),
    }
    runs = {
        name: _run(scratch, _document(scratch, bid), status, code, message)
        for name, (status, code, message, _expected) in cases.items()
    }

    command.upgrade(scratch.cfg, AFTER)

    stored = {
        row["id"]: (row["status"], row["error_code"])
        for row in scratch.rows("SELECT id, status, error_code FROM document_ingestion_runs")
    }
    assert {name: stored[run] for name, run in runs.items()} == {
        name: (status, expected) for name, (status, _c, _m, expected) in cases.items()
    }

    # The message column, and with it every stored statement, is gone.
    assert "error_message" not in _columns(scratch, "document_ingestion_runs")
    dump = str(scratch.rows("SELECT * FROM document_ingestion_runs"))
    assert "ZXSTATEMENT" not in dump and "secret" not in dump

    # A class name is refused; so is a code on a run that is not failed, and
    # a failed run with none.
    document = _document(scratch, bid)
    for status, code in (
        ("failed", "IntegrityError"),
        ("failed", "file_unreadable"),
        ("completed", "INTERNAL_ERROR"),
        ("running", "FILE_UNREADABLE"),
        ("failed", None),
    ):
        with pytest.raises(IntegrityError, match="ck_document_ingestion_run_"):
            scratch.execute(
                "INSERT INTO document_ingestion_runs (id, document_id, status, parser_version, "
                "error_code) VALUES (:id, :document, :status, :version, :code)",
                {
                    "id": uuid.uuid4(),
                    "document": document,
                    "status": status,
                    "version": uuid.uuid4().hex,
                    "code": code,
                },
            )
    # Each of the six is accepted on a failed run.
    for code in (
        "FILE_PROTECTED",
        "FILE_UNREADABLE",
        "INTERNAL_ERROR",
        "STORAGE_UNAVAILABLE",
        "TEXT_RECOGNITION_FAILED",
        "UNSUPPORTED_TYPE",
    ):
        scratch.execute(
            "INSERT INTO document_ingestion_runs (id, document_id, status, parser_version, "
            "error_code) VALUES (:id, :document, 'failed', :version, :code)",
            {"id": uuid.uuid4(), "document": document, "version": code, "code": code},
        )


def test_a_cells_row_is_read_from_its_reference_and_its_role_starts_empty(scratch: Scratch):
    bid = _bid(scratch)
    sheet = _sheet(scratch, bid, _document(scratch, bid))
    references = {
        "A1": 1,
        "B2": 2,
        "AB12": 12,
        "d7": 7,
        "XFD1048576": 1048576,
        # Not letters then digits: left with no row, never guessed.
        "Sheet1!B2": None,
        "B2:C3": None,
        "12": None,
        "B": None,
        "B-2": None,
        "B 2": None,
        # Too long to be a row number: left, where a cast would fail the
        # whole migration.
        "A99999999999": None,
    }
    cells = {reference: _cell(scratch, sheet, reference) for reference in references}

    command.upgrade(scratch.cfg, AFTER)

    stored = {
        row["id"]: (row["row_number"], row["role"])
        for row in scratch.rows("SELECT id, row_number, role FROM pricing_line_items")
    }
    assert {reference: stored[cell] for reference, cell in cells.items()} == {
        reference: (row, None) for reference, row in references.items()
    }

    for role in ("currency", "grand_total", "line_total", "quantity", "unit_cost"):
        scratch.execute(
            "UPDATE pricing_line_items SET role = :role WHERE id = :id",
            {"role": role, "id": cells["A1"]},
        )
    for role in ("total", "Unit_Cost", "description", ""):
        with pytest.raises(IntegrityError, match="ck_pricing_line_item_role"):
            scratch.execute(
                "UPDATE pricing_line_items SET role = :role WHERE id = :id",
                {"role": role, "id": cells["A1"]},
            )

    definition = _index(scratch, "idx_pricing_line_items_document_row")
    assert definition is not None
    assert definition.endswith("(pricing_document_id, row_number)"), definition


def test_the_counts_refuse_a_negative_number(scratch: Scratch):
    bid = _bid(scratch)
    document = _document(scratch, bid)
    sheet = _sheet(scratch, bid, document)

    command.upgrade(scratch.cfg, AFTER)

    # Both start empty: not counted yet is not zero.
    assert scratch.rows("SELECT sheet_count FROM documents") == [{"sheet_count": None}]
    assert scratch.rows("SELECT rows_checked FROM pricing_documents") == [{"rows_checked": None}]

    with pytest.raises(IntegrityError, match="ck_document_sheet_count"):
        scratch.execute("UPDATE documents SET sheet_count = -1 WHERE id = :id", {"id": document})
    with pytest.raises(IntegrityError, match="ck_pricing_document_rows_checked"):
        scratch.execute(
            "UPDATE pricing_documents SET rows_checked = -1 WHERE id = :id", {"id": sheet}
        )
    scratch.execute("UPDATE documents SET sheet_count = 0 WHERE id = :id", {"id": document})
    scratch.execute("UPDATE pricing_documents SET rows_checked = 0 WHERE id = :id", {"id": sheet})


ADDED_CONSTRAINTS = {
    "ck_document_ingestion_run_code_when_failed",
    "ck_document_ingestion_run_error_code",
    "ck_document_sheet_count",
    "ck_pricing_document_rows_checked",
    "ck_pricing_line_item_role",
    "fk_documents_uploaded_by",
}


def test_downgrade_drops_it_all_and_upgrade_runs_again(scratch: Scratch):
    bid = _bid(scratch)
    user = _user(scratch)
    document = _document(scratch, bid)
    _audit(scratch, bid, document, user, timedelta(minutes=1))
    failed = _run(scratch, _document(scratch, bid), "failed", "BadZipFile", "not a zip")
    cell = _cell(scratch, _sheet(scratch, bid, document), "C4")

    command.upgrade(scratch.cfg, AFTER)
    assert ADDED_CONSTRAINTS <= _constraints(scratch)

    command.downgrade(scratch.cfg, BEFORE)

    assert not {"uploaded_by", "sheet_count"} & _columns(scratch, "documents")
    assert "rows_checked" not in _columns(scratch, "pricing_documents")
    assert not {"row_number", "role"} & _columns(scratch, "pricing_line_items")
    assert not ADDED_CONSTRAINTS & _constraints(scratch)
    assert _index(scratch, "idx_pricing_line_items_document_row") is None
    # error_message is back, empty: the old messages and class names are
    # not restored, and the fixed code stays.
    assert scratch.rows(
        "SELECT error_code, error_message FROM document_ingestion_runs WHERE id = :id",
        {"id": failed},
    ) == [{"error_code": "FILE_UNREADABLE", "error_message": None}]

    command.upgrade(scratch.cfg, AFTER)

    assert _uploaders(scratch)[document] == user
    assert scratch.rows(
        "SELECT status, error_code FROM document_ingestion_runs WHERE id = :id", {"id": failed}
    ) == [{"status": "failed", "error_code": "FILE_UNREADABLE"}]
    assert scratch.rows(
        "SELECT row_number, role FROM pricing_line_items WHERE id = :id", {"id": cell}
    ) == [{"row_number": 4, "role": None}]
