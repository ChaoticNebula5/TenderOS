"""Route-level coverage for workflow.py (G3) - the genuine gaps, plus the
view_workflow RBAC retrofit. POST /tenders/{id}/workflow-runs and
POST /workflow-runs/{id}/cancel already have real HTTP-level coverage in
tests/integration/test_workflow_api.py (httpx.AsyncClient/ASGITransport,
predating B13 - missed during this block's own original planning
inventory, corrected here rather than silently duplicated).
GET /workflow-runs/{id}, .../tasks, .../events, and the new
GET /tenders/{id}/workflow-runs had none anywhere before this file.

All four GET routes moved from create_bid (bid_manager/admin only) to the
new view_workflow action (all seven roles - see rbac.py's own rationale).
The RBAC tests below assert the corrected behavior directly - a Talent
reviewer succeeds, a non-member is rejected - not the old create_bid
boundary reworded to still pass. Asserting whatever the code currently
does, rather than what it should do, is exactly how
set_candidate_selection's own RBAC bug passed its test twice while
broken."""

import io
import uuid
from datetime import UTC, datetime, timedelta

import docx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select, update
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.outbox import OutboxEvent
from tenderos_backend.db.models.tender import CLOSED_TENDER_STATUSES
from tenderos_backend.db.models.workflow import WorkflowRun, WorkflowTask
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.events.outbox_events import EVENT_WORKFLOW_RUN_CREATED
from tenderos_worker.jobs.ingestion import parse_and_embed_document

pytestmark = pytest.mark.asyncio

_DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def _docx_bytes() -> bytes:
    document = docx.Document()
    document.add_paragraph("Placeholder content for workflow route test fixtures.")
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


async def _tender_with_parsed_document(client: TestClient, headers: dict, org_id: str) -> str:
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Workflow Route Test Bid"},
        headers=headers,
    ).json()
    upload = client.post(
        f"/tenders/{tender['id']}/documents",
        files={"file": ("rfp.docx", _docx_bytes(), _DOCX_TYPE)},
        headers=headers,
    )
    # No live worker in this test process - same direct call
    # test_workflow_api.py's own fixture already established.
    await parse_and_embed_document(upload.json()["id"])
    return tender["id"]


async def test_create_workflow_run_rejects_when_documents_are_not_parsed(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "No Documents Bid"}, headers=headers
    ).json()

    response = client.post(
        f"/tenders/{tender['id']}/workflow-runs",
        headers={**headers, "Idempotency-Key": "no-docs-run"},
    )

    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "DOCUMENTS_NOT_READY"
    # Of the refusals of a start, WORKFLOW_RUN_ACTIVE and BID_CLOSED carry
    # details; this one does not (plan item 43).
    assert "details" not in response.json()["error"]


def _start(client: TestClient, headers: dict, tender_id: str, key: str):
    return client.post(
        f"/tenders/{tender_id}/workflow-runs", headers={**headers, "Idempotency-Key": key}
    )


def _set_status(client: TestClient, headers: dict, tender_id: str, status: str) -> None:
    response = client.patch(f"/tenders/{tender_id}", json={"status": status}, headers=headers)
    assert response.status_code == 200, response.text


async def _run_rows(tender_id: str) -> tuple[int, int, int]:
    """The bid's runs, the outbox rows that start one, and the audit rows
    that say who did."""
    async with UnitOfWork() as uow:
        runs = await uow.session.scalar(
            select(func.count())
            .select_from(WorkflowRun)
            .where(WorkflowRun.tender_id == uuid.UUID(tender_id))
        )
        events = await uow.session.scalar(
            select(func.count())
            .select_from(OutboxEvent)
            .where(
                OutboxEvent.event_type == EVENT_WORKFLOW_RUN_CREATED,
                OutboxEvent.payload["tender_id"].astext == tender_id,
            )
        )
        rows = await uow.session.scalar(
            select(func.count())
            .select_from(AuditEvent)
            .where(
                AuditEvent.action == "create_workflow_run",
                AuditEvent.tender_id == uuid.UUID(tender_id),
            )
        )
    return runs, events, rows


@pytest.mark.parametrize("status", CLOSED_TENDER_STATUSES)
async def test_no_run_starts_on_a_closed_bid_and_one_opened_again_can_start(
    client: TestClient, register_actor, status
):
    headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, headers, org_id)
    _set_status(client, headers, tender_id, status)

    refused = _start(client, headers, tender_id, "closed")

    assert refused.status_code == 409, refused.text
    assert refused.json() == {
        "error": {
            "code": "BID_CLOSED",
            "message": "This bid is closed, so a run cannot start.",
            "details": {"status": status},
        }
    }
    assert await _run_rows(tender_id) == (0, 0, 0)

    # The same press again, once the bid is open: a refusal keeps no reply.
    _set_status(client, headers, tender_id, "created")
    started = _start(client, headers, tender_id, "closed")
    assert started.status_code == 202, started.text
    assert await _run_rows(tender_id) == (1, 1, 1)


