"""PR 52 (decision 0148): GET /tenders/{tender_id}/history.

Through the real route and real Postgres. Audit rows are written straight
into audit_events at fixed times (T0 plus an offset), so each case controls
exactly the rows, actors, families, runs and gaps the grouping reads; the
writers themselves are pinned in test_history_writers_routes.py and
tests/integration/test_task_completed_history.py.

The rules pinned here:
- a bid's rows show with or without a run; another bid's, another
  organization's and an action off the allowlist do not;
- an entry is one actor, one family, no more than 10 minutes between
  adjacent rows, and for TenderOS one run;
- pages of any size give the same entries as one page, none split or
  repeated;
- a role without view_pricing sees no pricing row, and the rows around one
  group as if it were not there;
- no before, after or note leaves the database;
- labels per kind, a removed target, at most three per key, newest first.
"""

import re
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import pytest
from claim_rows import NOT_LOCATED
from fastapi.testclient import TestClient
from sqlalchemy import event
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.gates import build_gate_payload

pytestmark = pytest.mark.asyncio

T0 = datetime(2026, 1, 10, 9, 0, tzinfo=UTC)
_NO_TENDER = object()


def at(minutes: float = 0, seconds: float = 0) -> timedelta:
    return timedelta(minutes=minutes, seconds=seconds)


@dataclass(frozen=True)
class World:
    org: uuid.UUID
    tender: uuid.UUID
    other_tender: uuid.UUID
    other_org: uuid.UUID
    # name -> (headers, user id): admin, writer (proposal_writer, no
    # view_pricing), commercial (commercial_reviewer, view_pricing)
    people: dict[str, tuple[dict[str, str], uuid.UUID]]
    outsider: dict[str, str]

    def headers(self, who: str) -> dict[str, str]:
        return self.people[who][0]

    def user(self, who: str) -> uuid.UUID:
        return self.people[who][1]


async def _bid(org: uuid.UUID, name: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        tender = Tender(organization_id=org, name=name)
        uow.session.add(tender)
        await uow.session.flush()
        await uow.commit()
        return tender.id


@pytest.fixture
def world_factory(client: TestClient, register_actor, add_member_with_role):
    async def _make() -> World:
        admin_headers, admin_id, org_id = register_actor(display_name="Asha Admin")
        people = {"admin": (admin_headers, uuid.UUID(admin_id))}
        for who, role, name in (
            ("writer", "proposal_writer", "Wen Writer"),
            ("commercial", "commercial_reviewer", "Cora Commercial"),
        ):
            email = f"{uuid.uuid4()}@example.com"
            headers, user_id, _ = register_actor(email=email, display_name=name)
            add_member_with_role(admin_headers, org_id, email, role)
            people[who] = (headers, uuid.UUID(user_id))
        outsider, _, other_org = register_actor(display_name="Otto Outsider")
        org = uuid.UUID(org_id)
        # Bids made directly, not through the route: the route's own
        # create_tender row would sit in every history.
        return World(
            org=org,
            tender=await _bid(org, "History bid"),
            other_tender=await _bid(org, "Another bid"),
            other_org=uuid.UUID(other_org),
            people=people,
            outsider=outsider,
        )

    return _make


def _row(
    world: World,
    action: str,
    when: timedelta,
    by: str = "admin",
    *,
    tender: object = None,
    organization: uuid.UUID | None = None,
    run: uuid.UUID | None = None,
    target: tuple[str, uuid.UUID] | None = None,
    before: dict | None = None,
    after: dict | None = None,
    metadata: dict | None = None,
) -> AuditEvent:
    """An audit row at T0 + when, by a person of the world or "tenderos"
    (an agent). tender defaults to the world's bid; _NO_TENDER for none."""
    actor_type, actor_id = (
        ("agent", "compliance") if by == "tenderos" else ("user", str(world.user(by)))
    )
    return AuditEvent(
        organization_id=organization or world.org,
        tender_id=None if tender is _NO_TENDER else (tender or world.tender),
        workflow_run_id=run,
        actor_type=actor_type,
        actor_id=actor_id,
        action=action,
        target_type=target[0] if target else None,
        target_id=target[1] if target else None,
        before=before,
        after=after,
        event_metadata=metadata or {},
        created_at=T0 + when,
    )


async def _add(*rows: AuditEvent) -> None:
    async with UnitOfWork() as uow:
        uow.session.add_all(rows)
        await uow.commit()


async def _ended_run(tender: uuid.UUID) -> uuid.UUID:
    """A run of the bid, ended, so another may start (one active per bid)."""
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender, "v1", {})
        await uow.workflow.update_run_status(run.id, "completed")
        await uow.commit()
        return run.id


