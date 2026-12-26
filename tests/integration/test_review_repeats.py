"""PR 55 (decision 0151): the four review writers write a row only for a
change, as PR 52's writers do.

- A requirement's confirm, edit and set aside (patch_requirement): the same
  request again writes nothing; with a note it writes the note's row and
  changes nothing; a second set aside keeps the first time.
- A split (split_requirement): the wording the person saw is compared,
  exactly, with what is stored, under the locks, so a second click and a
  split of changed wording are refused with nothing written.
- A submission item's status (patch_submission_item) and a finding's
  resolve (redteam_service.resolve_finding): read under the row lock, so a
  repeat writes nothing and of two requests at once the second is judged
  against what the first committed.

The two-at-once tests use no sleeps: the first writer is held inside its
transaction, the second is started and the test waits until Postgres shows
it waiting on a lock (tests/integration/_lock_waits.py).

Restore is tests/integration/test_requirement_restore.py. Real Postgres;
every value is fake.
"""

import asyncio
import uuid

import pytest
from _lock_waits import first_then_second, pause_once
from review_world import TEXT, audit_rows, bid, requirement, requirement_count, stored, version
from sqlalchemy import select
from tenderos_backend.core.unset import UNSET, Maybe
from tenderos_backend.db.models.redteam import RedteamFinding
from tenderos_backend.db.models.requirement import SubmissionItem
from tenderos_backend.db.repositories.redteam import RedteamRepository
from tenderos_backend.db.repositories.requirements import RequirementRepository
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import redteam_service, requirement_service
from tenderos_backend.domain.services.redteam_checks import RedteamFindingDraft
from tenderos_backend.domain.services.requirement_service import RequirementTextChangedError

pytestmark = pytest.mark.asyncio

NOTE = "Checked against clause 4.2."


async def _patch(world: dict, requirement_id: uuid.UUID, **changes):
    return await requirement_service.patch_requirement(
        requirement_id, world["org"], world["actor"], **changes
    )


def _actions(rows) -> list[str]:
    return [row.action for row in rows]


# ----------------------------------------------------------------------
# Confirm, edit, set aside
# ----------------------------------------------------------------------


async def test_a_second_confirm_writes_nothing():
    world = await bid()
    requirement_id = await requirement(world)

    first = await _patch(world, requirement_id, action="confirm")
    again = await _patch(world, requirement_id, action="confirm")
    bare = await _patch(world, requirement_id)

    assert first.human_reviewed is True
    assert (again.id, again.human_reviewed) == (requirement_id, True)
    assert bare.id == requirement_id
    rows = await audit_rows(requirement_id)
    assert _actions(rows) == ["requirement_confirm"]
    assert (rows[0].before["human_reviewed"], rows[0].after["human_reviewed"]) == (False, True)


async def test_a_repeat_with_a_note_writes_the_note_and_changes_nothing():
    """D6: the note is the thing recorded."""
    world = await bid()
    requirement_id = await requirement(world)
    await _patch(world, requirement_id, action="confirm")
    start = await version(world["tender"])

    await _patch(world, requirement_id, action="confirm", notes=NOTE)

    rows = await audit_rows(requirement_id)
    assert _actions(rows) == ["requirement_confirm", "requirement_confirm"]
    assert rows[1].before == rows[1].after
    assert rows[1].event_metadata == {"notes": NOTE}
    assert await version(world["tender"]) == start


@pytest.mark.parametrize("blank", ["", "   ", "\t\n"])
async def test_a_blank_note_is_no_note(blank: str):
    world = await bid()
    requirement_id = await requirement(world)
    await _patch(world, requirement_id, action="confirm")

    await _patch(world, requirement_id, action="confirm", notes=blank)

    assert _actions(await audit_rows(requirement_id)) == ["requirement_confirm"]


async def test_the_same_edit_again_writes_nothing_and_bumps_nothing():
    world = await bid()
    requirement_id = await requirement(world)
    edit = {
        "requirement_text": "The bidder shall have twelve years of experience.",
        "category": "eligibility",
        "mandatory": False,
    }
    start = await version(world["tender"])

    await _patch(world, requirement_id, **edit)
    after_first = await version(world["tender"])
    answered = await _patch(world, requirement_id, **edit)

    assert after_first == start + 1, "the category and the flag are on the graph"
    assert await version(world["tender"]) == after_first
    assert (answered.requirement_text, answered.category, answered.mandatory) == (
        edit["requirement_text"],
        "eligibility",
        False,
    )
    assert _actions(await audit_rows(requirement_id)) == ["requirement_edit"]

    # With a note: the note's row, and still no version.
    await _patch(world, requirement_id, notes=NOTE, **edit)
    rows = await audit_rows(requirement_id)
    assert _actions(rows) == ["requirement_edit", "requirement_edit"]
    assert rows[1].before == rows[1].after
    assert await version(world["tender"]) == after_first


