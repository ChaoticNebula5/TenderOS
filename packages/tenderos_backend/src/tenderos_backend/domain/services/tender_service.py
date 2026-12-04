import uuid
from collections.abc import Awaitable, Callable
from datetime import date, datetime
from decimal import Decimal

from tenderos_backend.core.bid_facts import Due
from tenderos_backend.core.ist import ist_date
from tenderos_backend.core.unset import UNSET, Maybe
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import (
    AGGREGATE_TENDER,
    EVENT_TENDER_CREATED,
    tender_created_idempotency_key,
    tender_created_payload,
)
from tenderos_backend.domain.history import TENDER_DETAILS_EDIT, TENDER_STATUS_ACTIONS


async def create_tender(
    organization_id: uuid.UUID,
    name: str,
    created_by: uuid.UUID,
    client_name: str | None = None,
    tender_number: str | None = None,
    estimated_value: Decimal | None = None,
    due: Due | None = None,
    before_commit: Callable[[UnitOfWork, Tender], Awaitable[None]] | None = None,
) -> Tender:
    """Create a tender and, in the same transaction, an outbox event announcing it.

    Per Build Guide Part C1's state-version invariant list, tender creation is NOT
    a graph-relevant mutation (that list is knowledge selection / evidence /
    compliance / role assignment / proposal claim / amendment impact changes only)
    - so state_version is intentionally left untouched here.

    before_commit (plan item 21) runs last inside the transaction, with the
    tender flushed: the route completes its idempotency record there, so the
    tender and its replayable response commit together. If it raises, nothing
    is created.
    """
    async with UnitOfWork() as uow:
        tender = await uow.tenders.create(
            organization_id=organization_id,
            name=name,
            client_name=client_name,
            created_by=created_by,
            tender_number=tender_number,
            estimated_value=estimated_value,
            submission_due_at=due.at if due else None,
            due_time_set=due.time_set if due else False,
        )
        await uow.outbox.create(
            aggregate_type=AGGREGATE_TENDER,
            aggregate_id=tender.id,
            event_type=EVENT_TENDER_CREATED,
            payload=tender_created_payload(tender.id, organization_id, name),
            idempotency_key=tender_created_idempotency_key(tender.id),
        )
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(created_by),
            action="create_tender",
            tender_id=tender.id,
            target_type="tender",
            target_id=tender.id,
        )
        if before_commit is not None:
            await before_commit(uow, tender)
        await uow.commit()
        return tender


async def list_tenders(organization_id: uuid.UUID, state: str = "all") -> list[Tender]:
    """PR 51: open, closed or all of the organization's bids, closest due
    first (TenderRepository.list_for_organization)."""
    async with UnitOfWork() as uow:
        return await uow.tenders.list_for_organization(organization_id, state)


async def get_tender(tender_id: uuid.UUID) -> Tender | None:
    async with UnitOfWork() as uow:
        return await uow.tenders.get(tender_id)


