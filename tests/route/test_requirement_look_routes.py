"""What the requirement reads say for the coming Requirements page: which
requirements need a look, who last reviewed each, and the ones set aside.

- needs_look and the check's two answers, on the list, the single read and a
  write's answer, by the one rule (domain/requirement_look.py); and the
  requirement review's count of them, stored with the review and on the list
  of bids.
- last_review: every kind, who and when, the newest one; null when nobody has
  reviewed it and on a split's later parts. A request for a check is not a
  review.
- GET /tenders/{id}/requirements leaves out the ones set aside unless asked,
  for every role.
- A restore asks for a look again, unless one was given before the set aside.
- Each read costs the same number of statements for 3 requirements as for 30.

Which roles are served the model's sentence is test_check_reasoning_roles.py.
Real routes; every value is fake.
"""

import uuid
from datetime import datetime

import pytest
from citation_seed import chunk_on_new_document, new_bid
from fastapi.testclient import TestClient
from read_world import ROLES
from sqlalchemy import event, select
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import gate_summary_service
from tenderos_backend.orchestration.gates import build_gate_payload

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall deploy a resident engineer."


async def _bid(org_id: str, count: int = 1) -> tuple[str, list[str]]:
    """A bid with `count` mandatory requirements citing one chunk: (tender,
    requirements in display order)."""
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        _, chunk = await chunk_on_new_document(
            uow, kind="rfp", filename="rfp.pdf", text=TEXT, tender_id=tender.id, page_num=3
        )
        ids = []
        for number in range(1, count + 1):
            requirement = await uow.requirements.create(
                tender_id=tender.id,
                display_code=f"STAFF-{number:03d}",
                requirement_text=f"{TEXT[:-1]} for shift {number}.",
                normalized_text=f"{TEXT[:-1].lower()} for shift {number}.",
                category="staffing",
                mandatory=True,
                source_chunk_id=chunk.id,
                content_fingerprint=uuid.uuid4().hex,
            )
            ids.append(str(requirement.id))
        await uow.commit()
        return str(tender.id), ids


async def _check(requirement_id: str, on_page: bool, a_must: bool) -> None:
    async with UnitOfWork() as uow:
        row = await uow.requirements.get(uuid.UUID(requirement_id))
        assert row is not None
        await uow.requirements.set_verdict_for_text(
            row.id,
            judged_text=row.requirement_text,
            judged_chunk_id=row.source_chunk_id,
            supported_by_source=on_page,
            mandatory_language_supported=a_must,
            reasoning=None,
        )
        await uow.commit()


