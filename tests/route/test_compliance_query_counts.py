"""The compliance list and confirming many cost the same number of SQL
statements for 3 answers as for 30.

Every answer has a certificate, a question and a decision by a person of its
own, so a statement per answer, per proof, per question or per name would
grow with the count. The audit rows of confirming many are one insert with
many rows, which reaches the database as one statement.

Counted on the app's engine with before_cursor_execute, as
test_citation_query_counts.py counts. Every value is fake.
"""

import uuid
from typing import Any

import pytest
from compliance_acts import approve, seen
from fastapi.testclient import TestClient
from proof_world import MET, Bid, certificate, check, new_bid, requirement
from sqlalchemy import event
from tenderos_backend.db import session as db_session
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio


async def _person(number: int) -> uuid.UUID:
    async with UnitOfWork() as uow:
        person = await uow.users.create(
            email=f"{uuid.uuid4().hex}@example.com",
            password_hash="x",
            display_name=f"Person {number}",
        )
        await uow.commit()
        return person.id


async def _answers(bid: Bid, count: int, *, approved: bool) -> list[uuid.UUID]:
    entries = []
    for number in range(count):
        entry_id = await check(
            bid,
            await requirement(bid, f"ELG-{number:03d}"),
            MET,
            [await certificate(bid, f"Certificate {number}")],
            asks=f"Is copy {number} enough?",
        )
        if approved:
            await approve(entry_id, await _person(number), shows=MET)
        entries.append(entry_id)
    return entries


def _statements(client: TestClient, method: str, path: str, **sent: Any) -> tuple[Any, list[str]]:
    """The answer's JSON, and the statements it took."""
    statements: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    # The route tests' conftest swaps the app's engine for a NullPool one at
    # run time, so it is read here, not imported.
    engine = db_session.engine.sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        response = client.request(method, path, **sent)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    assert response.status_code == 200, response.text
    return response.json(), statements


async def test_the_list_costs_the_same_for_3_as_for_30(client: TestClient, register_actor):
    counts = {}
    for count in (3, 30):
        headers, _, org_id = register_actor()
        bid = await new_bid(org_id=uuid.UUID(org_id))
        await _answers(bid, count, approved=True)

        body, statements = _statements(
            client, "GET", f"/tenders/{bid.tender}/compliance", headers=headers
        )

        assert len(body) == count
        # Each has what is its own, so none of it was left unread.
        assert len({row["question"] for row in body}) == count
        assert len({row["last_decision"]["display_name"] for row in body}) == count
        assert all(row["blocks"] == [] for row in body), "its own proof counts"
        counts[count] = len(statements)
    assert counts[30] == counts[3], counts


async def test_confirming_many_costs_the_same_for_3_as_for_30(client: TestClient, register_actor):
    counts = {}
    for count in (3, 30):
        headers, _, org_id = register_actor()
        bid = await new_bid(org_id=uuid.UUID(org_id))
        entries = await _answers(bid, count, approved=False)
        shown = [{"id": str(e), **seen(client, headers, e)} for e in entries]

        body, statements = _statements(
            client,
            "POST",
            f"/tenders/{bid.tender}/compliance/confirm",
            json={"entries": shown},
            headers=headers,
        )

        assert ([row["id"] for row in body["confirmed"]], body["left_out"]) == (
            [str(e) for e in entries],
            [],
        )
        assert len([s for s in statements if s.startswith("INSERT INTO audit_events")]) == 1
        counts[count] = len(statements)
    assert counts[30] == counts[3], counts
