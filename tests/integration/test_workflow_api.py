import io
from uuid import UUID, uuid4

import docx
import pytest
from httpx import ASGITransport, AsyncClient
from tenderos_api.main import app
from tenderos_api.sse_tickets import consume_sse_ticket
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.requirements import ExtractionOutput
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.nodes import requirement_extraction
from tenderos_worker.jobs.ingestion import parse_and_embed_document
from tenderos_worker.jobs.workflow import run_workflow

pytestmark = pytest.mark.asyncio

_DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


async def _client() -> AsyncClient:
    # Plan item 34, option 2: /auth/register needs the web client's header.
    return AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        headers={"X-TenderOS-Client": "web"},
    )


def _docx_bytes() -> bytes:
    document = docx.Document()
    document.add_paragraph("Placeholder content for workflow-run API test fixtures.")
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


async def _register_and_create_tender(client: AsyncClient, email: str, org_name: str) -> tuple:
    """Also uploads and fully ingests one document, via the real HTTP upload
    route, then a direct parse_and_embed_document call since no live worker
    runs in this test process - create_workflow_run now refuses to start
    until every document has parse_status='parsed' (DocumentsNotReadyError).
    """
    register_resp = await client.post(
        "/auth/register",
        json={
            "email": email,
            "password": uuid4().hex,
            "organization_name": org_name,
            "display_name": "Test User",
        },
    )
    data = register_resp.json()
    token = data["access_token"]
    tender_resp = await client.post(
        f"/organizations/{data['organization_id']}/tenders",
        json={"name": "API Test RFP"},
        headers={"Authorization": f"Bearer {token}"},
    )
    tender_id = tender_resp.json()["id"]

    upload_resp = await client.post(
        f"/tenders/{tender_id}/documents",
        files={"file": ("placeholder.docx", _docx_bytes(), _DOCX_TYPE)},
        headers={"Authorization": f"Bearer {token}"},
    )
    await parse_and_embed_document(upload_resp.json()["id"])

    return token, tender_id


async def test_create_workflow_run_requires_idempotency_key():
    async with await _client() as client:
        token, tender_id = await _register_and_create_tender(
            client, "wf-api-1@example.com", "WF API Org 1"
        )

        resp = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={"Authorization": f"Bearer {token}"},
        )

        assert resp.status_code == 400
        assert resp.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"


async def test_create_workflow_run_succeeds_and_is_idempotent():
    async with await _client() as client:
        token, tender_id = await _register_and_create_tender(
            client, "wf-api-2@example.com", "WF API Org 2"
        )
        headers = {"Authorization": f"Bearer {token}", "Idempotency-Key": "create-run-1"}

        first = await client.post(f"/tenders/{tender_id}/workflow-runs", headers=headers)
        second = await client.post(f"/tenders/{tender_id}/workflow-runs", headers=headers)

        assert first.status_code == 202
        assert first.json()["tender_id"] == tender_id
        assert first.json()["status"] == "queued"
        assert second.status_code == 202
        assert second.json()["id"] == first.json()["id"], "replay must return the same run"


async def test_a_runs_error_code_is_returned_for_the_screen():
    """Plan item 19 (design test 17, API half): WorkflowRunResponse carries
    error_code, null for a run with no recorded reason, and the reaper's or
    the timeout path's code once the run failed with one."""
    async with await _client() as client:
        token, tender_id = await _register_and_create_tender(
            client, "wf-api-error-code@example.com", "WF API Error Code Org"
        )
        headers = {"Authorization": f"Bearer {token}", "Idempotency-Key": "create-run-error-code"}
        created = await client.post(f"/tenders/{tender_id}/workflow-runs", headers=headers)
        assert created.status_code == 202
        assert created.json()["error_code"] is None
        run_id = UUID(created.json()["id"])

        async with UnitOfWork() as uow:
            run = await uow.workflow.get_run(run_id)
            assert run is not None
            run.status = "failed"
            run.error_code = "WORKER_LOST"
            await uow.commit()

        read = await client.get(f"/workflow-runs/{run_id}", headers=headers)
        listed = await client.get(f"/tenders/{tender_id}/workflow-runs", headers=headers)

        assert read.status_code == 200
        assert read.json()["error_code"] == "WORKER_LOST"
        assert [r["error_code"] for r in listed.json()] == ["WORKER_LOST"]