def _get(client: TestClient, path: str, headers: dict):
    response = client.get(path, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _patch(client: TestClient, requirement_id: str, headers: dict, **body) -> dict:
    response = client.patch(f"/requirements/{requirement_id}", json=body, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


# --- needs a look --------------------------------------------------------------


async def test_each_read_says_which_need_a_look_and_why(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id, ids = await _bid(org_id, 6)
    never, not_on_page, not_a_must, matched, older, moved = ids
    await _check(not_on_page, False, True)
    await _check(not_a_must, True, False)
    await _check(matched, True, True)
    async with UnitOfWork() as uow:
        # Checked before the answers were kept, and read from a file that
        # has a newer version.
        await uow.requirements.update_fields(
            uuid.UUID(older), verification_checked_at=datetime.fromisoformat("2026-11-01T09:00Z")
        )
        await uow.requirements.update_fields(
            uuid.UUID(moved),
            source_mark_reason="replaced",
            source_marked_at=datetime.fromisoformat("2026-11-01T09:00Z"),
        )
        await uow.commit()
    expected = {
        never: ("not_checked", None, None),
        not_on_page: ("not_on_page", False, True),
        not_a_must: ("not_mandatory_on_page", True, False),
        matched: (None, True, True),
        older: ("did_not_match", None, None),
        moved: ("source_changed", None, None),
    }

    def said(row: dict) -> tuple:
        return (row["needs_look"], row["supported_by_source"], row["mandatory_language_supported"])

    listed = _get(client, f"/tenders/{tender_id}/requirements", headers)
    assert {row["id"]: said(row) for row in listed} == expected
    for requirement_id, answer in expected.items():
        assert said(_get(client, f"/requirements/{requirement_id}", headers)) == answer
    # The write's own answer, after the person's look.
    assert _patch(client, not_on_page, headers, action="confirm")["needs_look"] is None
    # An edit of the wording is a look too, and undoes the check.
    edited = _patch(client, not_a_must, headers, requirement_text="An engineer shall be there.")
    assert said(edited) == (None, None, None)


async def test_the_reviews_count_is_the_lists_and_is_on_the_list_of_bids(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id, (never, matched, aside) = await _bid(org_id, 3)
    await _check(matched, True, True)
    _patch(client, aside, headers, action="reject")
    async with UnitOfWork() as uow:
        tid = uuid.UUID(tender_id)
        run = await uow.workflow.create_run(
            tender_id=tid, prompt_bundle_version="test", model_config={}
        )
        gate_id = uuid.uuid4()
        summary = await gate_summary_service.requirement_review_summary(uow, tid)
        await uow.gates.create(
            gate_id,
            tid,
            run.id,
            "requirement_review:plan-0",
            "requirement_review",
            build_gate_payload(gate_id, "requirement_review", run.id, targets=[], summary=summary),
        )
        # The list of bids names a review only while the run waits at it.
        await uow.workflow.update_run_status(run.id, "waiting_for_human")
        await uow.commit()

    def counts() -> tuple[int, int, int]:
        (bid,) = _get(client, f"/organizations/{org_id}/tenders", headers)
        gate = _get(client, f"/gates/{gate_id}", headers)
        return (
            bid["open_gate"]["summary"]["needs_look_count"],
            gate["summary"]["needs_look_count"],
            gate["live_summary"]["needs_look_count"],
        )

    listed = _get(client, f"/tenders/{tender_id}/requirements", headers)
    assert [row["id"] for row in listed if row["needs_look"]] == [never]
    assert counts() == (1, 1, 1)
    _patch(client, never, headers, action="confirm")
    # Stored as it was when the review opened; live is now.
    assert counts() == (1, 1, 0)


# --- a set aside undone ---------------------------------------------------------


@pytest.mark.parametrize("looked_at", [False, True])
async def test_a_restored_requirement_asks_for_a_look_unless_it_had_one(
    client: TestClient, register_actor, looked_at: bool
):
    headers, _, org_id = register_actor()
    _, (requirement_id,) = await _bid(org_id)
    await _check(requirement_id, False, True)
    if looked_at:
        _patch(client, requirement_id, headers, action="confirm")
    aside = _patch(client, requirement_id, headers, action="reject")
    assert (aside["human_reviewed"], aside["needs_look"]) == (True, None)

    restored = _patch(client, requirement_id, headers, action="restore")

    assert restored["rejected_at"] is None
    assert restored["human_reviewed"] is looked_at
    assert restored["needs_look"] == (None if looked_at else "not_on_page")


# --- who last reviewed it -------------------------------------------------------


async def _audited_at(requirement_id: str, action: str) -> datetime:
    """When the newest row of this action about it was written."""
    async with get_session() as session:
        rows = await session.execute(
            select(AuditEvent.created_at)
            .where(AuditEvent.target_id == uuid.UUID(requirement_id), AuditEvent.action == action)
            .order_by(AuditEvent.created_at.desc())
            .limit(1)
        )
        return rows.scalar_one()


async def test_the_last_review_says_what_who_and_when(
    client: TestClient, register_actor, add_member_with_role
):
    admin, admin_id, org_id = register_actor(display_name="Asha Rao")
    email = f"{uuid.uuid4()}@example.com"
    manager, manager_id, _ = register_actor(email=email, display_name="Ben Okoro")
    add_member_with_role(admin, org_id, email, "bid_manager")
    tender_id, (requirement_id, untouched) = await _bid(org_id, 2)

    # Each step's request, who sends it, the row it stores, what it is called.
    steps = [
        ({"action": "confirm"}, admin, "requirement_confirm", "confirmed"),
        ({"requirement_text": "New words."}, manager, "requirement_edit", "changed"),
        ({"category": "legal"}, admin, "requirement_edit", "changed"),
        ({"mandatory": False}, manager, "requirement_edit", "changed"),
        ({"action": "reject"}, admin, "requirement_reject", "set_aside"),
        ({"action": "restore"}, manager, "requirement_restore", "brought_back"),
        # The same words sent again, with a note: an edit that changed none
        # of the three.
        (
            {"requirement_text": "New words.", "category": "legal", "notes": "Read it again."},
            admin,
            "requirement_edit",
            "confirmed",
        ),
    ]
    who = {id(admin): (admin_id, "Asha Rao"), id(manager): (manager_id, "Ben Okoro")}
    for body, headers, action, what in steps:
        answered = _patch(client, requirement_id, headers, **body)

        user_id, name = who[id(headers)]
        review = answered["last_review"]
        assert review == {
            "what": what,
            "user_id": user_id,
            "display_name": name,
            "at": review["at"],
        }, body
        assert datetime.fromisoformat(review["at"]) == await _audited_at(requirement_id, action)
        # The two reads say the same as the write did.
        assert _get(client, f"/requirements/{requirement_id}", admin)["last_review"] == review
        listed = _get(client, f"/tenders/{tender_id}/requirements?include_set_aside=true", admin)
        assert {row["id"]: row["last_review"] for row in listed} == {
            requirement_id: review,
            untouched: None,
        }


async def test_a_merge_and_a_split_are_reviews_of_the_one_that_stays(
    client: TestClient, register_actor
):
    headers, user_id, org_id = register_actor()
    tender_id, (first, second) = await _bid(org_id, 2)

    merged = client.post(
        "/requirements/merge",
        json={
            "requirement_ids": [first, second],
            "merged_text": "Both shifts.",
            "category": "staffing",
            "mandatory": True,
        },
        headers=headers,
    )
    assert merged.status_code == 200, merged.text
    assert (merged.json()["last_review"]["what"], merged.json()["last_review"]["user_id"]) == (
        "joined",
        user_id,
    )

    split = client.post(
        f"/requirements/{first}/split",
        json={
            "expected_text": "Both shifts.",
            "new_items": [{"requirement_text": "Day."}, {"requirement_text": "Night."}],
        },
        headers=headers,
    )
    assert split.status_code == 200, split.text
    stays, later = split.json()
    assert (stays["id"], stays["last_review"]["what"]) == (first, "split")
    # The split's row is about the requirement that was split.
    assert later["last_review"] is None
    listed = _get(client, f"/tenders/{tender_id}/requirements", headers)
    assert {row["id"]: (row["last_review"] or {}).get("what") for row in listed} == {
        first: "split",
        later["id"]: None,
    }


async def test_asking_for_a_check_is_not_a_review(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    _, (requirement_id,) = await _bid(org_id)
    for path in ("verify", "compliance-check"):
        asked = client.post(
            f"/requirements/{requirement_id}/{path}",
            headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
        )
        assert asked.status_code == 202, asked.text

    assert _get(client, f"/requirements/{requirement_id}", headers)["last_review"] is None


# --- the ones set aside ---------------------------------------------------------


async def test_the_list_adds_the_ones_set_aside_only_when_asked_for_every_role(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _, org_id = register_actor()
    tender_id, (first, second, third) = await _bid(org_id, 3)
    _patch(client, second, admin, action="reject")
    path = f"/tenders/{tender_id}/requirements"
    for role in ROLES:
        headers = admin
        if role != "admin":
            email = f"{uuid.uuid4()}@example.com"
            headers, _, _ = register_actor(email=email)
            add_member_with_role(admin, org_id, email, role)

        default = _get(client, path, headers)
        assert [row["id"] for row in default] == [first, third], role
        assert all(row["rejected_at"] is None for row in default), role
        assert _get(client, f"{path}?include_set_aside=false", headers) == default, role

        everything = _get(client, f"{path}?include_set_aside=true", headers)
        # In the same order, and the live ones as they are without it.
        assert [row["id"] for row in everything] == [first, second, third], role
        assert [row for row in everything if row["id"] != second] == default, role
        assert everything[1]["rejected_at"] is not None, role
        assert everything[1]["needs_look"] is None, role
        assert everything[1]["last_review"]["what"] == "set_aside", role


# --- what each read costs -------------------------------------------------------


def _statements(client: TestClient, path: str, headers: dict) -> tuple[object, list[str]]:
    statements: list[str] = []

    def record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    # The route tests' conftest swaps the app's engine for a NullPool one at
    # run time, so it is read here, not imported.
    engine = db_session.engine.sync_engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        body = _get(client, path, headers)
    finally:
        event.remove(engine, "before_cursor_execute", record)
    return body, statements


async def _review_each_as_somebody_else(tender_id: str, org_id: str, ids: list[str]) -> None:
    """Three reviews of each requirement by a person of its own, so a
    statement per requirement, per review or per name would grow."""
    async with UnitOfWork() as uow:
        for number, requirement_id in enumerate(ids):
            person = await uow.users.create(
                email=f"{uuid.uuid4().hex}@example.com",
                password_hash="x",
                display_name=f"Person {number}",
            )
            for action in ("requirement_confirm", "requirement_reject", "requirement_restore"):
                await uow.audit.create(
                    organization_id=uuid.UUID(org_id),
                    actor_type="user",
                    actor_id=str(person.id),
                    action=action,
                    tender_id=uuid.UUID(tender_id),
                    target_type="requirement",
                    target_id=uuid.UUID(requirement_id),
                )
        await uow.commit()


@pytest.mark.parametrize("query", ["", "?include_set_aside=true"])
async def test_the_list_costs_the_same_for_3_as_for_30(
    client: TestClient, register_actor, query: str
):
    counts = {}
    for rows in (3, 30):
        headers, _, org_id = register_actor()
        tender_id, ids = await _bid(org_id, rows)
        await _review_each_as_somebody_else(tender_id, org_id, ids)

        body, statements = _statements(client, f"/tenders/{tender_id}/requirements{query}", headers)

        assert len({row["last_review"]["user_id"] for row in body}) == rows
        assert all(row["last_review"]["display_name"] for row in body)
        assert sum("FROM audit_events" in sql for sql in statements) == 1, statements
        counts[rows] = len(statements)
    assert counts[30] == counts[3], counts


async def test_one_requirement_costs_the_same_on_a_bid_of_3_as_of_30(
    client: TestClient, register_actor
):
    counts = {}
    for rows in (3, 30):
        headers, _, org_id = register_actor()
        tender_id, ids = await _bid(org_id, rows)
        await _review_each_as_somebody_else(tender_id, org_id, ids)

        body, statements = _statements(client, f"/requirements/{ids[0]}", headers)

        assert body["last_review"]["display_name"] == "Person 0"
        counts[rows] = len(statements)
    assert counts[30] == counts[3], counts
