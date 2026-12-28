"""PR 55 (decision 0151): a requirement that was set aside is restored.

- Restore clears rejected_at, puts human_reviewed back to what it was before
  the set aside (which itself sets it), and nothing else; moves the bid's
  state version once, writes one requirement_restore row, and the bid's
  history shows it. So a doubtful requirement set aside by mistake asks for a
  look again when it is back.
- A restore that changes nothing (already live, or restored twice) writes
  nothing and moves no version; with a note it writes the note's row.
- Set aside and restore change which requirements are live, so each takes
  the bid's requirement-set lock first: held by a merge, each waits for it.
- Set aside before compliance ran, then restored: it has no compliance
  entry, so readiness says it has not been checked (a blocker when it is
  mandatory, a count either way) and compliance_checked is false.
- Set aside after compliance ran, then restored: its entry is as it was and
  counts in readiness again.

Who may restore is tests/route/test_requirement_restore_routes.py. Real
Postgres; readiness on an unprojected graph, so only the categories each
test names are read. Every value is fake.
"""

import asyncio
import uuid
from datetime import UTC, datetime

import pytest
from _lock_waits import first_then_second, pause_once
from readiness_facts import blockers_of, sentences
from review_world import TEXT, audit_rows, bid, requirement, stored, version
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.core.enums import Role
from tenderos_backend.db.repositories.requirements import RequirementRepository
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import readiness_blockers as rb
from tenderos_backend.domain.requirement_look import needs_look
from tenderos_backend.domain.services import (
    history_service,
    readiness_service,
    requirement_service,
)
from tenderos_backend.domain.services.compliance_service import (
    SufficiencyResult,
    persist_compliance_decision,
)

pytestmark = pytest.mark.asyncio

NOTE = "The client confirmed this clause applies."


async def _patch(world: dict, requirement_id: uuid.UUID, **changes):
    return await requirement_service.patch_requirement(
        requirement_id, world["org"], world["actor"], **changes
    )


def _actions(rows) -> list[str]:
    return [row.action for row in rows]


async def _set_aside(world: dict, *, mandatory: bool = True) -> uuid.UUID:
    requirement_id = await requirement(world, mandatory=mandatory)
    await _patch(world, requirement_id, action="reject")
    return requirement_id


async def test_restore_clears_the_set_aside_time_and_the_look_the_set_aside_recorded():
    world = await bid()
    requirement_id = await _set_aside(world)
    before = await stored(requirement_id)
    start = await version(world["tender"])

    restored = await _patch(world, requirement_id, action="restore")

    assert restored.rejected_at is None
    after = await stored(requirement_id)
    assert after.rejected_at is None
    # Nobody had looked at it before it was set aside.
    assert (before.human_reviewed, after.human_reviewed) == (True, False)
    assert (needs_look(before), needs_look(after)) == (None, "not_checked")
    for field in (
        "requirement_text",
        "normalized_text",
        "category",
        "mandatory",
        "verified",
        "verification_checked_at",
        "display_code",
        "source_chunk_id",
        "content_fingerprint",
    ):
        assert getattr(after, field) == getattr(before, field), field
    assert await version(world["tender"]) == start + 1

    rows = await audit_rows(requirement_id)
    assert _actions(rows) == ["requirement_reject", "requirement_restore"]
    assert before.rejected_at is not None
    assert rows[1].before["rejected_at"] == before.rejected_at.isoformat()
    assert rows[1].after["rejected_at"] is None
    assert (rows[1].actor_type, rows[1].actor_id) == ("user", str(world["actor"]))
    assert (rows[1].before["human_reviewed"], rows[1].after["human_reviewed"]) == (True, False)


async def test_a_look_from_before_the_set_aside_is_kept_by_the_restore():
    world = await bid()
    requirement_id = await requirement(world)
    await _patch(world, requirement_id, action="confirm")
    await _patch(world, requirement_id, action="reject")

    restored = await _patch(world, requirement_id, action="restore")

    assert restored.human_reviewed is True
    assert needs_look(await stored(requirement_id)) is None


