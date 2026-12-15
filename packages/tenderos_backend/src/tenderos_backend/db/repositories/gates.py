import uuid
from collections.abc import Sequence

from sqlalchemy import exists, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import ApprovalGate, WorkflowRun
from tenderos_backend.db.repositories.workflow import RunNoLongerActiveError, WorkflowRepository

# Plan item 44: a pending gate of a cancelled run is closed with this
# status and payload. "rejected" because every existing check reads a gate
# that is not "pending" as decided (gate_service.record_decision answers a
# new decision with GateAlreadyDecidedError; the web panel shows it
# decided). The payload's decision is None, so no later decision is ever
# taken for a replay of it.
CLOSED_BY_CANCEL_STATUS = "rejected"
CLOSED_BY_CANCEL_PAYLOAD = {"decision": None, "closed_by": "run_cancelled"}


class GateRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(
        self,
        gate_id: uuid.UUID,
        tender_id: uuid.UUID,
        workflow_run_id: uuid.UUID,
        gate_key: str,
        gate_type: str,
        request_payload: dict,
    ) -> ApprovalGate:
        # gate_id is caller-generated (not server_default gen_random_uuid())
        # because R5's request_payload includes the gate's own id, and the
        # caller (requirement_gate_node/final_gate_node) needs that id to
        # build the payload before this row exists - same pattern
        # WorkflowRepository.create_run uses for langgraph_thread_id.
        #
        # Plan item 44: only for an active run, checked in this same
        # transaction with the run's row share-locked, so a cancel either
        # committed first (nothing is opened) or waits and then closes this
        # gate with the run's other pending ones.
        if not await WorkflowRepository(self._session).is_active_for_update(workflow_run_id):
            raise RunNoLongerActiveError(workflow_run_id, f"opening a {gate_type} gate")
        gate = ApprovalGate(
            id=gate_id,
            tender_id=tender_id,
            workflow_run_id=workflow_run_id,
            gate_key=gate_key,
            gate_type=gate_type,
            request_payload=request_payload,
        )
        self._session.add(gate)
        await self._session.flush()
        return gate

    async def get(self, gate_id: uuid.UUID) -> ApprovalGate | None:
        return await self._session.get(ApprovalGate, gate_id)

    async def get_for_update(self, gate_id: uuid.UUID) -> ApprovalGate | None:
        """The gate, with its row locked until this transaction ends (PR 16).
        A decision reads its gate this way, so a second decision or a cancel
        on the same gate waits for it, and the status read here is the one
        the decision is recorded against. populate_existing: a row already
        in the session is refreshed from the locked read, not reused."""
        result = await self._session.execute(
            select(ApprovalGate)
            .where(ApprovalGate.id == gate_id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
        return result.scalar_one_or_none()

    async def get_by_key(self, workflow_run_id: uuid.UUID, gate_key: str) -> ApprovalGate | None:
        result = await self._session.execute(
            select(ApprovalGate).where(
                ApprovalGate.workflow_run_id == workflow_run_id,
                ApprovalGate.gate_key == gate_key,
            )
        )
        return result.scalar_one_or_none()

    async def list_for_run(self, workflow_run_id: uuid.UUID) -> list[ApprovalGate]:
        """The run's gates in the order they opened, so the last is the one
        it reached last. By opened_seq, never by requested_at: that clock can
        step back and put a later gate first."""
        result = await self._session.execute(
            select(ApprovalGate)
            .where(ApprovalGate.workflow_run_id == workflow_run_id)
            .order_by(ApprovalGate.opened_seq)
        )
        return list(result.scalars().all())

    async def latest_approved_sign_off(
        self, tender_id: uuid.UUID
    ) -> tuple[ApprovalGate | None, bool]:
        """PR 61 (D9): the sign-off that counts for the bid's submission pack,
        the approved final_readiness gate of the bid's latest run (newest
        created_at, then id, as latest_runs_for_tenders orders), and whether
        an earlier run was signed off. A run has at most one approved
        sign-off, since approving it ends the run; a new run after a
        sign-off means the bid is being worked on again, so its pack is not
        signed off."""
        latest_run = (
            select(WorkflowRun.id)
            .where(WorkflowRun.tender_id == tender_id)
            .order_by(WorkflowRun.created_at.desc(), WorkflowRun.id.desc())
            .limit(1)
            .scalar_subquery()
        )
        approved = (
            ApprovalGate.tender_id == tender_id,
            ApprovalGate.gate_type == "final_readiness",
            ApprovalGate.status == "approved",
        )
        result = await self._session.execute(
            select(ApprovalGate)
            .where(*approved, ApprovalGate.workflow_run_id == latest_run)
            .order_by(ApprovalGate.decided_at.desc().nulls_last(), ApprovalGate.id.desc())
            .limit(1)
        )
        gate = result.scalar_one_or_none()
        if gate is not None:
            return gate, False
        earlier = await self._session.scalar(
            select(exists().where(*approved, ApprovalGate.workflow_run_id != latest_run))
        )
        return None, bool(earlier)

    async def count_sent_back(self, workflow_run_id: uuid.UUID, gate_types: Sequence[str]) -> int:
        """PR 59 (B10, D6): how many times this run's reviews have been
        sent back: its gates of `gate_types` (the caller passes
        orchestration.gates.SEND_BACK_GATE_TYPES) in changes_requested.
        Since PR 60 (D10) a sign-off's Request changes is among them: it
        sends the bid back to a step and counts toward the run's limit. A
        sign-off decided that way before PR 60 ended its run; it counts
        too, and changes nothing, as that run never decides again. The
        send-back count is derived, never
        stored. record_decision reads it after locking the gate being
        decided; a run has at most one pending gate, so no other send-back of
        the same run can commit in between. No lock on the run's row (see
        record_decision's lock-order note)."""
        result = await self._session.execute(
            select(func.count())
            .select_from(ApprovalGate)
            .where(
                ApprovalGate.workflow_run_id == workflow_run_id,
                ApprovalGate.gate_type.in_(gate_types),
                ApprovalGate.status == "changes_requested",
            )
        )
        return int(result.scalar_one())

    async def count_sent_back_by_run(
        self, workflow_run_ids: list[uuid.UUID], gate_types: Sequence[str]
    ) -> dict[uuid.UUID, int]:
        """count_sent_back for several runs in one query (the gate and run
        responses), every run present, 0 where none was sent back."""
        counts = dict.fromkeys(workflow_run_ids, 0)
        if not workflow_run_ids:
            return counts
        result = await self._session.execute(
            select(ApprovalGate.workflow_run_id, func.count())
            .where(
                ApprovalGate.workflow_run_id.in_(workflow_run_ids),
                ApprovalGate.gate_type.in_(gate_types),
                ApprovalGate.status == "changes_requested",
            )
            .group_by(ApprovalGate.workflow_run_id)
        )
        for run_id, count in result.all():
            counts[run_id] = int(count)
        return counts

    async def close_pending_for_run(self, workflow_run_id: uuid.UUID) -> list[uuid.UUID]:
        """Close every pending gate of a run (its cancel), and return their
        ids. One UPDATE; a decided gate is left as it was."""
        result = await self._session.execute(
            update(ApprovalGate)
            .where(
                ApprovalGate.workflow_run_id == workflow_run_id,
                ApprovalGate.status == "pending",
            )
            .values(
                status=CLOSED_BY_CANCEL_STATUS,
                decision_payload=CLOSED_BY_CANCEL_PAYLOAD,
                decided_at=func.now(),
            )
            .returning(ApprovalGate.id)
            .execution_options(synchronize_session="fetch")
        )
        return list(result.scalars().all())

    async def record_decision(
        self,
        gate_id: uuid.UUID,
        decided_by: uuid.UUID,
        status: str,
        decision_payload: dict,
        require_tender_state_version: int | None = None,
        decided_by_role: str | None = None,
    ) -> ApprovalGate | None:
        """Record the decision on a gate that is still pending, and return
        the decided gate; None if it is no longer pending (decided, or
        closed by a cancel, since the caller read it).

        Plan item 93: with require_tender_state_version, the same statement
        also requires the gate's tender to still be at that state version
        (the version readiness was just recomputed at, for the final gate),
        so a change landing between the recompute and this write is refused
        too; None then as well, and the caller tells the two apart.

        Plan item 57: one conditional UPDATE (compare-and-swap), like
        close_pending_for_run. Of two concurrent decisions, the second waits
        on the row lock, then re-checks status = 'pending' against the row
        the first wrote and matches nothing. Before this, the update had no
        status condition, so the second overwrote the first and was stopped
        only by the outbox's unique idempotency_key, as an IntegrityError the
        route answered with a 500 (observed 2026-11-11: 4 of 5 races)."""
        result = await self._session.execute(
            update(ApprovalGate)
            .where(
                ApprovalGate.id == gate_id,
                ApprovalGate.status == "pending",
                *(
                    []
                    if require_tender_state_version is None
                    else [
                        exists().where(
                            Tender.id == ApprovalGate.tender_id,
                            Tender.state_version == require_tender_state_version,
                        )
                    ]
                ),
            )
            .values(
                status=status,
                decided_by=decided_by,
                # PR 49 (migration 053): the role read in the decision's
                # transaction; None only for callers that record no role.
                decided_by_role=decided_by_role,
                decision_payload=decision_payload,
                # Plan item 59, fix 9: the database's clock, as
                # close_pending_for_run's closing above uses, so a gate's
                # decided time and a cancel's closing time come from one
                # clock. Only shown on screen; nothing compares it with an
                # app-clock time.
                decided_at=func.now(),
            )
            .returning(ApprovalGate.id)
            .execution_options(synchronize_session=False)
        )
        if result.scalar_one_or_none() is None:
            return None
        return await self._session.get(ApprovalGate, gate_id, populate_existing=True)