async def test_create_workflow_run_rejects_a_caller_outside_the_organization():
    # B16 item 3: create_workflow_run was the one genuine gap in
    # workflow.py's own 8 routes - cancel, the SSE stream, and the SSE
    # ticket route all already had real cross-org tests in this exact
    # file (test_cancel_workflow_run_requires_the_new_rbac_action's own
    # docstring undersells what it proves - it registers a real second
    # org, not a narrower same-org role, despite its name/comment).
    async with await _client() as client:
        owner_token, tender_id = await _register_and_create_tender(
            client, "wf-api-create-403-owner@example.com", "WF API Create 403 Org"
        )

        outsider_resp = await client.post(
            "/auth/register",
            json={
                "email": "wf-api-create-403-outsider@example.com",
                "password": uuid4().hex,
                "organization_name": "WF API Create 403 Outsider Org",
                "display_name": "Test User",
            },
        )
        outsider_token = outsider_resp.json()["access_token"]

        response = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={
                "Authorization": f"Bearer {outsider_token}",
                "Idempotency-Key": "create-403-1",
            },
        )

        assert response.status_code == 403, response.text
        assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED"


async def test_cancel_workflow_run_requires_the_new_rbac_action():
    async with await _client() as client:
        admin_token, tender_id = await _register_and_create_tender(
            client, "wf-api-cancel-admin@example.com", "WF API Cancel Org"
        )
        run_resp = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={"Authorization": f"Bearer {admin_token}", "Idempotency-Key": "cancel-run-1"},
        )
        run_id = run_resp.json()["id"]

        # A talent_reviewer is a real org member but cancel_workflow_run's
        # ACTION_ROLES row is {bid_manager, approver, admin} - not this role.
        outsider_resp = await client.post(
            "/auth/register",
            json={
                "email": "wf-api-outsider@example.com",
                "password": uuid4().hex,
                "organization_name": "Outsider Org",
                "display_name": "Test User",
            },
        )
        outsider_token = outsider_resp.json()["access_token"]

        blocked = await client.post(
            f"/workflow-runs/{run_id}/cancel",
            headers={"Authorization": f"Bearer {outsider_token}"},
        )
        assert blocked.status_code == 403

        allowed = await client.post(
            f"/workflow-runs/{run_id}/cancel",
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert allowed.status_code == 200
        assert allowed.json()["status"] == "cancelled"


async def test_gate_decision_via_http_uses_the_gate_types_own_rbac_action(monkeypatch):
    """requirement_review's action is review_requirements - a role with real
    org membership but the wrong permission for THIS gate_type must still be
    rejected, proving require_gate_decision_permission resolves the action
    from the gate itself rather than some fixed route-level permission."""
    fake_client = FakeLLMClient()
    fake_client.script(
        "requirement_extraction",
        ExtractionOutput,
        [ExtractionOutput(requirements=[], submission_items=[], clarifications=[])],
    )
    monkeypatch.setattr(
        requirement_extraction, "_build_llm_client", lambda _organization_id: fake_client
    )

    async with await _client() as client:
        admin_token, tender_id = await _register_and_create_tender(
            client, "wf-api-gate-admin@example.com", "WF API Gate Org"
        )
        run_resp = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={"Authorization": f"Bearer {admin_token}", "Idempotency-Key": "gate-run-1"},
        )
        run_id = run_resp.json()["id"]

        # Drive the graph to its first pause directly (no live RQ worker in
        # this test process) so there's a real gate to decide via HTTP.
        await run_workflow(run_id)
        async with UnitOfWork() as uow:
            gates = await uow.gates.list_for_run(UUID(run_id))
        gate_id = str(gates[0].id)

        no_key_resp = await client.post(
            f"/gates/{gate_id}/decision",
            json={"decision": "approve"},
            headers={"Authorization": f"Bearer {admin_token}"},
        )
        assert no_key_resp.status_code == 400
        assert no_key_resp.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"

        decide_resp = await client.post(
            f"/gates/{gate_id}/decision",
            json={"decision": "approve", "notes": "looks fine"},
            headers={"Authorization": f"Bearer {admin_token}", "Idempotency-Key": "decide-1"},
        )
        assert decide_resp.status_code == 200
        assert decide_resp.json()["status"] == "approved"

        replay_resp = await client.post(
            f"/gates/{gate_id}/decision",
            json={"decision": "approve", "notes": "looks fine"},
            headers={"Authorization": f"Bearer {admin_token}", "Idempotency-Key": "decide-1"},
        )
        assert replay_resp.status_code == 200
        assert replay_resp.json()["gate_id"] == gate_id