async def test_a_set_aside_repeated_with_a_note_is_not_what_the_restore_goes_back_to():
    """The second set aside changed nothing and is stored for its note. Its
    own `before` is the set-aside state, looked at included, so it is passed
    over for the one that set the requirement aside."""
    world = await bid()
    requirement_id = await _set_aside(world)
    await _patch(world, requirement_id, action="reject", notes=NOTE)
    rows = await audit_rows(requirement_id)
    assert _actions(rows) == ["requirement_reject", "requirement_reject"], "the premise"
    assert rows[1].before["human_reviewed"] is True, "the premise"

    restored = await _patch(world, requirement_id, action="restore")

    assert restored.human_reviewed is False


async def test_each_restore_goes_back_to_its_own_set_aside():
    """Set aside twice, looked at in between: the newest set aside is the one
    undone, so the look in between is kept."""
    world = await bid()
    requirement_id = await _set_aside(world)
    first = await _patch(world, requirement_id, action="restore")
    assert first.human_reviewed is False
    await _patch(world, requirement_id, action="confirm")
    await _patch(world, requirement_id, action="reject")

    second = await _patch(world, requirement_id, action="restore")

    assert second.human_reviewed is True


async def test_a_requirement_set_aside_with_no_record_comes_back_as_looked_at():
    """As every restore did before: nothing says what it was."""
    world = await bid()
    requirement_id = await requirement(world)
    async with UnitOfWork() as uow:
        await uow.requirements.update_fields(
            requirement_id, rejected_at=datetime.now(UTC), human_reviewed=False
        )
        await uow.commit()

    restored = await _patch(world, requirement_id, action="restore")

    assert (restored.rejected_at, restored.human_reviewed) == (None, True)


async def test_restore_ignores_field_edits_sent_with_it():
    world = await bid()
    requirement_id = await _set_aside(world)

    await _patch(
        world,
        requirement_id,
        action="restore",
        requirement_text="Other words.",
        category="eligibility",
        mandatory=False,
    )

    after = await stored(requirement_id)
    assert (after.requirement_text, after.category, after.mandatory) == (TEXT, "experience", True)
    assert after.rejected_at is None


async def test_the_bids_history_shows_the_restore():
    world = await bid()
    requirement_id = await _set_aside(world)
    await _patch(world, requirement_id, action="restore")

    page = await history_service.bid_history(world["tender"], world["org"], Role.ADMIN, None, 20)

    requirements = [entry for entry in page.entries if entry.family == "requirements"]
    assert len(requirements) == 1, [entry.counts for entry in page.entries]
    assert requirements[0].counts == {"requirement_set_aside": 1, "requirement_restored": 1}


async def test_a_second_restore_writes_nothing_and_bumps_nothing():
    world = await bid()
    requirement_id = await _set_aside(world)
    await _patch(world, requirement_id, action="restore")
    start = await version(world["tender"])

    again = await _patch(world, requirement_id, action="restore")

    assert (again.id, again.rejected_at) == (requirement_id, None)
    assert _actions(await audit_rows(requirement_id)) == [
        "requirement_reject",
        "requirement_restore",
    ]
    assert await version(world["tender"]) == start

    # With a note: the note's row, nothing changed, no version (D6).
    await _patch(world, requirement_id, action="restore", notes=NOTE)
    rows = await audit_rows(requirement_id)
    assert _actions(rows)[-1] == "requirement_restore" and len(rows) == 3
    assert rows[2].before == rows[2].after
    assert rows[2].event_metadata == {"notes": NOTE}
    assert await version(world["tender"]) == start


async def test_restoring_a_requirement_nobody_set_aside_leaves_it_as_it_is():
    """Not even its reviewed flag moves: nobody reviewed it."""
    world = await bid()
    requirement_id = await requirement(world)
    start = await version(world["tender"])

    answered = await _patch(world, requirement_id, action="restore")

    assert (answered.rejected_at, answered.human_reviewed) == (None, False)
    assert (await stored(requirement_id)).human_reviewed is False
    assert await audit_rows(requirement_id) == []
    assert await version(world["tender"]) == start