def _history(
    client: TestClient,
    world: World,
    who: str = "admin",
    *,
    limit: int | None = None,
    cursor: str | None = None,
) -> dict:
    params = {}
    if limit is not None:
        params["limit"] = limit
    if cursor is not None:
        params["cursor"] = cursor
    response = client.get(
        f"/tenders/{world.tender}/history", params=params, headers=world.headers(who)
    )
    assert response.status_code == 200, response.text
    return response.json()


def _shape(entries: list[dict]) -> list[tuple[str, str, int]]:
    """(family, actor kind, row count) per entry, newest first."""
    return [(e["family"], e["actor"]["kind"], e["count"]) for e in entries]


async def test_the_bids_rows_show_with_or_without_a_run_and_no_other_row_does(
    client: TestClient, world_factory
):
    world = await world_factory()
    run = await _ended_run(world.tender)
    await _add(
        _row(world, "requirement_confirm", at(0)),
        _row(world, "task_completed", at(1), "tenderos", run=run),
        # Another bid's row, a row on no bid, a row of another organization
        # naming this bid, and an action off the allowlist.
        _row(world, "requirement_confirm", at(2), tender=world.other_tender),
        _row(world, "add_membership", at(3), tender=_NO_TENDER),
        _row(world, "requirement_confirm", at(4), organization=world.other_org),
        _row(world, "knowledge_item_edit", at(5)),
    )

    page = _history(client, world)

    assert _shape(page["entries"]) == [
        ("tenderos_work", "tenderos", 1),
        ("requirements", "person", 1),
    ]
    assert page["next_cursor"] is None


async def test_one_person_one_family_close_in_time_is_one_entry(client: TestClient, world_factory):
    world = await world_factory()
    await _add(
        _row(world, "requirement_confirm", at(0)),
        _row(world, "requirement_reject", at(3)),
        _row(world, "requirement_edit", at(6)),
        _row(world, "requirement_confirm", at(8)),
    )

    [entry] = _history(client, world)["entries"]

    assert entry["family"] == "requirements"
    assert entry["actor"] == {
        "kind": "person",
        "user_id": str(world.user("admin")),
        "display_name": "Asha Admin",
    }
    assert entry["count"] == 4
    assert entry["counts"] == {
        "requirement_confirmed": 2,
        "requirement_set_aside": 1,
        "requirement_edited": 1,
    }
    assert datetime.fromisoformat(entry["at"]) == T0 + at(8)
    assert datetime.fromisoformat(entry["first_at"]) == T0


async def test_an_entry_breaks_on_another_person_another_family_or_a_gap(
    client: TestClient, world_factory
):
    world = await world_factory()
    await _add(
        _row(world, "requirement_confirm", at(0)),
        # 9:59 after its neighbour: the same entry.
        _row(world, "requirement_confirm", at(9, 59)),
        # 10:01 after: a new entry.
        _row(world, "requirement_confirm", at(20)),
        # Exactly 10:00 after: still the same entry (more than 10 breaks).
        _row(world, "requirement_confirm", at(30)),
        # Another person, then the same person in another family.
        _row(world, "requirement_confirm", at(31), "writer"),
        _row(world, "proposal_section_edit", at(32), "writer"),
    )

    entries = _history(client, world)["entries"]

    assert _shape(entries) == [
        ("proposal", "person", 1),
        ("requirements", "person", 1),
        ("requirements", "person", 2),
        ("requirements", "person", 2),
    ]
    assert [e["actor"]["display_name"] for e in entries] == [
        "Wen Writer",
        "Wen Writer",
        "Asha Admin",
        "Asha Admin",
    ]
    assert [datetime.fromisoformat(e["first_at"]) for e in entries[2:]] == [
        T0 + at(20),
        T0,
    ]


