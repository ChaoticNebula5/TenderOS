"""PR 52 (decision 0148): TenderOS's finished work, in the bid's history.

WorkflowRepository.mark_task_completed writes one task_completed audit row
(actor "agent", the task's assigned agent) when its conditional UPDATE
writes the task, in the same transaction, with the run's bid and
organization. Once per task: a replayed node starts and completes its task
again (mark_task_running accepts a completed task), and that writes no
second row. A task skipped because its run ended gets no row, because the
UPDATE did not write it. The database holds once per task too
(uq_audit_task_completed, migration 056), and the check that reads it names
the action as a literal, so the planner can use that partial index.

Real Postgres, through the repository; the graph's own calls are covered by
the full suite's graph tests and the E2E.
"""

import uuid

import pytest
from _helpers import register_org_and_tender
from sqlalchemy import event, select
from sqlalchemy.exc import IntegrityError
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.history import TASK_COMPLETED

pytestmark = pytest.mark.asyncio


async def _task(assigned_agent: str = "compliance") -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    """A running task on a new bid's run. Returns (organization, run, task)."""
    email = f"task-history-{uuid.uuid4().hex[:8]}@example.com"
    registered, tender = await register_org_and_tender(email, f"{email} org", f"{email} bid")
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender.id, "v1", {})
        task = await uow.workflow.create_task(
            workflow_run_id=run.id,
            task_key=f"compliance_analysis:{run.id}",
            task_type="compliance_analysis",
            assigned_agent=assigned_agent,
            priority=10,
            input_refs={},
        )
        assert await uow.workflow.mark_task_running(task.id)
        await uow.commit()
        return registered.organization.id, run.id, task.id


async def _rows(task_id: uuid.UUID) -> list[AuditEvent]:
    async with UnitOfWork() as uow:
        result = await uow.session.execute(
            select(AuditEvent).where(AuditEvent.action == TASK_COMPLETED)
        )
        return [row for row in result.scalars() if row.target_id == task_id]


async def _complete(task_id: uuid.UUID) -> bool:
    async with UnitOfWork() as uow:
        wrote = await uow.workflow.mark_task_completed(task_id, {})
        await uow.commit()
        return wrote


async def test_a_completed_task_writes_one_row_naming_its_agent_run_and_bid():
    organization_id, run_id, task_id = await _task(assigned_agent="compliance")

    assert await _complete(task_id)

    [row] = await _rows(task_id)
    async with UnitOfWork() as uow:
        run = await uow.workflow.get_run(run_id)
        assert run is not None
    assert (row.actor_type, row.actor_id) == ("agent", "compliance")
    assert (row.organization_id, row.tender_id, row.workflow_run_id) == (
        organization_id,
        run.tender_id,
        run_id,
    )
    assert (row.target_type, row.target_id) == ("workflow_task", task_id)
    # Nothing beyond the fact: no values for the history to leak.
    assert (row.before, row.after, row.event_metadata) == (None, None, {})


async def test_a_replayed_task_writes_no_second_row():
    _, _, task_id = await _task()
    assert await _complete(task_id)

    # A replayed node: started again, then completed again. Both writes
    # happen (the task reads Completed again), the history row does not.
    async with UnitOfWork() as uow:
        assert await uow.workflow.mark_task_running(task_id)
        await uow.commit()
    assert await _complete(task_id)

    assert len(await _rows(task_id)) == 1


async def test_a_task_skipped_when_its_run_ended_gets_no_row():
    _, run_id, task_id = await _task()
    async with UnitOfWork() as uow:
        # The run's end marks its unfinished task "skipped".
        await uow.workflow.update_run_status(run_id, "cancelled")
        await uow.commit()

    # The node already working ends: the UPDATE finds the task skipped.
    assert not await _complete(task_id)

    assert await _rows(task_id) == []


async def test_the_database_refuses_a_second_row_for_one_task():
    organization_id, run_id, task_id = await _task()
    assert await _complete(task_id)
    [row] = await _rows(task_id)

    # A second row for the task, written past the check: refused.
    with pytest.raises(IntegrityError, match="uq_audit_task_completed"):
        async with UnitOfWork() as uow:
            await uow.audit.create(
                organization_id=organization_id,
                actor_type="agent",
                actor_id="compliance",
                action="task_completed",
                tender_id=row.tender_id,
                workflow_run_id=run_id,
                target_type="workflow_task",
                target_id=task_id,
            )
    assert len(await _rows(task_id)) == 1

    # Unique for this action only: another action may name the task again.
    async with UnitOfWork() as uow:
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="agent",
            actor_id="compliance",
            action="workflow_task_note",
            tender_id=row.tender_id,
            target_type="workflow_task",
            target_id=task_id,
        )
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="agent",
            actor_id="compliance",
            action="workflow_task_note",
            tender_id=row.tender_id,
            target_type="workflow_task",
            target_id=task_id,
        )
        await uow.commit()


async def test_the_check_names_the_action_as_a_literal():
    # A partial index serves a query only when the planner can prove the
    # query's condition implies the index's (action = 'task_completed'): a
    # literal does, a bound parameter in a reused plan does not.
    _, _, task_id = await _task()
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    engine = db_session.engine.sync_engine
    event.listen(engine, "before_cursor_execute", _record)
    try:
        assert await _complete(task_id)
    finally:
        event.remove(engine, "before_cursor_execute", _record)

    [check] = [s for s in statements if "EXISTS" in s and "audit_events" in s]
    assert "audit_events.action = 'task_completed'" in check, check
