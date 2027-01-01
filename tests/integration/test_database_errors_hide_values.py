"""A write that fails prints its statement and not the values it was sent.

The workers log an error with its traceback, and SQLAlchemy puts a failed
statement's values in it: a sentence written from the company's accounts, a
person's resume, a page's own words. A log has no rule about who reads it. So
the server's one engine hides them (db/session.py).

What the database itself quotes of the row it refused is not covered, and is
in KNOWN_LIMITATIONS.md: the write made to fail here breaks a key, for which
PostgreSQL names the key and nothing of the row. Every value is made up.
"""

import ast
import logging
import uuid
from pathlib import Path

import pytest
from company_papers import FIGURE
from sqlalchemy.exc import IntegrityError
from tenderos_backend.core.log_format import JsonFormatter
from tenderos_backend.db import session as db_session
from tenderos_backend.db.unit_of_work import UnitOfWork

ROOT = Path(__file__).resolve().parents[2]
SESSION = "packages/tenderos_backend/src/tenderos_backend/db/session.py"
# Alembic makes its own, for the migrations. They send no sentence and no
# page: a migration works on what is in the database already.
MIGRATIONS = "packages/tenderos_backend/src/tenderos_backend/db/migrations/env.py"
MAKES_AN_ENGINE = {
    "create_engine",
    "create_async_engine",
    "engine_from_config",
    "async_engine_from_config",
}


@pytest.mark.asyncio
async def test_a_failed_write_of_an_answer_says_nothing_of_its_sentence():
    with pytest.raises(IntegrityError) as failed:
        async with UnitOfWork() as uow:
            await uow.compliance.create_compliance_entry(
                requirement_id=uuid.uuid4(),
                status="non_compliant",
                reasoning_summary=f"TenderOS: turnover averaged {FIGURE}.",
            )

    line = JsonFormatter().format(
        logging.LogRecord(
            "tenderos_worker",
            logging.ERROR,
            __file__,
            1,
            "a job failed",
            None,
            (type(failed.value), failed.value, failed.value.__traceback__),
        )
    )

    # It is the write of the sentence that failed, and the log still says so.
    assert "INSERT INTO compliance_entries" in line
    assert "reasoning_summary" in line
    assert "31,47,82,906" in FIGURE and "31,47,82,906" not in line


def test_the_servers_one_engine_is_the_one_that_hides_them():
    """Made in one place, so there is no second one to forget."""
    makes = {
        path.relative_to(ROOT).as_posix()
        for folder in ("packages", "apps", "scripts")
        for path in (ROOT / folder).rglob("*.py")
        if not {"node_modules", ".venv"} & set(path.parts)
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
        if isinstance(node, ast.Call)
        and ast.unparse(node.func).rsplit(".", 1)[-1] in MAKES_AN_ENGINE
    }
    assert makes == {SESSION, MIGRATIONS}
    assert db_session.engine.sync_engine.hide_parameters is True
