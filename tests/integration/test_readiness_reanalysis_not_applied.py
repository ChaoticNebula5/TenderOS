"""Plan item 124 (the user's addition): readiness's reanalysis_not_applied
blocker. A knowledge selection change whose reanalysis failed left the
bid's compliance decisions, approvals and claim grounding not reflecting
it; readiness blocks while the item's last ended claim, by state version
then attempt, is a failed one (PR 56: a re-run is a later attempt at the
same state version; its tests are test_reanalysis_rerun.py).

Real readiness on real Postgres and Neo4j (the stale-graph blocker of a
never-projected bid shows too; only this blocker is looked at). Claims are
written as rows in the states the job and the reaper leave them in.
"""

import uuid

import pytest
from _helpers import register_org_and_tender
from sqlalchemy import func
from tenderos_backend.db.models.knowledge import KnowledgeItem, TenderKnowledgeSelection
from tenderos_backend.db.models.reanalysis_claim import ReanalysisClaim
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import readiness_wording
from tenderos_backend.domain.services import readiness_service

pytestmark = pytest.mark.asyncio


async def _bid(label: str) -> tuple[uuid.UUID, uuid.UUID]:
    """A fresh organization's tender. Returns (organization, tender)."""
    email = f"{label}-{uuid.uuid4().hex[:8]}@example.com"
    _registered, tender = await register_org_and_tender(email, f"{email} org", f"{email} tender")
    return tender.organization_id, tender.id


async def _item(organization_id: uuid.UUID, title: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        item = KnowledgeItem(
            organization_id=organization_id,
            item_type="capability",
            title=title,
            content_fingerprint=uuid.uuid4().hex,
        )
        uow.session.add(item)
        await uow.session.flush()
        await uow.commit()
        return item.id


async def _claim(
    tender_id: uuid.UUID, knowledge_item_id: uuid.UUID, state_version: int, status: str
) -> None:
    ended = {
        "running": {},
        "completed": {"completed_at": func.now()},
        "failed": {"failed_at": func.now(), "error_code": "GRAPH_STALE"},
    }[status]
    async with UnitOfWork() as uow:
        uow.session.add(
            ReanalysisClaim(
                tender_id=tender_id,
                knowledge_item_id=knowledge_item_id,
                state_version=state_version,
                status=status,
                claim_token=uuid.uuid4(),
                locked_until=func.now(),
                **ended,
            )
        )
        await uow.commit()


async def _selection(tender_id: uuid.UUID, knowledge_item_id: uuid.UUID, selected: bool) -> None:
    """The bid's selection row as the selection route leaves it."""
    async with UnitOfWork() as uow:
        uow.session.add(
            TenderKnowledgeSelection(
                tender_id=tender_id, knowledge_item_id=knowledge_item_id, selected=selected
            )
        )
        await uow.commit()


async def _not_applied(tender_id: uuid.UUID) -> list[dict]:
    result = await readiness_service.evaluate_readiness(tender_id)
    return [b for b in result.blockers if b["category"] == readiness_service.REANALYSIS_NOT_APPLIED]


# PR 55: the report stores which case this is (the reason) and the item's
# title as a label; the sentence is built when the API answers.
_FAILED = (
    "The change to {name} was not applied to this bid, so compliance answers, approvals and "
    "the proposal's support may not reflect it. "
)


def _sentence(stored: dict) -> str:
    return readiness_wording.render(stored).message


async def test_a_failed_reanalysis_of_a_selected_item_says_so_and_to_apply_it_again():
    """B1. The blocker names the item, says it is selected, and says where
    to apply the change again (PR 56: the re-run; until then the remedy was
    to deselect the item and select it again); a failed claim of another
    bid does not reach this one."""
    org, tender = await _bid("not-applied")
    item = await _item(org, "ISO 27001 certificate")
    await _selection(tender, item, selected=True)
    _other_org, other_tender = await _bid("not-applied-other")
    await _claim(tender, item, 5, "failed")
    await _claim(other_tender, uuid.uuid4(), 5, "failed")

    [blocker] = await _not_applied(tender)

    assert (blocker["target_type"], blocker["target_id"]) == ("knowledge_item", str(item))
    assert blocker["reason"] == "item_selected"
    assert blocker["labels"] == {"item_title": "ISO 27001 certificate"}
    assert _sentence(blocker) == _FAILED.format(name="'ISO 27001 certificate'") + (
        "It is selected for this bid. Apply the change again on the Knowledge selections page."
    )


async def test_a_failed_reanalysis_of_a_deselected_item_says_so_and_to_apply_it_again():
    """B6 (PR 40's review). Someone who deselected the item must end with it
    deselected, so the blocker says which it is. A deselected item keeps its
    row (selected false), so the row's presence alone is not a selection.
    PR 56: applying the change again changes no selection, so the remedy is
    the same sentence either way (it was select, then deselect again)."""
    org, tender = await _bid("not-applied-deselected")
    item = await _item(org, "Past project: harbour dredging")
    await _selection(tender, item, selected=False)
    await _claim(tender, item, 5, "failed")

    [blocker] = await _not_applied(tender)

    assert blocker["reason"] == "item_deselected"
    assert _sentence(blocker) == _FAILED.format(name="'Past project: harbour dredging'") + (
        "It is not selected for this bid. Apply the change again on the Knowledge selections page."
    )


async def test_a_later_completed_reanalysis_of_the_same_item_clears_it():
    """B2."""
    org, tender = await _bid("not-applied-cleared")
    item = await _item(org, "Past project: metro signalling")
    await _claim(tender, item, 5, "failed")
    await _claim(tender, item, 7, "completed")

    assert await _not_applied(tender) == []


async def test_a_completed_reanalysis_of_another_item_does_not_clear_it():
    """B3."""
    org, tender = await _bid("not-applied-other-item")
    failed_item = await _item(org, "Employee: site engineer")
    other_item = await _item(org, "Capability statement")
    await _claim(tender, failed_item, 5, "failed")
    await _claim(tender, other_item, 7, "completed")

    assert [b["target_id"] for b in await _not_applied(tender)] == [str(failed_item)]


async def test_only_a_completed_reanalysis_after_the_failure_clears_it():
    """B4. A completed claim at an earlier version, or a later one still
    running, leaves the failure unapplied."""
    org, tender = await _bid("not-applied-order")
    item = await _item(org, "Employee: project manager")
    await _claim(tender, item, 3, "completed")
    await _claim(tender, item, 5, "failed")
    await _claim(tender, item, 8, "running")

    assert [b["target_id"] for b in await _not_applied(tender)] == [str(item)]


async def test_a_deleted_item_is_its_target_only_and_points_to_the_waiver():
    """B5. A claim's item has no foreign key (it outlives the item). An item
    that no longer exists cannot be selected, so the sentence says the
    change cannot be applied again and that a waiver is the way on (PR 40's
    review). PR 55: the id is the blocker's target and is never shown in a
    sentence (the test was named "...is_named_by_its_id..." while the old
    sentence printed the id)."""
    _org, tender = await _bid("not-applied-deleted")
    gone = uuid.uuid4()
    await _claim(tender, gone, 5, "failed")

    [blocker] = await _not_applied(tender)

    assert (blocker["reason"], blocker["target_id"]) == ("item_gone", str(gone))
    assert blocker["labels"] == {"item_title": None}
    assert str(gone) not in _sentence(blocker)
    assert _sentence(blocker) == (
        "A change to a knowledge item that no longer exists was not applied to this bid, so "
        "compliance answers, approvals and the proposal's support may not reflect it. It "
        "cannot be applied again. To go on, sign off with a waiver and give the reason."
    )