async def test_tenderos_work_of_two_runs_never_merges_but_a_persons_does(
    client: TestClient, world_factory
):
    world = await world_factory()
    first, second = await _ended_run(world.tender), await _ended_run(world.tender)
    await _add(
        _row(world, "task_completed", at(0), "tenderos", run=first),
        _row(world, "task_completed", at(1), "tenderos", run=second),
        _row(world, "task_completed", at(2), "tenderos", run=second),
        # A person's rows carry no run to split on.
        _row(world, "requirement_confirm", at(5), run=first),
        _row(world, "requirement_confirm", at(6), run=second),
    )

    entries = _history(client, world)["entries"]

    assert _shape(entries) == [
        ("requirements", "person", 2),
        ("tenderos_work", "tenderos", 2),
        ("tenderos_work", "tenderos", 1),
    ]
    assert entries[1]["actor"] == {"kind": "tenderos", "user_id": None, "display_name": None}


async def _many_entries(world: World) -> None:
    """Nine entries of different sizes. Rows tie on created_at twice: inside
    one entry, and across the two newest entries (two people at one
    instant), where a page of one entry ends between them and only the
    cursor's id can tell the next page where to start."""
    rows = []
    t = 0.0
    for size, who in (
        (3, "admin"),
        (1, "writer"),
        (2, "admin"),
        (1, "admin"),
        (4, "writer"),
        (1, "admin"),
        (2, "writer"),
    ):
        for _ in range(size):
            rows.append(_row(world, "requirement_confirm", at(t), who))
            t += 1
        t += 15  # a gap: the next entry starts afresh
    # A row at exactly the time of another in its entry.
    rows.append(_row(world, "requirement_confirm", at(0), "admin"))
    # Two entries at one instant: two people, a row each.
    rows.append(_row(world, "requirement_confirm", at(t), "admin"))
    rows.append(_row(world, "requirement_confirm", at(t), "writer"))
    await _add(*rows)


