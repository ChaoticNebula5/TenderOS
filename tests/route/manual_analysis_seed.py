"""PR 56: the rows behind the refusals a compliance check and a reanalysis
re-run share (manual_analysis_service._refuse_unless_bid_can_take_one): a
bid's active run, a task of that run, a review of that run.

Two route test files seed the same three things (test_compliance_check_
routes.py, test_reanalysis_claim_routes.py), so they are here once. Rows are
made through the repositories, as the other route tests seed theirs.
"""

import uuid

from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.gates import build_gate_payload


async def active_run(tender_id: str) -> uuid.UUID:
    """A run of the bid as it is created: queued, which counts as active."""
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=uuid.UUID(tender_id), prompt_bundle_version="test", model_config={}
        )
        await uow.commit()
        return run.id


async def task(run_id: uuid.UUID, task_type: str, *, running: bool) -> uuid.UUID:
    """A task of the run, as created (pending) or as its node starts it."""
    async with UnitOfWork() as uow:
        created = await uow.workflow.create_task(
            workflow_run_id=run_id,
            task_key=f"{task_type}:{run_id}",
            task_type=task_type,
            assigned_agent="evidence_compliance",
            priority=5,
            input_refs={},
        )
        if running:
            assert await uow.workflow.mark_task_running(created.id) is True
        await uow.commit()
        return created.id


async def gate(tender_id: str, run_id: uuid.UUID, gate_type: str) -> uuid.UUID:
    """A pending review of the run, of the given type."""
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        await uow.gates.create(
            gate_id,
            uuid.UUID(tender_id),
            run_id,
            f"{gate_type}:plan-1:rev-0",
            gate_type,
            build_gate_payload(gate_id, gate_type, run_id, targets=[], summary={}),
        )
        await uow.commit()
    return gate_id