async def update_tender(
    tender_id: uuid.UUID,
    *,
    actor_user_id: uuid.UUID,
    name: str | None = None,
    status: str | None = None,
    client_name: Maybe[str | None] = UNSET,
    tender_number: Maybe[str | None] = UNSET,
    estimated_value: Maybe[Decimal | None] = UNSET,
    due: Maybe[Due | None] = UNSET,
) -> Tender | None:
    """name and status: None leaves them alone. The rest: UNSET leaves a
    field alone and None clears it (PR 50, decision 0146; the route passes
    UNSET for a field the request did not send).

    PR 52 (decision 0148): audited for the bid's history. A changed status
    is its own action per status (TENDER_STATUS_ACTIONS), so history reads
    "marked the bid submitted" from the action, never from an after value;
    any other changed fact is one TENDER_DETAILS_EDIT row. Only a field
    that actually changed counts: a PATCH that changes nothing writes no
    row. actor_user_id is required, so no edit goes unaudited."""
    async with UnitOfWork() as uow:
        # Plan item 59, fix 7: locked before the comparison below, so a
        # second edit of the bid waits for this one and compares with what it
        # committed. Unlocked, a second edit setting a field back read the old
        # value, wrote nothing (no net change) and did not bump: its edit was
        # lost. FOR NO KEY UPDATE (get_for_update), the lock the bump takes
        # again below, so nothing is upgraded.
        current = await uow.tenders.get_for_update(tender_id)
        if current is None:
            return None
        # The bid's graph node carries its name, status and submission date
        # (the expired-certification check compares against the date); the
        # client name is not projected (plan item 95). PR 50: the node's
        # date is the due time's IST calendar date, so only a change of that
        # date bumps; a new time on the same IST day changes nothing the
        # graph holds. The tender number and the estimate are not projected
        # and nothing derived reads them, so they never bump: a bump would
        # only make the graph stale, void the red-team pass and stop an
        # open final gate, for a corrected typo. Bumped before the
        # update, not after: update() refreshes the row so the route can read
        # updated_at after this session closes, and a later flush would
        # expire it again.
        if (
            (name is not None and name != current.name)
            or (due is not UNSET and _due_date(due) != _stored_due_date(current))
            or (status is not None and status != current.status)
        ):
            await uow.tenders.bump_state_version(tender_id)
        # Read before update(), which writes these same attributes.
        changed = _changed_details(
            current,
            name=name,
            client_name=client_name,
            tender_number=tender_number,
            estimated_value=estimated_value,
            due=due,
        )
        previous_status = current.status
        tender = await uow.tenders.update(
            tender_id,
            name=name,
            status=status,
            client_name=client_name,
            tender_number=tender_number,
            estimated_value=estimated_value,
            submission_due_at=UNSET if due is UNSET else (due.at if due else None),
            due_time_set=UNSET if due is UNSET else (due.time_set if due else False),
        )
        if tender is None:
            return None
        if status is not None and status != previous_status:
            await uow.audit.create(
                organization_id=tender.organization_id,
                actor_type="user",
                actor_id=str(actor_user_id),
                action=TENDER_STATUS_ACTIONS[status],
                tender_id=tender.id,
                target_type="tender",
                target_id=tender.id,
                before={"status": previous_status},
                after={"status": status},
            )
        if changed:
            await uow.audit.create(
                organization_id=tender.organization_id,
                actor_type="user",
                actor_id=str(actor_user_id),
                action=TENDER_DETAILS_EDIT,
                tender_id=tender.id,
                target_type="tender",
                target_id=tender.id,
                before={field: old for field, (old, _) in changed.items()},
                after={field: new for field, (_, new) in changed.items()},
            )
        await uow.commit()
        return tender


type _Stored = str | bool | None


def _stored(value: str | Decimal | datetime | bool | None) -> _Stored:
    """A fact as the audit row's JSON holds it: an amount as its plain
    digits (never an exponent), an instant in ISO 8601."""
    if isinstance(value, Decimal):
        return format(value, "f")
    if isinstance(value, datetime):
        return value.isoformat()
    return value


def _changed_details(
    current: Tender,
    *,
    name: str | None,
    client_name: Maybe[str | None],
    tender_number: Maybe[str | None],
    estimated_value: Maybe[Decimal | None],
    due: Maybe[Due | None],
) -> dict[str, tuple[_Stored, _Stored]]:
    """Each bid fact other than the status that this edit changes, as
    (before, after). A field not sent (None for the name, UNSET for the
    rest), or sent with the value it already has, is left out. An estimate
    compares as a number, so 1500000.5 and 1500000.50 are no change."""
    changes: dict[str, tuple[_Stored, _Stored]] = {}
    if name is not None and name != current.name:
        changes["name"] = (current.name, name)
    if client_name is not UNSET and client_name != current.client_name:
        changes["client_name"] = (current.client_name, client_name)
    if tender_number is not UNSET and tender_number != current.tender_number:
        changes["tender_number"] = (current.tender_number, tender_number)
    if estimated_value is not UNSET and estimated_value != current.estimated_value:
        changes["estimated_value"] = (
            _stored(current.estimated_value),
            _stored(estimated_value),
        )
    if due is not UNSET:
        new_at = due.at if due is not None else None
        new_time_set = due.time_set if due is not None else False
        if (new_at, new_time_set) != (current.submission_due_at, current.due_time_set):
            changes["submission_due_at"] = (
                _stored(current.submission_due_at),
                _stored(new_at),
            )
    return changes


def _due_date(due: Due | None) -> date | None:
    """The IST calendar date a due gives the graph's Tender node."""
    return ist_date(due.at) if due is not None else None


def _stored_due_date(tender: Tender) -> date | None:
    return ist_date(tender.submission_due_at) if tender.submission_due_at else None