@pytest.mark.parametrize("limit", [1, 2, 3, 4, 5])
async def test_pages_of_any_size_give_the_same_entries_as_one_page(
    client: TestClient, world_factory, limit
):
    world = await world_factory()
    await _many_entries(world)
    whole = _history(client, world, limit=50)
    assert whole["next_cursor"] is None
    assert len(whole["entries"]) == 9
    assert sum(e["count"] for e in whole["entries"]) == 17

    paged, cursor, pages = [], None, 0
    while True:
        page = _history(client, world, limit=limit, cursor=cursor)
        pages += 1
        assert 1 <= len(page["entries"]) <= limit
        paged.extend(page["entries"])
        cursor = page["next_cursor"]
        if cursor is None:
            break
        assert pages < 20, "the cursor does not move"

    # No entry split across two pages, none repeated, none lost.
    assert paged == whole["entries"]
    assert pages == -(-9 // limit)


async def test_a_role_without_view_pricing_sees_no_pricing_row_and_groups_around_it(
    client: TestClient, world_factory
):
    world = await world_factory()
    await _add(
        _row(world, "requirement_confirm", at(0)),
        _row(world, "pricing_finding_resolve", at(1)),
        _row(world, "requirement_confirm", at(2)),
    )

    for pricing_role in ("admin", "commercial"):
        assert _shape(_history(client, world, pricing_role)["entries"]) == [
            ("requirements", "person", 1),
            ("pricing", "person", 1),
            ("requirements", "person", 1),
        ]
    # The proposal writer: the pricing row is not there, and the two rows
    # around it are one entry, as if it had never been written.
    [entry] = _history(client, world, "writer")["entries"]
    assert (entry["family"], entry["count"]) == ("requirements", 2)
    assert "pricing_finding_resolved" not in str(_history(client, world, "writer"))


async def test_no_before_after_or_note_leaves_the_database(client: TestClient, world_factory):
    world = await world_factory()
    await _add(
        _row(
            world,
            "requirement_edit",
            at(0),
            before={"requirement_text": "SECRET-BEFORE"},
            after={"requirement_text": "SECRET-AFTER"},
            metadata={"change_reason": "SECRET-NOTE"},
        )
    )
    statements: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        statements.append(statement)

    app_engine = db_session.engine.sync_engine
    event.listen(app_engine, "before_cursor_execute", _record)
    try:
        response = client.get(f"/tenders/{world.tender}/history", headers=world.headers("admin"))
    finally:
        event.remove(app_engine, "before_cursor_execute", _record)

    assert response.status_code == 200, response.text
    assert "SECRET" not in response.text
    [entry] = response.json()["entries"]
    assert set(entry) == {"id", "family", "actor", "at", "first_at", "count", "counts", "labels"}
    # And the read never selected them: no statement over audit_events
    # names the columns.
    history = [s for s in statements if "audit_events" in s]
    assert history, statements
    for statement in history:
        assert not re.search(r"\b(before|after|metadata)\b", statement, re.IGNORECASE), statement


@dataclass(frozen=True)
class Targets:
    ids: dict[str, uuid.UUID]
    requirement_text: str


async def _targets(world: World) -> Targets:
    """One target of every labelled kind on the world's bid."""
    long_text = "The bidder shall maintain a site office within ten kilometres " + "x" * 60
    async with UnitOfWork() as uow:
        document = Document(
            tender_id=world.tender,
            side="client",
            doc_type="rfp",
            filename="schedule-b.docx",
            storage_key=uuid.uuid4().hex,
            sha256=uuid.uuid4().hex,
            parse_status="parsed",
        )
        uow.session.add(document)
        await uow.session.flush()
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text=long_text,
            normalized_text=long_text.lower(),
            content_hash=uuid.uuid4().hex,
        )
        requirement = await uow.requirements.create(
            tender_id=world.tender,
            display_code="REQ-007",
            requirement_text=long_text,
            normalized_text=long_text.lower(),
            category="eligibility",
            mandatory=True,
            source_chunk_id=chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement.id, status="not_reviewed"
        )
        section = await uow.proposal.create_proposal_section(
            tender_id=world.tender, section_name="Approach", content="We will deliver."
        )
        claim = await uow.proposal.create_proposal_claim(
            section_id=section.id,
            claim_text="We will deliver.",
            claim_type="capability",
            is_factual=False,
            grounding_status="not_required",
            content_fingerprint=uuid.uuid4().hex,
            **NOT_LOCATED,
        )
        employee_item, _ = await uow.knowledge.create_employee(
            organization_id=world.org,
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
        )
        role = await uow.talent.create_role_requirement(
            tender_id=world.tender, role_name="Site lead", content_fingerprint=uuid.uuid4().hex
        )
        match = await uow.talent.create_role_match(role.id, employee_item.id, score=0.5)
        finding = await uow.redteam.create_finding(
            tender_id=world.tender,
            target_type="proposal_claim",
            target_id=claim.id,
            finding_category="unsupported_claim",
            severity="major",
            finding_text="No cited evidence.",
            violated_condition="claim.grounding_status == 'unsupported'",
            content_fingerprint=uuid.uuid4().hex,
        )
        item = await uow.requirements.create_submission_item(
            tender_id=world.tender,
            name="Bid security",
            mandatory=True,
            content_fingerprint=uuid.uuid4().hex,
        )
        sheet = await uow.commercial.create_pricing_document(
            tender_id=world.tender, document_id=document.id, sheet_name="Schedule"
        )
        pricing = await uow.commercial.create_pricing_finding(
            tender_id=world.tender,
            finding_type="wrong_total",
            note="Line total mismatch.",
            content_fingerprint=uuid.uuid4().hex,
            pricing_document_id=sheet.id,
        )
        capability, _ = await uow.knowledge.create_capability(
            organization_id=world.org,
            title="Tunnel ventilation",
            content_fingerprint=uuid.uuid4().hex,
        )
        run = await uow.workflow.create_run(world.tender, "v1", {})
        task = await uow.workflow.create_task(
            workflow_run_id=run.id,
            task_key=f"compliance_analysis:{run.id}",
            task_type="compliance_analysis",
            assigned_agent="compliance",
            priority=10,
            input_refs={},
        )
        gate_id = uuid.uuid4()
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=world.tender,
            workflow_run_id=run.id,
            gate_key="requirement_review:plan-0",
            gate_type="requirement_review",
            request_payload=build_gate_payload(
                gate_id, "requirement_review", run.id, targets=[], summary={}
            ),
        )
        await uow.commit()
    return Targets(
        ids={
            "document": document.id,
            "requirement": requirement.id,
            "compliance_entry": entry.id,
            "proposal_section": section.id,
            "approval_gate": gate_id,
            "role_match": match.id,
            "redteam_finding": finding.id,
            "submission_item": item.id,
            "pricing_finding": pricing.id,
            "knowledge_item": capability.id,
            "workflow_task": task.id,
        },
        requirement_text=long_text,
    )


