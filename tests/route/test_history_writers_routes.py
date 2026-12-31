"""PR 52 (decision 0148): the writes the bid's history needed that were not
audited before, through their real routes.

- Editing bid facts (PATCH /tenders/{id}, tender_service.update_tender): a
  status change is its own action per status; any other changed fact is one
  tender_details_edit row holding only the fields that changed; a PATCH
  that changes nothing writes no row. The estimated value compares as a
  number.
- Choosing knowledge for a bid (PUT .../knowledge-selections/{item}):
  knowledge_select or knowledge_deselect, at the one writer every selection
  passes through, only for a change. A first deselect is a change (never
  chosen is its own state); a PUT that changes nothing writes nothing at
  all: no row, no history row, no state version, no outbox event.
- A proposal section names who last edited it (migration 056), served with
  the editor's name; a redraft, a new row, names nobody.
- Picking a candidate, approving or overriding a compliance entry and
  resolving a pricing finding were audited before PR 52 on every request;
  each now writes its row only on a change, so sending one twice shows it
  once in the history.

The history read's own rules are in test_bid_history_routes.py.
"""

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from compliance_acts import seen
from fastapi.testclient import TestClient
from sqlalchemy import select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.knowledge import TenderKnowledgeSelection
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import tender_service

pytestmark = pytest.mark.asyncio


def _bid(client: TestClient, headers: dict, org_id: str, name: str = "Bridge works") -> str:
    response = client.post(f"/organizations/{org_id}/tenders", json={"name": name}, headers=headers)
    assert response.status_code == 201, response.text
    return response.json()["id"]