@pytest.mark.parametrize("action", ["restore", "reject"])
async def test_a_change_of_which_requirements_are_live_waits_for_the_requirement_set_lock(
    monkeypatch, action: str
):
    """A merge of two other requirements is held after moving their keys,
    before it commits: it holds the bid's requirement-set lock and no row of
    the third requirement. A restore (or a set aside) of the third waits."""
    world = await bid()
    kept = await requirement(world, "The bidder shall be registered for VAT.")
    merged_away = await requirement(world, "The bidder shall hold a tax clearance certificate.")
    third = await (_set_aside(world) if action == "restore" else requirement(world))
    reached, release = pause_once(monkeypatch, RequirementRepository, "move_keys", after=True)

    merge, second, waiting_sql = await first_then_second(
        asyncio.create_task(
            requirement_service.merge_requirements(
                [kept, merged_away], "Merged.", "eligibility", True, world["org"], world["actor"]
            )
        ),
        reached,
        release,
        lambda: _patch(world, third, action=action),
        f"the {action} did not wait for the merge",
    )

    assert any("pg_advisory_xact_lock" in sql for sql in waiting_sql), waiting_sql
    assert getattr(merge, "id", None) == kept, merge
    assert (second.rejected_at is None) == (action == "restore"), second
    assert (await stored(third)).rejected_at == second.rejected_at


async def _analysed(requirement_id: uuid.UUID, status: str) -> None:
    await persist_compliance_decision(
        requirement_id,
        ComplianceProposal(status=status, evidence_refs=[], confidence=0.5, reasoning_summary="x"),
        SufficiencyResult(status=status, downgraded=False, reason="test"),
        [],
    )


async def _entry(requirement_id: uuid.UUID) -> tuple:
    async with UnitOfWork() as uow:
        entry = await uow.compliance.get_compliance_entry_by_requirement(requirement_id)
        assert entry is not None
        return (
            entry.id,
            entry.status,
            entry.automated_status,
            entry.decided_by,
            entry.human_approved,
            entry.requirement_changed_at,
            entry.last_evaluated_at,
            entry.updated_at,
        )


@pytest.mark.parametrize("mandatory", [True, False])
async def test_restored_before_compliance_ran_it_reads_as_not_checked(mandatory: bool):
    world = await bid()
    requirement_id = await _set_aside(world, mandatory=mandatory)

    while_set_aside = await readiness_service.evaluate_readiness(world["tender"])
    assert while_set_aside.counts["requirements_not_checked"] == 0
    assert blockers_of(while_set_aside, rb.UNRESOLVED_MANDATORY_REQUIREMENT) == []

    restored = await _patch(world, requirement_id, action="restore")
    result = await readiness_service.evaluate_readiness(world["tender"])

    assert result.counts["requirements_not_checked"] == 1
    assert await requirement_service.compliance_checked_for([requirement_id]) == set()
    blockers = blockers_of(result, rb.UNRESOLVED_MANDATORY_REQUIREMENT)
    if not mandatory:
        # It blocks nothing; the count is what says it.
        assert blockers == []
        assert result.counts["mandatory_requirements_unresolved"] == 0
        return
    assert [(b["reason"], b["target_id"]) for b in blockers] == [
        ("not_checked", str(requirement_id))
    ]
    assert result.counts["mandatory_requirements_unresolved"] == 1
    assert sentences(result, rb.UNRESOLVED_MANDATORY_REQUIREMENT) == [
        # PR 56: one requirement can be checked by itself.
        f"{restored.display_code} is mandatory and has not been checked for compliance yet. "
        "Check it on the Requirements page, or start a new run."
    ]


async def test_restored_after_compliance_ran_its_entry_is_as_it_was_and_counts_again():
    world = await bid()
    requirement_id = await requirement(world)
    await _analysed(requirement_id, "non_compliant")
    entry_before = await _entry(requirement_id)
    await _patch(world, requirement_id, action="reject")

    while_set_aside = await readiness_service.evaluate_readiness(world["tender"])
    assert blockers_of(while_set_aside, rb.MANDATORY_REQUIREMENT_NOT_MET) == []

    await _patch(world, requirement_id, action="restore")
    result = await readiness_service.evaluate_readiness(world["tender"])

    assert await _entry(requirement_id) == entry_before
    assert await requirement_service.compliance_checked_for([requirement_id]) == {requirement_id}
    assert result.counts["requirements_not_checked"] == 0
    assert [b["target_id"] for b in blockers_of(result, rb.MANDATORY_REQUIREMENT_NOT_MET)] == [
        str(requirement_id)
    ]