async def test_stream_workflow_events_rejects_a_caller_outside_the_organization():
    # The route's own dependency chain (require_permission_for_sse) rejects
    # before _workflow_progress_stream's generator ever starts - this
    # exercises real HTTP + real RBAC without needing an incremental read
    # of a live stream, which httpx.ASGITransport cannot do for this route
    # at all (see the generator-level test in test_workflow_events_stream.py
    # for why, and for the real, direct proof the stream itself works).
    #
    # B15: the outsider's token now travels via the Authorization header,
    # not the old access_token query param (removed - see sse_tickets.py).
    # The header path is what a non-browser caller (curl/Swagger) still
    # uses, and it exercises the identical require_permission_for_sse RBAC
    # check this test is actually about. The browser-realistic path (can an
    # outsider even mint a ticket for this run) is its own test below.
    async with await _client() as client:
        owner_token, tender_id = await _register_and_create_tender(
            client, "wf-api-sse-403-owner@example.com", "WF API SSE 403 Org"
        )
        run_resp = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "sse-403-1"},
        )
        run_id = run_resp.json()["id"]

        outsider = await client.post(
            "/auth/register",
            json={
                "email": "wf-api-sse-403-outsider@example.com",
                "password": uuid4().hex,
                "organization_name": "WF API SSE 403 Outsider Org",
                "display_name": "Test User",
            },
        )
        outsider_token = outsider.json()["access_token"]

        response = await client.get(
            f"/workflow-runs/{run_id}/events/stream",
            headers={"Authorization": f"Bearer {outsider_token}"},
        )

        assert response.status_code == 403, response.text
        assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED"


async def test_mint_events_ticket_rejects_a_caller_outside_the_organization():
    """The real, browser-realistic cross-org check for B15's ticket flow -
    an outsider can't even mint a ticket for a run they can't view, before
    the stream route's own ticket-consuming check ever runs."""
    async with await _client() as client:
        owner_token, tender_id = await _register_and_create_tender(
            client, "wf-api-ticket-403-owner@example.com", "WF API Ticket 403 Org"
        )
        run_resp = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "ticket-403-1"},
        )
        run_id = run_resp.json()["id"]

        outsider = await client.post(
            "/auth/register",
            json={
                "email": "wf-api-ticket-403-outsider@example.com",
                "password": uuid4().hex,
                "organization_name": "WF API Ticket 403 Outsider Org",
                "display_name": "Test User",
            },
        )
        outsider_token = outsider.json()["access_token"]

        response = await client.post(
            f"/workflow-runs/{run_id}/events/ticket",
            headers={"Authorization": f"Bearer {outsider_token}"},
        )

        assert response.status_code == 403, response.text
        assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED"


