"""PR 51 (decision 0147): the bid list costs the same number of SQL
statements for 3 bids as for 30 (Home polls it), and reads names in one.

Each bid has documents, a run, gates and tasks, with a third of the bids in
each shape so every load the list makes runs in both reads: a run waiting
at a review (the deciders query), a signed-off run (a decider's name), and
a failed run with a failed task (the failure reason). Every bid is created
and decided by a different person. Counted on the app's engine with
before_cursor_execute, as test_user_names_query_count.py counts.

A load per bid would add at least 27 statements to the long list; a names
query per bid would show more than one names statement.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key

# The one statement UserRepository.display_names sends.
_NAMES_STATEMENT = "SELECT users.id, users.display_name"
_SUMMARY = dict.fromkeys(
    (
        "requirement_count",
        "mandatory_count",
        "unverified_mandatory_count",
        "submission_item_count",
        "clarification_count",
    ),
    0,
)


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


async def _gate(uow: UnitOfWork, tender_id, run_id, gate_type: str, summary: dict):
    gate_id = uuid.uuid4()
    await uow.gates.create(
        gate_id,
        tender_id,
        run_id,
        derive_gate_key(gate_type, 0),
        gate_type,
        build_gate_payload(gate_id, gate_type, run_id, targets=[], summary=summary),
    )
    return gate_id


async def _bids(org_id: str, rows: int) -> None:
    people = await _people(rows)
    async with UnitOfWork() as uow:
        for i, person in enumerate(people):
            tender = Tender(
                organization_id=uuid.UUID(org_id), name="Counted bid", created_by=person
            )
            uow.session.add(tender)
            await uow.session.flush()
            for parse_status in ("parsed", "failed"):
                uow.session.add(
                    Document(
                        tender_id=tender.id,
                        side="client",
                        doc_type="rfp",
                        filename="rfp.docx",
                        storage_key=uuid.uuid4().hex,
                        sha256=uuid.uuid4().hex,
                        parse_status=parse_status,
                    )
                )
            run = await uow.workflow.create_run(tender.id, "v1", {})
            task = await uow.workflow.create_task(
                workflow_run_id=run.id,
                task_key=f"requirement_extraction:{run.id}",
                task_type="requirement_extraction",
                assigned_agent="requirements",
                priority=10,
                input_refs={},
            )
            task.progress_done, task.progress_total = 1, 2
            await _gate(uow, tender.id, run.id, "requirement_review", _SUMMARY)
            if i % 3 == 0:
                # Waiting at its review: an open gate, so deciders load.
                await uow.workflow.update_run_status(
                    run.id, "waiting_for_human", step="awaiting_requirement_review"
                )
            elif i % 3 == 1:
                # Signed off by this bid's own person: one more name.
                final = await _gate(
                    uow, tender.id, run.id, "final_readiness", {"ready": True, "blockers": []}
                )
                await uow.gates.record_decision(
                    final, person, "approved", {"decision": "approve"}, decided_by_role="admin"
                )
                await uow.workflow.update_run_status(
                    run.id, "completed", step="awaiting_final_approval"
                )
            else:
                await uow.workflow.mark_task_failed(task.id, error_code="LLMTimeoutError")
                await uow.workflow.update_run_status(
                    run.id, "failed", step="extracting_requirements"
                )
        await uow.commit()


def _counted_get(client: TestClient, path: str, headers: dict) -> tuple[list[dict], int, int]:
    """(items returned, statements sent, names statements sent) for one GET."""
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
    return response.json(), len(statements), names


@pytest.mark.asyncio
async def test_the_bid_list_costs_the_same_for_3_bids_as_for_30(client: TestClient, register_actor):
    counts = {}
    for rows in (3, 30):
        headers, _, org_id = register_actor()
        await _bids(org_id, rows)
        items, statements, names = _counted_get(
            client, f"/organizations/{org_id}/tenders?state=all", headers
        )
        assert len(items) == rows
        # Every shape is really in the list, so every load ran.
        kinds = {(item["outcome"] or {}).get("kind") for item in items}
        assert kinds == {None, "signed_off", "failed"}, kinds
        assert sum(1 for item in items if item["open_gate"]) == rows // 3
        assert all(
            item["outcome"]["decided_by_name"]
            for item in items
            if item["outcome"] and item["outcome"]["kind"] == "signed_off"
        )
        assert all(item["run"]["extraction"] == {"done": 1, "total": 2} for item in items)
        counts[rows] = (statements, names)

    assert counts[3][1] == counts[30][1] == 1, counts
    assert counts[30][0] == counts[3][0], counts
