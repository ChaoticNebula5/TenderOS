"""PR 49 (decision 0145): names are loaded in one query per response, never
one per row. For each list route that carries names, the same read is made
with 3 rows and with 30, each row by a different person: the number of SQL
statements is the same, and exactly one statement reads names
(UserRepository.display_names). Counted on the app's engine with
before_cursor_execute, as test_readiness_service.py counts its queries.

A name read per row would add 27 statements to the long list; a names query
per field or per row would show more than one names statement.
"""

import uuid
from collections.abc import Callable, Coroutine
from datetime import UTC, datetime
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models.knowledge import TenderKnowledgeSelection
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key

# The one statement UserRepository.display_names sends.
_NAMES_STATEMENT = "SELECT users.id, users.display_name"


async def _people(count: int) -> list[uuid.UUID]:
    async with UnitOfWork() as uow:
        ids = []
        for i in range(count):
            user = await uow.users.create(
                email=f"{uuid.uuid4().hex}@example.test",
                password_hash="x",
                display_name=f"Person {i:02d}",
            )
            ids.append(user.id)
        await uow.commit()
        return ids


async def _tender(org_id: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        tender = Tender(organization_id=uuid.UUID(org_id), name="Counted bid")
        uow.session.add(tender)
        await uow.session.flush()
        await uow.commit()
        return tender.id


async def _bids(org_id: str, rows: int) -> str:
    async with UnitOfWork() as uow:
        for person in await _people(rows):
            uow.session.add(
                Tender(organization_id=uuid.UUID(org_id), name="Counted bid", created_by=person)
            )
        await uow.commit()
    return f"/organizations/{org_id}/tenders"


async def _gates(org_id: str, rows: int) -> str:
    tender_id = await _tender(org_id)
    people = await _people(rows)
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {})
        for i, person in enumerate(people):
            gate_id = uuid.uuid4()
            summary = dict.fromkeys(
                (
                    "requirement_count",
                    "mandatory_count",
                    "unverified_mandatory_count",
                    "submission_item_count",
                    "clarification_count",
                ),
                0,
            )
            await uow.gates.create(
                gate_id,
                tender_id,
                run.id,
                derive_gate_key("requirement_review", i),
                "requirement_review",
                build_gate_payload(
                    gate_id, "requirement_review", run.id, targets=[], summary=summary
                ),
            )
            await uow.gates.record_decision(
                gate_id, person, "approved", {"decision": "approve"}, decided_by_role="admin"
            )
        await uow.commit()
    return f"/workflow-runs/{run.id}/gates"


async def _employees(org_id: str, rows: int) -> str:
    people = await _people(rows)
    async with UnitOfWork() as uow:
        for person in people:
            _, employee = await uow.knowledge.create_employee(
                organization_id=uuid.UUID(org_id),
                name="Counted Employee",
                content_fingerprint=uuid.uuid4().hex,
                title="Counted Employee",
            )
            employee.eligible_for_bid = True
            employee.profile_review_status = "verified"
            employee.profile_verified_by = person
            employee.profile_last_verified_at = datetime.now(UTC)
        await uow.commit()
    return f"/organizations/{org_id}/employees"


async def _selections(org_id: str, rows: int) -> str:
    tender_id = await _tender(org_id)
    people = await _people(rows)
    async with UnitOfWork() as uow:
        for person in people:
            item, _ = await uow.knowledge.create_employee(
                organization_id=uuid.UUID(org_id),
                name="Selected Employee",
                content_fingerprint=uuid.uuid4().hex,
                title="Selected Employee",
            )
            uow.session.add(
                TenderKnowledgeSelection(
                    tender_id=tender_id,
                    knowledge_item_id=item.id,
                    selected=True,
                    selected_at=datetime.now(UTC),
                    selected_by=person,
                )
            )
        await uow.commit()
    return f"/tenders/{tender_id}/knowledge-selections"


async def _events(org_id: str, rows: int) -> str:
    tender_id = await _tender(org_id)
    people = await _people(rows)
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {})
        for person in people:
            await uow.audit.create(
                organization_id=uuid.UUID(org_id),
                actor_type="user",
                actor_id=str(person),
                action="counted_event",
                tender_id=tender_id,
                workflow_run_id=run.id,
            )
        await uow.commit()
    return f"/workflow-runs/{run.id}/events"


Builder = Callable[[str, int], Coroutine[Any, Any, str]]
LISTS: dict[str, Builder] = {
    "bids": _bids,
    "gates": _gates,
    "employees": _employees,
    "knowledge selections": _selections,
    "run events": _events,
}


def _counted_get(client: TestClient, path: str, headers: dict) -> tuple[int, int, int]:
    """(rows returned, statements sent, names statements sent) for one GET."""
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    # The route tests' conftest swaps the app's engine for a NullPool one at
    # run time, so it is read here, not imported.
    app_engine = db_session.engine.sync_engine
    event.listen(app_engine, "before_cursor_execute", _record)
    try:
        response = client.get(path, headers=headers)
    finally:
        event.remove(app_engine, "before_cursor_execute", _record)
    assert response.status_code == 200, response.text
    names = sum(1 for s in statements if s.lstrip().startswith(_NAMES_STATEMENT))
    return len(response.json()), len(statements), names


@pytest.mark.asyncio
@pytest.mark.parametrize("which", sorted(LISTS))
async def test_names_cost_one_query_however_long_the_list(
    client: TestClient, register_actor, which: str
):
    counts = {}
    for rows in (3, 30):
        headers, _, org_id = register_actor()
        path = await LISTS[which](org_id, rows)
        counts[rows] = _counted_get(client, path, headers)

    (short_rows, short_statements, short_names) = counts[3]
    (long_rows, long_statements, long_names) = counts[30]
    assert (short_rows, long_rows) == (3, 30)
    assert short_names == long_names == 1, counts
    assert long_statements == short_statements, counts