async def test_a_second_set_aside_keeps_the_first_time():
    world = await bid()
    requirement_id = await requirement(world)
    start = await version(world["tender"])

    first = await _patch(world, requirement_id, action="reject")
    set_aside_at = first.rejected_at
    again = await _patch(world, requirement_id, action="reject")

    assert set_aside_at is not None
    assert again.rejected_at == set_aside_at
    assert (await stored(requirement_id)).rejected_at == set_aside_at
    assert _actions(await audit_rows(requirement_id)) == ["requirement_reject"]
    assert await version(world["tender"]) == start + 1

    # With a note: the note's row, the first time still kept, no version.
    noted = await _patch(world, requirement_id, action="reject", notes=NOTE)
    rows = await audit_rows(requirement_id)
    assert noted.rejected_at == set_aside_at
    assert _actions(rows) == ["requirement_reject", "requirement_reject"]
    assert rows[1].after["rejected_at"] == set_aside_at.isoformat()
    assert (await stored(requirement_id)).rejected_at == set_aside_at
    assert await version(world["tender"]) == start + 1


# ----------------------------------------------------------------------
# Split
# ----------------------------------------------------------------------

PARTS = [
    {"requirement_text": "The bidder shall have ten years in roads."},
    {"requirement_text": "The bidder shall have ten years in bridges."},
]


async def _split(world: dict, requirement_id: uuid.UUID, expected_text: str):
    return await requirement_service.split_requirement(
        requirement_id, PARTS, world["org"], world["actor"], expected_text=expected_text
    )


@pytest.mark.parametrize(
    "seen",
    [
        "The bidder shall have nine years of experience.",
        # Exact, not normalised: the words the person read, character for
        # character.
        TEXT.lower(),
        TEXT + " ",
        TEXT.rstrip("."),
    ],
)
async def test_a_split_of_wording_the_requirement_no_longer_has_is_refused(seen: str):
    world = await bid()
    requirement_id = await requirement(world)
    start = await version(world["tender"])

    with pytest.raises(RequirementTextChangedError):
        await _split(world, requirement_id, seen)

    assert (await stored(requirement_id)).requirement_text == TEXT
    assert await requirement_count(world["tender"]) == 1
    assert await audit_rows(requirement_id) == []
    assert await version(world["tender"]) == start


async def test_a_second_click_of_a_split_is_refused():
    """The first split rewrote the original to its first part, so the same
    request no longer matches."""
    world = await bid()
    requirement_id = await requirement(world)

    parts = await _split(world, requirement_id, TEXT)
    with pytest.raises(RequirementTextChangedError):
        await _split(world, requirement_id, TEXT)

    assert len(parts) == 2
    assert await requirement_count(world["tender"]) == 2
    assert len(await audit_rows(requirement_id)) == 1


async def test_two_splits_at_once_make_the_parts_once(monkeypatch):
    """The first split is held after rewriting the original, before it
    commits. The second, sent with the same wording, waits for it and is
    then judged against the wording the first one stored."""
    world = await bid()
    requirement_id = await requirement(world)
    reached, release = pause_once(monkeypatch, RequirementRepository, "update_fields", after=True)

    first, second, waiting_sql = await first_then_second(
        asyncio.create_task(_split(world, requirement_id, TEXT)),
        reached,
        release,
        lambda: _split(world, requirement_id, TEXT),
        "the second split did not wait for the first",
    )

    assert any("pg_advisory_xact_lock" in sql for sql in waiting_sql), waiting_sql
    assert isinstance(first, list) and len(first) == 2, first
    assert isinstance(second, RequirementTextChangedError), second
    assert await requirement_count(world["tender"]) == 2


# ----------------------------------------------------------------------
# A submission item's status
# ----------------------------------------------------------------------


async def _item(world: dict) -> uuid.UUID:
    async with UnitOfWork() as uow:
        item = await uow.requirements.create_submission_item(
            world["tender"], "Signed cover letter", True, uuid.uuid4().hex
        )
        await uow.commit()
        return item.id


async def _tick(
    world: dict, item_id: uuid.UUID, status: str, document: Maybe[uuid.UUID | None] = UNSET
):
    return await requirement_service.patch_submission_item(
        item_id, world["org"], world["actor"], status, document
    )