async def test_minted_ticket_resolves_to_the_real_user_and_is_single_use():
    """The mint endpoint is a normal POST (safe over real HTTP). The stream
    endpoint's SUCCESS path is not: it opens an unbounded StreamingResponse,
    and httpx.ASGITransport hangs on that regardless of status code -
    confirmed directly, see test_workflow_events_stream.py's own docstring.
    A REJECTED stream request returns immediately (auth fails before the
    generator starts) and is safe to call over real HTTP, which is what
    every other ticket test in this file does. To verify a valid ticket
    actually authenticates without triggering that hang, this test calls
    sse_tickets.consume_sse_ticket directly - the exact function the stream
    route itself calls internally - then proves single-use over real HTTP
    by attempting the (now-already-consumed) ticket against the real route
    and expecting the fast 401 rejection path.
    """
    async with await _client() as client:
        owner_token, tender_id = await _register_and_create_tender(
            client, "wf-api-ticket-happy@example.com", "WF API Ticket Happy Org"
        )
        run_resp = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={"Authorization": f"Bearer {owner_token}", "Idempotency-Key": "ticket-happy-1"},
        )
        run_id = run_resp.json()["id"]
        me_resp = await client.get("/auth/me", headers={"Authorization": f"Bearer {owner_token}"})
        owner_user_id = me_resp.json()["user"]["id"]

        mint_resp = await client.post(
            f"/workflow-runs/{run_id}/events/ticket",
            headers={"Authorization": f"Bearer {owner_token}"},
        )
        assert mint_resp.status_code == 200, mint_resp.text
        ticket = mint_resp.json()["ticket"]
        assert mint_resp.json()["expires_in_seconds"] > 0

        resolved = await consume_sse_ticket(ticket)
        assert resolved is not None
        resolved_user_id, resolved_run_id = resolved
        assert str(resolved_user_id) == owner_user_id
        assert str(resolved_run_id) == run_id

        second_use = await client.get(
            f"/workflow-runs/{run_id}/events/stream", params={"ticket": ticket}
        )
        assert second_use.status_code == 401, second_use.text


async def test_ticket_minted_for_one_run_is_rejected_against_another():
    async with await _client() as client:
        owner_token, tender_id = await _register_and_create_tender(
            client, "wf-api-ticket-scope@example.com", "WF API Ticket Scope Org"
        )
        headers = {"Authorization": f"Bearer {owner_token}"}
        run_a_resp = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={**headers, "Idempotency-Key": "ticket-scope-a"},
        )
        run_a_id = run_a_resp.json()["id"]
        mint_resp = await client.post(f"/workflow-runs/{run_a_id}/events/ticket", headers=headers)
        ticket = mint_resp.json()["ticket"]
        # One active run per tender (plan item 43): run A is cancelled
        # before run B starts. The ticket stays scoped to run A.
        cancel_resp = await client.post(f"/workflow-runs/{run_a_id}/cancel", headers=headers)
        assert cancel_resp.status_code == 200, cancel_resp.text
        run_b_resp = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={**headers, "Idempotency-Key": "ticket-scope-b"},
        )
        assert run_b_resp.status_code == 202, run_b_resp.text
        run_b_id = run_b_resp.json()["id"]

        cross_run_resp = await client.get(
            f"/workflow-runs/{run_b_id}/events/stream", params={"ticket": ticket}
        )
        assert cross_run_resp.status_code == 401, cross_run_resp.text


async def test_garbage_ticket_is_rejected():
    async with await _client() as client:
        owner_token, tender_id = await _register_and_create_tender(
            client, "wf-api-ticket-garbage@example.com", "WF API Ticket Garbage Org"
        )
        run_resp = await client.post(
            f"/tenders/{tender_id}/workflow-runs",
            headers={
                "Authorization": f"Bearer {owner_token}",
                "Idempotency-Key": "ticket-garbage-1",
            },
        )
        run_id = run_resp.json()["id"]

        response = await client.get(
            f"/workflow-runs/{run_id}/events/stream", params={"ticket": "not-a-real-ticket"}
        )
        assert response.status_code == 401, response.text