def _patch(client: TestClient, headers: dict, tender_id: str, body: dict) -> dict:
    response = client.patch(f"/tenders/{tender_id}", json=body, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


async def _rows(tender_id: str, *actions: str) -> list[AuditEvent]:
    """The bid's audit rows with these actions (every action when none is
    named), in no order that a test may rely on."""
    query = select(AuditEvent).where(AuditEvent.tender_id == uuid.UUID(tender_id))
    if actions:
        query = query.where(AuditEvent.action.in_(actions))
    async with UnitOfWork() as uow:
        return list((await uow.session.execute(query)).scalars())


async def _written(tender_id: str, call: Callable[[], object]) -> list[AuditEvent]:
    """The bid's audit rows that `call` wrote, told apart by id. Never by
    created_at: the database's clock is not monotonic here (on 2026-12-04
    the Docker VM's clock stepped back about 0.3 s between two sequential
    requests, so a later request's row read as older)."""
    before = {row.id for row in await _rows(tender_id)}
    call()
    return [row for row in await _rows(tender_id) if row.id not in before]


async def test_each_status_change_is_its_own_action_and_reopening_reads_reopened(
    client: TestClient, register_actor
):
    headers, user_id, org_id = register_actor(display_name="Asha Admin")
    tender_id = _bid(client, headers, org_id)

    previous = "created"
    for status, action in (
        ("submitted", "tender_status_submitted"),
        ("created", "tender_status_reopened"),
        ("withdrawn", "tender_status_withdrawn"),
        ("created", "tender_status_reopened"),
        ("won", "tender_status_won"),
        ("created", "tender_status_reopened"),
        ("lost", "tender_status_lost"),
    ):
        [row] = await _written(
            tender_id, lambda s=status: _patch(client, headers, tender_id, {"status": s})
        )
        assert row.action == action
        assert (row.before, row.after) == ({"status": previous}, {"status": status})
        assert (row.actor_type, row.actor_id, row.target_type) == ("user", user_id, "tender")
        previous = status
    # The same status again changes nothing.
    assert (
        await _written(tender_id, lambda: _patch(client, headers, tender_id, {"status": "lost"}))
        == []
    )

    # The history reads each from the action: one entry, the bid family.
    [entry] = client.get(f"/tenders/{tender_id}/history", headers=headers).json()["entries"]
    assert entry["family"] == "bid"
    assert entry["counts"] == {
        "bid_created": 1,
        "bid_marked_submitted": 1,
        "bid_marked_withdrawn": 1,
        "bid_marked_won": 1,
        "bid_marked_lost": 1,
        "bid_reopened": 3,
    }


async def test_a_details_edit_writes_one_row_of_only_the_fields_that_changed(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _bid(client, headers, org_id, name="Bridge works")

    def patch(body: dict) -> Callable[[], object]:
        return lambda: _patch(client, headers, tender_id, body)

    # The name is sent unchanged: not a change.
    [row] = await _written(
        tender_id,
        patch(
            {"name": "Bridge works", "client_name": "Metro Rail", "estimated_value": "1500000.5"}
        ),
    )
    assert row.action == "tender_details_edit"
    assert row.before == {"client_name": None, "estimated_value": None}
    # The API stores the estimate to two places (PR 50).
    assert row.after == {"client_name": "Metro Rail", "estimated_value": "1500000.50"}

    # The same estimate written another way, the same client, and an empty
    # PATCH: nothing changes, nothing is written.
    assert (
        await _written(
            tender_id, patch({"estimated_value": "1500000.50", "client_name": "Metro Rail"})
        )
        == []
    )
    assert await _written(tender_id, patch({})) == []

    # A due date, then the same date again.
    [due] = await _written(tender_id, patch({"submission_due_at": "2027-03-31"}))
    assert due.before == {"submission_due_at": None}
    assert set(due.after) == {"submission_due_at"}
    assert await _written(tender_id, patch({"submission_due_at": "2027-03-31"})) == []

    # A cleared field is a change; a status and a fact in one PATCH are two
    # rows, the status its own.
    both = await _written(tender_id, patch({"client_name": None, "status": "submitted"}))
    by_action = {row.action: row for row in both}
    assert set(by_action) == {"tender_status_submitted", "tender_details_edit"}
    cleared = by_action["tender_details_edit"]
    assert (cleared.before, cleared.after) == ({"client_name": "Metro Rail"}, {"client_name": None})

    # The service compares the estimate as a number: 1500000.5 against the
    # stored 1500000.50 is no change (the route's parser already writes two
    # places, so only a direct call can send the shorter form).
    await tender_service.update_tender(
        uuid.UUID(tender_id), actor_user_id=uuid.uuid4(), estimated_value=Decimal("1500000.5")
    )
    assert len(await _rows(tender_id, "tender_details_edit")) == 3


async def _employee(org_id: str, name: str) -> str:
    async with UnitOfWork() as uow:
        item, _ = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(org_id),
            name=name,
            content_fingerprint=uuid.uuid4().hex,
            title=name,
        )
        await uow.commit()
        return str(item.id)


async def test_choosing_knowledge_for_a_bid_is_audited_and_shown_to_every_member(
    client: TestClient, register_actor, add_member_with_role
):
    headers, user_id, org_id = register_actor(display_name="Asha Admin")
    email = f"{uuid.uuid4()}@example.com"
    writer, _, _ = register_actor(email=email)
    add_member_with_role(headers, org_id, email, "proposal_writer")
    tender_id = _bid(client, headers, org_id)
    item_id = await _employee(org_id, "Dana Whitfield")
    path = f"/tenders/{tender_id}/knowledge-selections/{item_id}"

    # Each PUT twice, under two idempotency keys (a double click, a retry):
    # the second changes nothing and writes no history row.
    for key, body in (
        ("select-1", {"selected": True, "change_reason": "matches the site lead role"}),
        ("select-2", {"selected": True}),
        ("deselect-1", {"selected": False}),
        ("deselect-2", {"selected": False}),
    ):
        response = client.put(path, json=body, headers={**headers, "Idempotency-Key": key})
        assert response.status_code == 200, response.text

    rows = await _rows(tender_id, "knowledge_select", "knowledge_deselect")
    assert sorted(row.action for row in rows) == ["knowledge_deselect", "knowledge_select"]
    by_action = {row.action: row for row in rows}
    selected, deselected = by_action["knowledge_select"], by_action["knowledge_deselect"]
    assert {(r.actor_id, r.target_type, str(r.target_id)) for r in (selected, deselected)} == {
        (user_id, "knowledge_item", item_id)
    }
    assert (selected.after, deselected.after) == ({"selected": True}, {"selected": False})
    # The reason a person gave is kept, never served.
    assert selected.event_metadata == {"change_reason": "matches the site lead role"}

    # A member without manage rights reads it, labelled with the title.
    page = client.get(f"/tenders/{tender_id}/history", headers=writer).json()
    [entry] = [e for e in page["entries"] if e["family"] == "knowledge"]
    assert entry["counts"] == {"knowledge_selected": 1, "knowledge_deselected": 1}
    [label] = entry["labels"]["knowledge_selected"]
    assert (label["name"], label["detail"]) == ("Dana Whitfield", "employee")
    assert "matches the site lead role" not in str(page)


async def _version(tender_id: str) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(uuid.UUID(tender_id))
        assert tender is not None
        return tender.state_version


async def _selection_events(tender_id: str) -> list[OutboxEvent]:
    """The bid's KnowledgeSelectionChanged outbox rows."""
    query = select(OutboxEvent).where(
        OutboxEvent.event_type == "KnowledgeSelectionChanged",
        OutboxEvent.payload["tender_id"].astext == tender_id,
    )
    async with UnitOfWork() as uow:
        return list((await uow.session.execute(query)).scalars())


async def _selection(tender_id: str, item_id: str) -> TenderKnowledgeSelection:
    async with UnitOfWork() as uow:
        row = await uow.knowledge.get_selection(uuid.UUID(tender_id), uuid.UUID(item_id))
        assert row is not None
        return row


async def test_a_first_deselect_excludes_an_item_never_chosen_and_a_second_changes_nothing(
    client: TestClient, register_actor
):
    # Never chosen is its own state (no selection row, no USED_IN edge).
    # Excluding the item writes a row the projector turns into USED_IN
    # {selected: false}, which D6 reads: a change like any other.
    headers, user_id, org_id = register_actor()
    tender_id = _bid(client, headers, org_id)
    item_id = await _employee(org_id, "Ravi Menon")
    path = f"/tenders/{tender_id}/knowledge-selections/{item_id}"
    start = await _version(tender_id)
    answers: list[dict] = []

    def deselect(key: str) -> None:
        response = client.put(
            path, json={"selected": False}, headers={**headers, "Idempotency-Key": key}
        )
        assert response.status_code == 200, response.text
        answers.append(response.json())

    first = await _written(tender_id, lambda: deselect("deselect-1"))
    assert [(row.action, row.after) for row in first] == [
        ("knowledge_deselect", {"selected": False})
    ]
    excluded = await _selection(tender_id, item_id)
    assert (excluded.selected, str(excluded.deselected_by)) == (False, user_id)
    assert await _version(tender_id) == start + 1
    assert len(await _selection_events(tender_id)) == 1

    # The same deselect again: nothing at all, and the same row answered.
    assert await _written(tender_id, lambda: deselect("deselect-2")) == []
    assert await _version(tender_id) == start + 1
    assert len(await _selection_events(tender_id)) == 1
    assert (await _selection(tender_id, item_id)).deselected_at == excluded.deselected_at
    assert answers[1] == answers[0]


async def test_the_same_selection_twice_changes_the_bid_once_and_keeps_who_chose_it(
    client: TestClient, register_actor, add_member_with_role
):
    headers, user_id, org_id = register_actor(display_name="Asha Admin")
    email = f"{uuid.uuid4()}@example.com"
    manager, _, _ = register_actor(email=email)
    add_member_with_role(headers, org_id, email, "bid_manager")
    tender_id = _bid(client, headers, org_id)
    item_id = await _employee(org_id, "Dana Whitfield")
    path = f"/tenders/{tender_id}/knowledge-selections/{item_id}"
    start = await _version(tender_id)

    first = client.put(
        path,
        json={"selected": True, "change_reason": "matches the site lead role"},
        headers={**headers, "Idempotency-Key": "select-1"},
    )
    assert first.status_code == 200, first.text
    chosen = await _selection(tender_id, item_id)

    # Another person sends the same selection with a reason of their own
    # (a double click on a shared screen): a reason explains a change, and
    # there is none, so it is dropped.
    second = client.put(
        path,
        json={"selected": True, "change_reason": "clicked again"},
        headers={**manager, "Idempotency-Key": "select-2"},
    )
    assert second.status_code == 200, second.text
    assert second.json() == first.json()

    assert await _version(tender_id) == start + 1
    [event] = await _selection_events(tender_id)
    assert event.payload["selected"] is True
    [row] = await _rows(tender_id, "knowledge_select", "knowledge_deselect")
    assert (row.action, row.actor_id) == ("knowledge_select", user_id)
    kept = await _selection(tender_id, item_id)
    assert (str(kept.selected_by), kept.selected_at, kept.change_reason) == (
        user_id,
        chosen.selected_at,
        "matches the site lead role",
    )


async def _role_matches(tender_id: str, *employee_ids: str) -> tuple[str, list[str]]:
    """A role on the bid with one match, never picked, per employee."""
    async with UnitOfWork() as uow:
        role = await uow.talent.create_role_requirement(
            tender_id=uuid.UUID(tender_id),
            role_name="Site lead",
            content_fingerprint=uuid.uuid4().hex,
        )
        matches = [
            await uow.talent.create_role_match(role.id, uuid.UUID(employee), score=0.5)
            for employee in employee_ids
        ]
        await uow.commit()
        return str(role.id), [str(m.id) for m in matches]


async def test_the_same_pick_twice_is_one_row_and_a_deselect_never_picked_writes_nothing(
    client: TestClient, register_actor
):
    headers, user_id, org_id = register_actor()
    tender_id = _bid(client, headers, org_id)
    dana = await _employee(org_id, "Dana Whitfield")
    ravi = await _employee(org_id, "Ravi Menon")
    role_id, (dana_match, _ravi_match) = await _role_matches(tender_id, dana, ravi)
    start = await _version(tender_id)

    def pick(employee: str, selected: bool, key: str) -> Callable[[], object]:
        def send() -> None:
            response = client.post(
                f"/roles/{role_id}/select-candidate",
                json={"employee_knowledge_item_id": employee, "selected": selected},
                headers={**headers, "Idempotency-Key": key},
            )
            assert response.status_code == 200, response.text

        return send

    [picked] = await _written(tender_id, pick(dana, True, "pick-1"))
    assert (picked.action, picked.actor_id, str(picked.target_id)) == (
        "role_select",
        user_id,
        dana_match,
    )
    assert await _version(tender_id) == start + 1

    # The same pick under a new key (a double click, a retry): nothing.
    assert await _written(tender_id, pick(dana, True, "pick-2")) == []
    assert await _version(tender_id) == start + 1

    # human_selected is NOT NULL: a match never picked is not selected, so
    # deselecting it changes nothing.
    assert await _written(tender_id, pick(ravi, False, "unpick-ravi")) == []
    assert await _version(tender_id) == start + 1

    # Deselecting the pick is a change.
    [unpicked] = await _written(tender_id, pick(dana, False, "unpick-dana"))
    assert unpicked.action == "role_deselect"
    assert await _version(tender_id) == start + 2


async def _document(tender_id: str, text: str) -> tuple[uuid.UUID, uuid.UUID]:
    """A parsed client document on the bid, and its one chunk."""
    async with UnitOfWork() as uow:
        document = Document(
            tender_id=uuid.UUID(tender_id),
            side="client",
            doc_type="rfp",
            filename="schedule-b.xlsx",
            storage_key=uuid.uuid4().hex,
            sha256=uuid.uuid4().hex,
            parse_status="parsed",
        )
        uow.session.add(document)
        await uow.session.flush()
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text=text,
            normalized_text=text.lower(),
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()
        return document.id, chunk.id


async def test_approving_or_overriding_compliance_again_writes_nothing(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _bid(client, headers, org_id)
    text = "The bidder shall maintain a site office within ten kilometres."
    _, chunk_id = await _document(tender_id, text)
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=uuid.UUID(tender_id),
            display_code="REQ-001",
            requirement_text=text,
            normalized_text=text.lower(),
            category="eligibility",
            mandatory=True,
            source_chunk_id=chunk_id,
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement.id,
            status="partially_compliant",
            reasoning_summary="The office is 12 km away.",
        )
        await uow.commit()
    start = await _version(tender_id)

    def approve() -> None:
        response = client.post(
            f"/compliance/{entry.id}/approve",
            json=seen(client, headers, entry.id),
            headers=headers,
        )
        assert response.status_code == 200, response.text

    def override(body: dict) -> Callable[[], object]:
        def send() -> None:
            response = client.patch(
                f"/compliance/{entry.id}",
                json={**seen(client, headers, entry.id), **body},
                headers=headers,
            )
            assert response.status_code == 200, response.text

        return send

    [approved] = await _written(tender_id, approve)
    assert approved.action == "compliance_approve"
    assert await _version(tender_id) == start + 1
    # Approving an approved entry again: nothing.
    assert await _written(tender_id, approve) == []
    assert await _version(tender_id) == start + 1

    # A new status is a change, and so a row; sent again, nothing.
    decision = {"status": "non_compliant", "reasoning_summary": "The office is 15 km away."}
    [overridden] = await _written(tender_id, override(decision))
    assert overridden.action == "compliance_override"
    assert overridden.after["status"] == "non_compliant"
    assert await _version(tender_id) == start + 2
    assert await _written(tender_id, override(decision)) == []
    assert await _version(tender_id) == start + 2

    # New reasoning alone is a change: a row, but no bump (the graph does
    # not carry the reasoning).
    [reworded] = await _written(
        tender_id, override({"reasoning_summary": "The office is 15 km away by road."})
    )
    assert reworded.before["reasoning_summary"] == "The office is 15 km away."
    assert await _version(tender_id) == start + 2


async def test_resolving_a_pricing_finding_again_writes_nothing(client: TestClient, register_actor):
    headers, user_id, org_id = register_actor()
    tender_id = _bid(client, headers, org_id)
    document_id, _ = await _document(tender_id, "Line total mismatch.")
    async with UnitOfWork() as uow:
        sheet = await uow.commercial.create_pricing_document(
            tender_id=uuid.UUID(tender_id), document_id=document_id, sheet_name="Schedule"
        )
        finding = await uow.commercial.create_pricing_finding(
            tender_id=uuid.UUID(tender_id),
            finding_type="wrong_total",
            note="Line total mismatch.",
            content_fingerprint=uuid.uuid4().hex,
            pricing_document_id=sheet.id,
        )
        await uow.commit()
    start = await _version(tender_id)

    def resolve() -> None:
        response = client.post(f"/pricing-findings/{finding.id}/resolve", headers=headers)
        assert response.status_code == 200, response.text

    [resolved] = await _written(tender_id, resolve)
    assert (resolved.action, resolved.actor_id) == ("pricing_finding_resolve", user_id)
    # Its evidence link is a graph node: one bump, on the first resolve.
    assert await _version(tender_id) == start + 1
    assert await _written(tender_id, resolve) == []
    assert await _version(tender_id) == start + 1


async def test_a_section_names_its_last_editor_and_a_redraft_names_nobody(
    client: TestClient, register_actor
):
    headers, user_id, org_id = register_actor(display_name="Asha Admin")
    tender_id = _bid(client, headers, org_id)
    async with UnitOfWork() as uow:
        section = await uow.proposal.create_proposal_section(
            tender_id=uuid.UUID(tender_id), section_name="Approach", content="Drafted."
        )
        await uow.commit()

    before = datetime.now(UTC)
    response = client.patch(
        f"/proposal/sections/{section.id}", json={"content": "Edited."}, headers=headers
    )
    assert response.status_code == 200, response.text
    edited = response.json()
    assert (edited["last_edited_by"], edited["last_edited_by_name"]) == (user_id, "Asha Admin")
    edited_at = datetime.fromisoformat(edited["last_edited_at"])
    assert before - timedelta(seconds=5) <= edited_at <= datetime.now(UTC) + timedelta(seconds=5)

    # A redraft is a new row (version 2), with no editor.
    async with UnitOfWork() as uow:
        redraft = await uow.proposal.create_proposal_section(
            tender_id=uuid.UUID(tender_id), section_name="Approach", content="Redrafted.", version=2
        )
        await uow.commit()

    listed = {
        s["id"]: s
        for s in client.get(f"/tenders/{tender_id}/proposal/sections", headers=headers).json()
    }
    assert listed[str(section.id)]["last_edited_by_name"] == "Asha Admin"
    assert listed[str(section.id)]["last_edited_at"] == edited["last_edited_at"]
    assert (
        listed[str(redraft.id)]["last_edited_by"],
        listed[str(redraft.id)]["last_edited_by_name"],
        listed[str(redraft.id)]["last_edited_at"],
    ) == (None, None, None)