async def _item_state(item_id: uuid.UUID) -> tuple[str, uuid.UUID | None]:
    async with get_session() as session:
        item = (
            await session.execute(select(SubmissionItem).where(SubmissionItem.id == item_id))
        ).scalar_one()
        return item.status, item.matched_document_id


async def _document(world: dict) -> uuid.UUID:
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="other",
            filename="cover-letter.pdf",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/pdf",
            file_size_bytes=10,
            tender_id=world["tender"],
        )
        await uow.commit()
        return document.id


async def test_the_same_status_again_writes_nothing():
    world = await bid()
    item_id = await _item(world)
    document_id = await _document(world)

    await _tick(world, item_id, "present", document_id)
    again = await _tick(world, item_id, "present", document_id)
    # No document in the request means "leave it": still a repeat.
    left = await _tick(world, item_id, "present")

    assert (again.status, left.status) == ("present", "present")
    assert await _item_state(item_id) == ("present", document_id)
    rows = await audit_rows(item_id)
    assert _actions(rows) == ["submission_item_status_change"]
    assert (rows[0].before["status"], rows[0].after["status"]) == ("missing", "present")

    # A status the item does not have is a change.
    await _tick(world, item_id, "needs_review")
    rows = await audit_rows(item_id)
    assert [(r.before["status"], r.after["status"]) for r in rows] == [
        ("missing", "present"),
        ("present", "needs_review"),
    ]
    assert await _item_state(item_id) == ("needs_review", document_id)


async def test_taking_the_file_off_is_one_change_with_its_before_and_after():
    """Null takes the file off, and so does a status that holds none, in the
    same write: one audit row, which says what the item held. The same
    request again writes nothing, and none of it moves the bid."""
    world = await bid()
    item_id = await _item(world)
    document_id = await _document(world)
    start = await version(world["tender"])
    await _tick(world, item_id, "present", document_id)

    await _tick(world, item_id, "present", None)
    await _tick(world, item_id, "present", None)
    await _tick(world, item_id, "present", document_id)
    await _tick(world, item_id, "not_applicable")
    await _tick(world, item_id, "not_applicable", None)

    held = {"status": "present", "matched_document_id": str(document_id)}
    on_paper = {"status": "present", "matched_document_id": None}
    assert [(r.before, r.after) for r in (await audit_rows(item_id))[1:]] == [
        (held, on_paper),
        (on_paper, held),
        (held, {"status": "not_applicable", "matched_document_id": None}),
    ]
    assert await _item_state(item_id) == ("not_applicable", None)
    assert await version(world["tender"]) == start


async def test_an_older_row_that_holds_a_file_it_should_not_is_corrected_by_the_same_status():
    """A row from before this rule: not needed, and still matched, so its
    file is in the pack. Marking it not needed again is a change."""
    world = await bid()
    item_id = await _item(world)
    document_id = await _document(world)
    async with UnitOfWork() as uow:
        await uow.requirements.update_submission_item(
            item_id, status="not_applicable", matched_document_id=document_id
        )
        await uow.commit()

    await _tick(world, item_id, "not_applicable")

    assert await _item_state(item_id) == ("not_applicable", None)
    assert _actions(await audit_rows(item_id)) == ["submission_item_status_change"]


async def test_the_service_refuses_a_file_with_a_status_that_holds_none():
    """The request schema refuses it first; a caller past the schema is
    refused too, with nothing written."""
    world = await bid()
    item_id = await _item(world)
    document_id = await _document(world)

    with pytest.raises(ValueError, match="holds no file"):
        await _tick(world, item_id, "not_applicable", document_id)

    assert await _item_state(item_id) == ("missing", None)
    assert await audit_rows(item_id) == []


async def test_an_item_that_starts_missing_marked_missing_writes_nothing():
    world = await bid()
    item_id = await _item(world)

    await _tick(world, item_id, "missing")

    assert await audit_rows(item_id) == []


async def test_two_status_writes_at_once_are_both_recorded(monkeypatch):
    """The first sets "present" and is held before it commits. The second
    asks for "missing", what the item said before the first: judged against
    a read from before the first one, it would look like a repeat and write
    nothing. It waits on the item's row, reads "present", and is a change."""
    world = await bid()
    item_id = await _item(world)
    reached, release = pause_once(
        monkeypatch, RequirementRepository, "update_submission_item", after=True
    )

    first, second, waiting_sql = await first_then_second(
        asyncio.create_task(_tick(world, item_id, "present")),
        reached,
        release,
        lambda: _tick(world, item_id, "missing"),
        "the second status write did not wait for the first",
    )

    assert any("submission_items" in sql and "FOR NO KEY UPDATE" in sql for sql in waiting_sql), (
        waiting_sql
    )
    assert (first.status, second.status) == ("present", "missing")
    assert [(r.before["status"], r.after["status"]) for r in await audit_rows(item_id)] == [
        ("missing", "present"),
        ("present", "missing"),
    ]
    assert (await _item_state(item_id))[0] == "missing"