async def test_the_order_a_start_is_judged_in(client: TestClient, register_actor):
    """The reply already given first, then whether there is such a bid, then
    whether it is closed, then whether its documents are read."""
    headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, headers, org_id)
    first = _start(client, headers, tender_id, "before-the-close")
    assert first.status_code == 202, first.text
    _set_status(client, headers, tender_id, "submitted")

    # The same press sent again gets its own answer, closed or not. A new
    # one is refused for the bid, with a run still active on it.
    replayed = _start(client, headers, tender_id, "before-the-close")
    assert (replayed.status_code, replayed.json()) == (202, first.json())
    assert _start(client, headers, tender_id, "new").json()["error"]["code"] == "BID_CLOSED"

    unknown = _start(client, headers, str(uuid.uuid4()), "unknown")
    assert unknown.status_code == 404, unknown.text

    # Closed, and with no document read either.
    empty = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Closed and empty"}, headers=headers
    ).json()
    _set_status(client, headers, empty["id"], "withdrawn")
    assert _start(client, headers, empty["id"], "empty").json()["error"]["code"] == "BID_CLOSED"


async def test_a_second_run_while_one_is_active_answers_409_naming_it(
    client: TestClient, register_actor
):
    """Phase 4 plan item 43: a second Start processing, with its own
    Idempotency-Key (each click mints one), is refused with the active
    run's id, not a 500 from the unique index and not a second run."""
    headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, headers, org_id)
    first = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**headers, "Idempotency-Key": "first-click"},
    )
    assert first.status_code == 202, first.text

    second = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**headers, "Idempotency-Key": "second-click"},
    )

    assert second.status_code == 409, second.text
    assert second.json() == {
        "error": {
            "code": "WORKFLOW_RUN_ACTIVE",
            "message": "This tender already has a workflow run in progress.",
            "details": {"active_run_id": first.json()["id"]},
        }
    }
    runs = client.get(f"/tenders/{tender_id}/workflow-runs", headers=headers).json()
    assert [run["id"] for run in runs] == [first.json()["id"]]


async def test_get_workflow_run_returns_the_real_run(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, headers, org_id)
    created = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**headers, "Idempotency-Key": "get-run-1"},
    ).json()

    response = client.get(f"/workflow-runs/{created['id']}", headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["tender_id"] == tender_id
    assert response.json()["status"] == "queued"


async def test_get_workflow_run_404s_for_an_unknown_id(client: TestClient, register_actor):
    headers, _, _org_id = register_actor()

    response = client.get(f"/workflow-runs/{uuid.uuid4()}", headers=headers)

    assert response.status_code == 404, response.text


async def test_list_workflow_tasks_returns_an_empty_list_before_any_task_exists(
    client: TestClient, register_actor
):
    # No live RQ worker in this test process - the run is created but never
    # actually driven through the graph, so an empty list (not a 404 or
    # error) is the real, correct response at this point.
    headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, headers, org_id)
    created = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**headers, "Idempotency-Key": "list-tasks-1"},
    ).json()

    response = client.get(f"/workflow-runs/{created['id']}/tasks", headers=headers)

    assert response.status_code == 200, response.text
    assert response.json() == []


async def test_list_workflow_events_includes_the_creation_audit_event(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, headers, org_id)
    created = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**headers, "Idempotency-Key": "list-events-1"},
    ).json()

    response = client.get(f"/workflow-runs/{created['id']}/events", headers=headers)

    assert response.status_code == 200, response.text
    actions = [event["action"] for event in response.json()]
    assert "create_workflow_run" in actions


async def test_list_workflow_runs_returns_all_runs_for_the_tender_newest_first(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, headers, org_id)
    first = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**headers, "Idempotency-Key": "list-runs-1"},
    ).json()
    client.post(f"/workflow-runs/{first['id']}/cancel", headers=headers)
    second = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**headers, "Idempotency-Key": "list-runs-2"},
    ).json()

    response = client.get(f"/tenders/{tender_id}/workflow-runs", headers=headers)

    assert response.status_code == 200, response.text
    ids = [run["id"] for run in response.json()]
    assert ids == [second["id"], first["id"]], "must be newest-first, both runs present"