# kind -> the action that names it, and the key that action shows as
_ACTION_FOR = {
    "document": ("upload_client_docs", "document_added"),
    "requirement": ("requirement_confirm", "requirement_confirmed"),
    "compliance_entry": ("compliance_approve", "compliance_approved"),
    "proposal_section": ("proposal_section_edit", "proposal_section_edited"),
    "approval_gate": ("record_gate_decision", "review_decided"),
    "role_match": ("role_select", "candidate_selected"),
    "redteam_finding": ("redteam_finding_resolve", "redteam_finding_resolved"),
    "submission_item": ("submission_item_status_change", "submission_item_changed"),
    "pricing_finding": ("pricing_finding_resolve", "pricing_finding_resolved"),
    "knowledge_item": ("knowledge_select", "knowledge_selected"),
    "workflow_task": ("task_completed", "work_finished"),
}


async def test_every_kind_of_target_is_labelled(client: TestClient, world_factory):
    world = await world_factory()
    targets = await _targets(world)
    await _add(
        *[
            _row(
                world,
                action,
                at(30 * i),
                "tenderos" if kind == "workflow_task" else "admin",
                target=(kind, targets.ids[kind]),
            )
            for i, (kind, (action, _)) in enumerate(_ACTION_FOR.items())
        ]
    )

    entries = _history(client, world, limit=50)["entries"]
    labels = {key: label for e in entries for key, [label] in e["labels"].items()}

    def named(kind: str) -> tuple:
        label = labels[_ACTION_FOR[kind][1]]
        assert (label["kind"], label["id"]) == (kind, str(targets.ids[kind]))
        return (label["name"], label["code"], label["detail"])

    opening = targets.requirement_text[:80]
    assert named("document") == ("schedule-b.docx", None, None)
    assert named("requirement") == (opening, "REQ-007", None)
    assert named("compliance_entry") == (opening, "REQ-007", None)
    assert named("proposal_section") == ("Approach", None, None)
    assert named("approval_gate") == ("requirement_review", None, "pending")
    assert named("role_match") == ("Site lead", None, "Dana Whitfield")
    assert named("redteam_finding") == ("unsupported_claim", None, None)
    assert named("submission_item") == ("Bid security", None, None)
    assert named("pricing_finding") == ("wrong_total", None, "Schedule")
    assert named("knowledge_item") == ("Tunnel ventilation", None, "capability")
    assert named("workflow_task") == ("compliance_analysis", None, None)


async def test_labels_are_three_distinct_targets_newest_first_and_a_removed_one_is_bare(
    client: TestClient, world_factory
):
    world = await world_factory()
    async with UnitOfWork() as uow:
        items = [
            await uow.requirements.create_submission_item(
                tender_id=world.tender,
                name=f"Item {i}",
                mandatory=True,
                content_fingerprint=uuid.uuid4().hex,
            )
            for i in range(5)
        ]
        await uow.commit()
    removed = uuid.uuid4()
    await _add(
        *[
            _row(world, "submission_item_status_change", at(i), target=("submission_item", it.id))
            for i, it in enumerate(items)
        ],
        # The newest target again: counted, not labelled twice.
        _row(
            world, "submission_item_status_change", at(5), target=("submission_item", items[4].id)
        ),
        # A target that no longer exists, in an entry of its own.
        _row(world, "requirement_confirm", at(40), target=("requirement", removed)),
    )

    gone, changed = _history(client, world)["entries"]

    assert changed["count"] == 6
    assert [label["name"] for label in changed["labels"]["submission_item_changed"]] == [
        "Item 4",
        "Item 3",
        "Item 2",
    ]
    assert gone["labels"] == {
        "requirement_confirmed": [
            {"kind": "requirement", "id": str(removed), "name": None, "code": None, "detail": None}
        ]
    }


async def test_an_outsider_is_refused_and_a_bad_cursor_or_limit_is_422(
    client: TestClient, world_factory
):
    world = await world_factory()
    path = f"/tenders/{world.tender}/history"

    assert client.get(path, headers=world.outsider).status_code == 403
    for params in ({"cursor": "not-a-cursor"}, {"limit": 0}, {"limit": 51}):
        response = client.get(path, params=params, headers=world.headers("admin"))
        assert response.status_code == 422, (params, response.text)