# ----------------------------------------------------------------------
# A finding's resolve
# ----------------------------------------------------------------------


async def _finding(world: dict, *, retired_by_system: bool = False) -> uuid.UUID:
    draft = RedteamFindingDraft(
        target_type="requirement",
        target_id=uuid.uuid4(),
        finding_category="unsupported_claim",
        severity="major",
        finding_text="A claim cites nothing.",
        violated_condition="claim_has_evidence",
    )
    async with UnitOfWork() as uow:
        finding = await redteam_service.persist_finding_draft(uow, world["tender"], draft)
        if retired_by_system:
            await uow.redteam.auto_retire_undetected_findings(world["tender"], [])
        await uow.commit()
        return finding.id


async def _finding_state(finding_id: uuid.UUID) -> dict:
    async with get_session() as session:
        finding = (
            await session.execute(select(RedteamFinding).where(RedteamFinding.id == finding_id))
        ).scalar_one()
        return {
            "resolved": finding.resolved,
            "resolution_note": finding.resolution_note,
            "resolution_source": finding.resolution_source,
        }


def _by_a_person(note: str | None) -> dict:
    return {"resolved": True, "resolution_note": note, "resolution_source": "human"}


async def test_the_same_resolve_again_writes_nothing_and_a_new_note_is_a_change():
    world = await bid()
    finding_id = await _finding(world)

    await redteam_service.resolve_finding(finding_id, world["actor"], "Fixed in section 3.")
    again = await redteam_service.resolve_finding(finding_id, world["actor"], "Fixed in section 3.")

    assert again.resolved is True
    rows = await audit_rows(finding_id)
    assert _actions(rows) == ["redteam_finding_resolve"]
    assert rows[0].before == {
        "resolved": False,
        "resolution_note": None,
        "resolution_source": None,
    }
    assert rows[0].after == _by_a_person("Fixed in section 3.")

    await redteam_service.resolve_finding(finding_id, world["actor"], "Fixed in section 4.")
    rows = await audit_rows(finding_id)
    assert [r.after for r in rows] == [
        _by_a_person("Fixed in section 3."),
        _by_a_person("Fixed in section 4."),
    ]
    assert rows[1].before == _by_a_person("Fixed in section 3.")
    assert await _finding_state(finding_id) == _by_a_person("Fixed in section 4.")


async def test_a_person_resolving_what_the_system_retired_is_a_change():
    """Resolved is already true; who resolved it is what changes. The row
    says so, and the same person's repeat then writes nothing."""
    world = await bid()
    finding_id = await _finding(world, retired_by_system=True)
    retired = await _finding_state(finding_id)
    assert (retired["resolved"], retired["resolution_source"]) == (True, "system")

    await redteam_service.resolve_finding(finding_id, world["actor"], retired["resolution_note"])
    await redteam_service.resolve_finding(finding_id, world["actor"], retired["resolution_note"])

    rows = await audit_rows(finding_id)
    assert _actions(rows) == ["redteam_finding_resolve"]
    assert rows[0].before == retired
    assert rows[0].after == _by_a_person(retired["resolution_note"])
    assert (await _finding_state(finding_id))["resolution_source"] == "human"


async def test_two_resolves_at_once_each_record_what_they_changed(monkeypatch):
    """The first resolve is held before it commits. The second waits on the
    finding's row and takes its "before" from what the first committed, so
    its row says the note it replaced, not the open finding it never saw."""
    world = await bid()
    finding_id = await _finding(world)
    reached, release = pause_once(monkeypatch, RedteamRepository, "resolve_finding", after=True)

    first, second, waiting_sql = await first_then_second(
        asyncio.create_task(redteam_service.resolve_finding(finding_id, world["actor"], "First.")),
        reached,
        release,
        lambda: redteam_service.resolve_finding(finding_id, world["actor"], "Second."),
        "the second resolve did not wait for the first",
    )

    assert any("redteam_findings" in sql and "FOR NO KEY UPDATE" in sql for sql in waiting_sql), (
        waiting_sql
    )
    assert (first.resolution_note, second.resolution_note) == ("First.", "Second.")
    rows = await audit_rows(finding_id)
    assert [r.after for r in rows] == [_by_a_person("First."), _by_a_person("Second.")]
    assert rows[1].before == _by_a_person("First.")
    assert await _finding_state(finding_id) == _by_a_person("Second.")