async def test_workflow_run_routes_are_readable_by_every_role_that_is_a_real_member(
    client: TestClient, register_actor, add_member_with_role
):
    # view_workflow's own point: a Talent reviewer - one of the five roles
    # create_bid used to lock out - must succeed, not be rejected. This is
    # the corrected behavior itself, not a boundary check around it.
    admin_headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, admin_headers, org_id)
    created = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**admin_headers, "Idempotency-Key": "member-role-run"},
    ).json()

    member_email = f"{uuid.uuid4()}@example.com"
    member_headers, _, _ = register_actor(email=member_email)
    add_member_with_role(admin_headers, org_id, member_email, "talent_reviewer")

    for path in (
        f"/tenders/{tender_id}/workflow-runs",
        f"/workflow-runs/{created['id']}",
        f"/workflow-runs/{created['id']}/tasks",
        f"/workflow-runs/{created['id']}/events",
    ):
        response = client.get(path, headers=member_headers)
        assert response.status_code == 200, f"{path}: {response.text}"


async def test_workflow_run_routes_reject_a_non_member(client: TestClient, register_actor):
    # view_workflow's real seven-role breadth means there is no role left
    # to test rejection with - all seven roles that exist are in the set.
    # The only rejection left is someone who isn't a member of THIS
    # organization - which register_actor's own second call proves as a
    # genuine cross-org case, not an unauthenticated stranger:
    # auth_service.register always creates a full org+ADMIN membership
    # together, so outsider_headers below belongs to a real Admin (a
    # permitted role) of a DIFFERENT organization. This is the same
    # "target-org authorization for the broad view actions" property
    # CodeRabbit's review asked to have verified with a real request
    # rather than trusted from reading dependencies.py's
    # _resolve_organization_id/_check_permission chain alone.
    admin_headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, admin_headers, org_id)
    created = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**admin_headers, "Idempotency-Key": "non-member-run"},
    ).json()

    outsider_headers, _, _ = register_actor()

    for path in (
        f"/tenders/{tender_id}/workflow-runs",
        f"/workflow-runs/{created['id']}",
        f"/workflow-runs/{created['id']}/tasks",
        f"/workflow-runs/{created['id']}/events",
    ):
        response = client.get(path, headers=outsider_headers)
        assert response.status_code == 403, f"{path}: {response.text}"
        assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED"


@pytest.mark.parametrize(
    ("case", "error_code", "due", "run_status", "retrying", "provider"),
    [
        ("waiting on the provider", "RateLimitedError", True, "running", True, True),
        ("waiting after a job timeout", "JobTimeoutException", True, "running", True, False),
        ("no retry scheduled", "RateLimitedError", False, "running", False, False),
        ("run no longer running", "RateLimitedError", True, "failed", False, False),
    ],
    ids=lambda value: value if isinstance(value, str) and " " in value else None,
)
async def test_a_task_reads_retrying_only_while_its_scheduled_retry_waits(
    client: TestClient, register_actor, case, error_code, due, run_status, retrying, provider
):
    """Plan item 123a (Q7 as changed): retrying = failed, the run running,
    and retry_due_at set; waiting_on_provider when the failure was the AI
    provider's. The run's status is written straight to the row here, with
    retry_due_at left set, so the run condition is tested on its own."""
    headers, _, org_id = register_actor()
    tender_id = await _tender_with_parsed_document(client, headers, org_id)
    created = client.post(
        f"/tenders/{tender_id}/workflow-runs",
        headers={**headers, "Idempotency-Key": f"retrying-{uuid.uuid4()}"},
    ).json()
    run_id = uuid.UUID(created["id"])
    due_at = datetime.now(UTC) + timedelta(seconds=60)
    async with UnitOfWork() as uow:
        task = await uow.workflow.create_task(
            run_id, "requirement_extraction", "requirement_extraction", "requirements", 10, {}
        )
        await uow.session.execute(
            update(WorkflowRun).where(WorkflowRun.id == run_id).values(status=run_status)
        )
        await uow.session.execute(
            update(WorkflowTask)
            .where(WorkflowTask.id == task.id)
            .values(status="failed", error_code=error_code, retry_due_at=due_at if due else None)
        )
        await uow.commit()

    response = client.get(f"/workflow-runs/{run_id}/tasks", headers=headers)

    assert response.status_code == 200, response.text
    (body,) = response.json()
    assert (body["retrying"], body["waiting_on_provider"]) == (retrying, provider), case
    assert (body["retry_due_at"] is not None) == due


async def test_stream_workflow_events_rejects_a_missing_token(client: TestClient):
    # The real streaming-delivery case (a real task.created event arriving
    # over the open connection) needs true incremental reads, which this
    # file's own sync TestClient fixture doesn't support against an
    # infinite generator - see test_workflow_api.py::
    # test_stream_workflow_events_delivers_a_real_task_created_event,
    # which uses this project's own httpx.AsyncClient/ASGITransport pattern
    # instead. This one 401 check doesn't need streaming at all - the
    # dependency rejects before the route body, let alone the generator,
    # ever runs - so it stays here with every other RBAC/auth check in
    # this file.
    response = client.get(f"/workflow-runs/{uuid.uuid4()}/events/stream")

    assert response.status_code == 401, response.text
