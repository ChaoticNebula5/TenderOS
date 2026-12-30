import uuid
from collections.abc import Collection

from sqlalchemy import insert, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.db.models.audit import AuditEvent


class AuditRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def create(
        self,
        organization_id: uuid.UUID,
        actor_type: str,
        actor_id: str,
        action: str,
        tender_id: uuid.UUID | None = None,
        workflow_run_id: uuid.UUID | None = None,
        target_type: str | None = None,
        target_id: uuid.UUID | None = None,
        before: dict | None = None,
        after: dict | None = None,
        metadata: dict | None = None,
    ) -> AuditEvent:
        event = AuditEvent(
            organization_id=organization_id,
            tender_id=tender_id,
            workflow_run_id=workflow_run_id,
            actor_type=actor_type,
            actor_id=actor_id,
            action=action,
            target_type=target_type,
            target_id=target_id,
            before=before,
            after=after,
            event_metadata=metadata or {},
        )
        self._session.add(event)
        await self._session.flush()
        return event

    async def create_for_targets(
        self,
        organization_id: uuid.UUID,
        actor_type: str,
        actor_id: str,
        action: str,
        tender_id: uuid.UUID,
        target_type: str,
        target_ids: Collection[uuid.UUID],
        before: dict,
        after: dict,
    ) -> None:
        """One act by one actor on several targets of one bid, all of them in
        the same state before it and after: a row for each target, so who did
        it stays readable for each, sent to the database in one go. Nothing
        for no targets."""
        if not target_ids:
            return
        await self._session.execute(
            insert(AuditEvent),
            [
                {
                    "organization_id": organization_id,
                    "tender_id": tender_id,
                    "actor_type": actor_type,
                    "actor_id": actor_id,
                    "action": action,
                    "target_type": target_type,
                    "target_id": target_id,
                    "before": before,
                    "after": after,
                    "event_metadata": {},
                }
                for target_id in target_ids
            ],
        )

    async def latest_per_target(
        self,
        tender_id: uuid.UUID,
        actions: Collection[str],
        target_ids: Collection[uuid.UUID] | None = None,
    ) -> dict[tuple[str, uuid.UUID], AuditEvent]:
        """PR 55: for each of `actions`, the newest row about each target on
        this bid, keyed by (action, target id). Readiness reads who made the
        decision behind a blocker here, since the rows it blocks on (a
        compliance entry, a role match, a submission item) do not store the
        person.

        One statement for the bid (DISTINCT ON, newest first), through
        idx_audit_tender_time. Whoever wrote the row: the caller reads
        actor_type where it needs a person. id breaks a tie on time, so two
        generates read the same row.

        `target_ids` reads only the rows about those targets (a requirement
        read on its own, or the few a write answers with); an empty one
        queries nothing. None is every target on the bid."""
        if not actions or (target_ids is not None and not target_ids):
            return {}
        about = (
            AuditEvent.target_id.is_not(None)
            if target_ids is None
            else AuditEvent.target_id.in_(target_ids)
        )
        result = await self._session.execute(
            select(AuditEvent)
            .where(AuditEvent.tender_id == tender_id, AuditEvent.action.in_(actions), about)
            .ext(distinct_on(AuditEvent.action, AuditEvent.target_id))
            .order_by(
                AuditEvent.action,
                AuditEvent.target_id,
                AuditEvent.created_at.desc(),
                AuditEvent.id.desc(),
            )
        )
        return {
            (row.action, row.target_id): row
            for row in result.scalars().all()
            if row.target_id is not None
        }

    async def before_set_aside(
        self, tender_id: uuid.UUID, requirement_id: uuid.UUID
    ) -> dict | None:
        """The requirement as it was just before it was last set aside: the
        `before` of the newest requirement_reject row whose own `before` was
        not set aside. A set aside of one already set aside, which a note
        records, is passed over: its `before` is the set-aside state. None
        when there is no such row."""
        result = await self._session.execute(
            select(AuditEvent.before)
            .where(
                AuditEvent.tender_id == tender_id,
                AuditEvent.action == "requirement_reject",
                AuditEvent.target_id == requirement_id,
                AuditEvent.before.is_not(None),
                AuditEvent.before["rejected_at"].astext.is_(None),
            )
            .order_by(AuditEvent.created_at.desc(), AuditEvent.id.desc())
            .limit(1)
        )
        return result.scalar_one_or_none()

    async def list_for_targets(
        self, tender_id: uuid.UUID, actions: Collection[str], target_ids: Collection[uuid.UUID]
    ) -> list[AuditEvent]:
        """PR 55: every row of `actions` about these targets on this bid.
        Readiness finds the person who changed a requirement's wording by
        matching one of these rows to the row that cleared the compliance
        approval: the two are written in one transaction, so they carry the
        same created_at. Asked only when a blocker needs it; empty inputs
        query nothing."""
        if not actions or not target_ids:
            return []
        result = await self._session.execute(
            select(AuditEvent).where(
                AuditEvent.tender_id == tender_id,
                AuditEvent.action.in_(actions),
                AuditEvent.target_id.in_(target_ids),
            )
        )
        return list(result.scalars().all())

    async def list_for_workflow_run(self, workflow_run_id: uuid.UUID) -> list[AuditEvent]:
        result = await self._session.execute(
            select(AuditEvent)
            .where(AuditEvent.workflow_run_id == workflow_run_id)
            .order_by(AuditEvent.created_at)
        )
        return list(result.scalars().all())
