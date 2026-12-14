import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.core.unset import UNSET, Maybe
from tenderos_backend.db.models.tender import (
    CLOSED_TENDER_STATUSES,
    OPEN_TENDER_STATUSES,
    Tender,
)

# PR 51: which of an organization's bids a list returns.
BID_LIST_STATES = ("open", "closed", "all")
_STATE_STATUSES = {"open": OPEN_TENDER_STATUSES, "closed": CLOSED_TENDER_STATUSES}


class TenderRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session
        # Tenders whose state_version this transaction has already moved
        # (plan item 95). A repository lives for one UnitOfWork, and
        # UnitOfWork.commit()/rollback() clear this, so it means "in this
        # transaction".
        self._bumped_in_transaction: set[uuid.UUID] = set()

    async def create(
        self,
        organization_id: uuid.UUID,
        name: str,
        client_name: str | None = None,
        created_by: uuid.UUID | None = None,
        tender_number: str | None = None,
        estimated_value: Decimal | None = None,
        submission_due_at: datetime | None = None,
        due_time_set: bool = False,
    ) -> Tender:
        tender = Tender(
            organization_id=organization_id,
            name=name,
            client_name=client_name,
            created_by=created_by,
            tender_number=tender_number,
            estimated_value=estimated_value,
            submission_due_at=submission_due_at,
            due_time_set=due_time_set,
        )
        self._session.add(tender)
        await self._session.flush()
        return tender

    async def get(self, tender_id: uuid.UUID) -> Tender | None:
        return await self._session.get(Tender, tender_id)

    async def get_for_update(self, tender_id: uuid.UUID) -> Tender | None:
        """The tender, its row locked until this transaction ends: for a
        caller that must hold the tender before another lock (plan item 59,
        the pricing path: the tender, then the document's synthetic-chunk
        lock).

        FOR NO KEY UPDATE, the same lock increment_state_version takes, so a
        later bump in the same transaction re-takes what it already holds
        rather than upgrading it. Two holders still queue. Every insert of a
        row that references the tender takes a KEY SHARE lock on it for its
        foreign key: FOR UPDATE would make each of those (an upload, the
        commercial node's new finding, an audit row) wait for the holder to
        commit, and an upgrade at the bump would deadlock with a transaction
        that had inserted one and was waiting to bump."""
        return await self._session.get(Tender, tender_id, with_for_update={"key_share": True})

    async def list_for_organization(
        self, organization_id: uuid.UUID, state: str = "all"
    ) -> list[Tender]:
        """PR 51 (decision 0147): the organization's bids, open (status
        "created"), closed (the other four statuses) or all, closest due
        first. A bid with no due comes last; then by name, then by id, so
        the order is total and a poll never reorders two equal bids."""
        query = select(Tender).where(Tender.organization_id == organization_id)
        if state != "all":
            query = query.where(Tender.status.in_(_STATE_STATUSES[state]))
        result = await self._session.execute(
            query.order_by(Tender.submission_due_at.asc().nulls_last(), Tender.name, Tender.id)
        )
        return list(result.scalars().all())

    async def update(
        self,
        tender_id: uuid.UUID,
        name: str | None = None,
        status: str | None = None,
        client_name: Maybe[str | None] = UNSET,
        tender_number: Maybe[str | None] = UNSET,
        estimated_value: Maybe[Decimal | None] = UNSET,
        submission_due_at: Maybe[datetime | None] = UNSET,
        due_time_set: Maybe[bool] = UNSET,
    ) -> Tender | None:
        """name and status: None leaves them alone (neither can be cleared).
        The rest (PR 50): UNSET leaves a field alone, None clears it."""
        tender = await self._session.get(Tender, tender_id)
        if tender is None:
            return None
        if name is not None:
            tender.name = name
        if status is not None:
            tender.status = status
        if client_name is not UNSET:
            tender.client_name = client_name
        if tender_number is not UNSET:
            tender.tender_number = tender_number
        if estimated_value is not UNSET:
            tender.estimated_value = estimated_value
        if submission_due_at is not UNSET:
            tender.submission_due_at = submission_due_at
        if due_time_set is not UNSET:
            tender.due_time_set = due_time_set
        await self._session.flush()
        # updated_at is server-side (onupdate=func.now()) - flush() alone
        # does not populate it back onto the in-memory object for an
        # UPDATE the way it does for an INSERT's RETURNING. Without this
        # refresh, the caller (tender_service.update_tender, then
        # routes/tenders.py serializing TenderResponse *after* this
        # UnitOfWork's session has closed) hits DetachedInstanceError
        # trying to lazily load updated_at from a session that's gone -
        # never caught before because no test exercised this route's real
        # HTTP response serialization, only the service function directly.
        await self._session.refresh(tender)
        return tender

    async def bump_state_version(self, tender_id: uuid.UUID) -> None:
        """Mark the tender's graph-relevant state as changed: tenders.state_version
        moves by one, once per transaction (plan item 95).

        The version says "something the graph shows changed since the last
        projection", so one transaction that writes many projected rows (an
        extraction, a batch of gate approvals, a merge) needs one step, not
        one per row. A second call for the same tender in the same
        transaction does nothing. After commit() or rollback() the next call
        moves it again.

        Callers bump when they change something the projector writes
        (graph_projection/projector.py), and only then; a write of data the
        graph does not show must not make the graph stale.
        tests/unit/test_projection_bump_guard.py checks every writer of
        projected data calls this (or is allowlisted with a reason).
        """
        if tender_id in self._bumped_in_transaction:
            return
        await self.increment_state_version(tender_id)

    def bumped_in_transaction(self, tender_id: uuid.UUID) -> bool:
        """PR 63: whether this transaction has already moved the tender's
        state version (and so holds its row lock). claim_regrounding.
        note_compliance_answer_changed requires it: its operation must be
        created or joined after the writer's bump, never before (the
        regrounding finish's lock order)."""
        return tender_id in self._bumped_in_transaction

    async def increment_state_version(self, tender_id: uuid.UUID) -> None:
        """Move tenders.state_version by one on every call, for a caller that
        uses the new version as an event's identity: set_knowledge_selection
        keys its outbox event and the reanalysis job on it, so two selection
        changes in one transaction must get two versions (plan item 95).
        Everything else calls bump_state_version.

        B16: `with_for_update=True` - this used to be a plain SELECT (no lock)
        + an in-Python `+= 1` + flush, a classic lost-update race under real
        concurrency (reproduced live, 10 genuinely concurrent writers,
        tests/integration/test_state_version.py). `SELECT ... FOR UPDATE`,
        not an atomic `UPDATE ... SET state_version = state_version + 1
        RETURNING`, deliberately: knowledge_service.py's own
        set_knowledge_selection (its own comment, right after this call)
        relies on the SAME identity-mapped Tender instance already
        reflecting the increment with no extra query - a Core-level
        RETURNING update bypasses the ORM's identity map and would leave
        that caller reading a stale value, a real regression a theoretically
        cleaner fix would have introduced silently. FOR UPDATE keeps the
        exact same "load the ORM object, mutate the attribute, flush" shape
        every caller already depends on; it just makes a second concurrent
        SELECT ... FOR UPDATE for the same row block until this transaction
        commits, instead of racing it. The lock is held until commit, so
        callers bump after their other writes.

        Plan item 59: FOR NO KEY UPDATE, not FOR UPDATE. It is the lock the
        UPDATE itself takes, and it still makes a second bump wait. FOR
        UPDATE also conflicts with the KEY SHARE lock every insert of a row
        that references the tender takes for its foreign key, so two
        transactions that each inserted such a row and then bumped (two
        approvals on one bid, each with its audit row) each waited on the
        other's KEY SHARE: a deadlock. Nothing deletes a tender or changes
        its id, the only writes FOR NO KEY UPDATE would let a key share
        through.

        populate_existing (plan item 59): a caller that read the tender
        before bumping (approve, override) already has it in the session,
        and without it the locked read left that copy as it was. A bump that
        committed in between was then counted over: `+= 1` on the stale
        value wrote the version the other transaction had already written.
        The same instance is refreshed in place, so set_knowledge_selection
        still sees the increment on the tender it holds. A change to that
        instance not yet written is kept: the locked read is a query, and the
        session's autoflush (on; db/session.py leaves it at its default)
        writes pending changes before the query runs, so the row read back
        already has them.
        """
        tender = await self._session.get(
            Tender, tender_id, with_for_update={"key_share": True}, populate_existing=True
        )
        if tender is None:
            raise ValueError(f"Tender {tender_id} not found")
        tender.state_version += 1
        await self._session.flush()
        self._bumped_in_transaction.add(tender_id)

    def forget_bumps(self) -> None:
        """Called by UnitOfWork.commit() and rollback(): the transaction the
        bumps belonged to is over."""
        self._bumped_in_transaction.clear()
