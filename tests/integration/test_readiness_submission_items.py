"""Which submission items readiness blocks on, and why: one bid holding an
item in every state an item can be in.

A required document whose file was replaced used to pass: the replace sent
the item to review, readiness blocked only on "missing", and the pack left
the older file out. So a bid could be signed off without it.

The rows are written past the services on purpose: two of these states (an
item still "present" over an older version, and "not needed" with a file)
cannot be made through them any more, and rows from before can hold them.
The same blocker through the real routes is
tests/route/test_readiness_routes.py's. Every value is fake.
"""

import uuid
from datetime import UTC, datetime

import pytest
import review_world
from readiness_facts import blockers_of
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import readiness_blockers as rb
from tenderos_backend.domain.services import readiness_service

pytestmark = pytest.mark.asyncio

MISSING = rb.MISSING_MANDATORY_SUBMISSION_ITEM
REVIEW = rb.SUBMISSION_ITEM_NEEDS_REVIEW

# name -> (mandatory, status, the document it is matched to, the blocker)
ITEMS = {
    "in review, file replaced": (True, "needs_review", "older", (REVIEW, "replaced")),
    "present, file replaced": (True, "present", "older", (REVIEW, "replaced")),
    "in review, file current": (True, "needs_review", "current", (REVIEW, "marked")),
    "in review, no file": (True, "needs_review", None, (REVIEW, "marked")),
    "missing": (True, "missing", None, (MISSING, None)),
    "missing, file replaced": (True, "missing", "older", (MISSING, None)),
    "present, file current": (True, "present", "current", None),
    "present on paper": (True, "present", None, None),
    "not needed, file replaced": (True, "not_applicable", "older", None),
    "optional, in review": (False, "needs_review", "older", None),
    "optional, present, file replaced": (False, "present", "older", None),
}


async def _document(uow: UnitOfWork, tender_id: uuid.UUID, name: str) -> uuid.UUID:
    document = await uow.documents.create(
        side="client",
        doc_type="bidder_document",
        filename=name,
        storage_key=f"test/{uuid.uuid4()}",
        sha256=uuid.uuid4().hex,
        mime_type="application/pdf",
        file_size_bytes=10,
        tender_id=tender_id,
    )
    if name == "older.pdf":
        document.superseded_at = datetime.now(UTC)
    return document.id


async def test_each_required_item_blocks_once_for_the_state_it_is_in():
    world = await review_world.bid()
    async with UnitOfWork() as uow:
        documents = {
            None: None,
            "older": await _document(uow, world["tender"], "older.pdf"),
            "current": await _document(uow, world["tender"], "current.pdf"),
        }
        ids = {}
        for name, (mandatory, status, match, _) in ITEMS.items():
            item = await uow.requirements.create_submission_item(
                world["tender"], name, mandatory, uuid.uuid4().hex
            )
            await uow.requirements.update_submission_item(
                item.id, status=status, matched_document_id=documents[match]
            )
            ids[name] = str(item.id)
        await uow.commit()

    result = await readiness_service.evaluate_readiness(world["tender"])

    names = {item_id: name for name, item_id in ids.items()}
    # A list for each item, so an item with two blockers would show.
    found: dict[str, list] = {}
    for b in (*blockers_of(result, MISSING), *blockers_of(result, REVIEW)):
        assert (b["target_type"], b["labels"]) == (
            "submission_item",
            {"item_name": names[b["target_id"]]},
        )
        found.setdefault(names[b["target_id"]], []).append((b["category"], b["reason"]))
    assert found == {name: [row[3]] for name, row in ITEMS.items() if row[3] is not None}
    # What state the item is in, and never who put it there.
    assert all(b["decision_kind"] is None for b in blockers_of(result, REVIEW))
    assert result.counts["submission_items_need_review"] == 4
    assert result.counts["missing_submission_artefacts"] == 2
    assert result.ready is False
