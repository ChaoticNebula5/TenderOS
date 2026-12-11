"""PR 59 (item 66's B10), at the HTTP level: the decision side of a
send-back. What the graph does with it is test_send_back_topology.py (stub
nodes) and, from step 5, the real-node tests.

- A send-back (Request changes on one of the five reviews) needs a note:
  missing, empty or whitespace is 422 SEND_BACK_NOTE_REQUIRED.
- Any note on any decision is at most 2,000 characters: one more is 422
  NOTE_TOO_LONG, exactly 2,000 is accepted.
- The cost budget gate offers Approve or Stop only: Request changes there is
  422 SEND_BACK_NOT_OFFERED, and its allowed_decisions omit it.
- A run is sent back at most max_send_backs times: the next is 409
  SEND_BACK_LIMIT_REACHED with details.limit, and from then on every review
  of the run omits Request changes. The count is the run's own.
- A send-back records its number and step in the decision, writes a
  gate_sent_back audit row with the note and the step, and shows in the
  history as review_sent_back. The run's responses carry the count and the
  limit.
- Sign-off is not a send-back (until PR 60): Request changes there needs no
  note, takes no number, writes record_gate_decision and is not counted.

Every refusal writes nothing: the gate stays pending and no audit row is
added. Gates are hand-built rows (no graph run), as test_gate_people_routes.py
does. Every value is fake.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key

NOTE = "The bond clause on page 4 was missed; read the annex again."
ALL_THREE = ["approve", "reject", "request_changes"]
APPROVE_OR_STOP = ["approve", "reject"]

_SUMMARIES = {
    "requirement_review": dict.fromkeys(
        (
            "requirement_count",
            "mandatory_count",
            "unverified_mandatory_count",
            "submission_item_count",
            "clarification_count",
        ),
        0,
    ),
    "compliance_review": {"compliance_entry_count": 0, "pending_count": 0, "high_risk_count": 0},
    "cost_budget": {"accumulated_cost_usd": 1.5, "budget_usd": 1.0, "overage_usd": 0.5},
    "final_readiness": {"ready": False, "blockers": [], "counts": None, "degraded_stages": []},
}


def _tender(client: TestClient, headers: dict, org_id: str) -> uuid.UUID:
    response = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Send-back bid"}, headers=headers
    )
    assert response.status_code == 201, response.text
    return uuid.UUID(response.json()["id"])


async def _run(tender_id: uuid.UUID, max_send_backs: int | None = None) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {}, max_send_backs=max_send_backs)
        await uow.commit()
    return run.id


async def _open(tender_id: uuid.UUID, run_id: uuid.UUID, gate_type: str) -> uuid.UUID:
    """A pending gate of `gate_type` on the run, keyed like a first opening
    (plan version 0, unique per type on the run)."""
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        await uow.gates.create(
            gate_id,
            tender_id,
            run_id,
            derive_gate_key(gate_type, 0),
            gate_type,
            build_gate_payload(
                gate_id, gate_type, run_id, targets=[], summary=_SUMMARIES[gate_type]
            ),
        )
        await uow.commit()
    return gate_id


def _decide(client: TestClient, headers: dict, gate_id, decision: str, notes: str | None = None):
    body: dict = {"decision": decision}
    if notes is not None:
        body["notes"] = notes
    return client.post(
        f"/gates/{gate_id}/decision",
        json=body,
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )


def _gate(client: TestClient, headers: dict, gate_id) -> dict:
    response = client.get(f"/gates/{gate_id}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _run_body(client: TestClient, headers: dict, run_id) -> dict:
    response = client.get(f"/workflow-runs/{run_id}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


async def _audit(tender_id: uuid.UUID) -> list[AuditEvent]:
    async with UnitOfWork() as uow:
        result = await uow.session.execute(
            select(AuditEvent)
            .where(
                AuditEvent.tender_id == tender_id,
                AuditEvent.action.in_(("gate_sent_back", "record_gate_decision")),
            )
            .order_by(AuditEvent.created_at)
        )
        return list(result.scalars().all())


def _refused(response, status: int, code: str) -> dict:
    assert response.status_code == status, response.text
    error = response.json()["error"]
    assert error["code"] == code
    return error


@pytest.mark.asyncio
@pytest.mark.parametrize("notes", [None, "", "   \n\t"])
async def test_a_send_back_needs_a_note(client: TestClient, register_actor, notes):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    gate_id = await _open(tender_id, await _run(tender_id), "requirement_review")

    refused = _decide(client, admin, gate_id, "request_changes", notes)

    _refused(refused, 422, "SEND_BACK_NOTE_REQUIRED")
    assert _gate(client, admin, gate_id)["status"] == "pending"
    assert await _audit(tender_id) == []


@pytest.mark.asyncio
@pytest.mark.parametrize("decision", ["approve", "reject", "request_changes"])
async def test_a_note_over_2000_characters_is_refused_on_any_decision(
    client: TestClient, register_actor, decision
):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    gate_id = await _open(tender_id, await _run(tender_id), "compliance_review")

    refused = _decide(client, admin, gate_id, decision, "x" * 2001)

    error = _refused(refused, 422, "NOTE_TOO_LONG")
    assert error["details"] == {"limit": "2000"}
    assert _gate(client, admin, gate_id)["status"] == "pending"
    assert await _audit(tender_id) == []


@pytest.mark.asyncio
async def test_a_note_of_exactly_2000_characters_is_accepted(client: TestClient, register_actor):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    gate_id = await _open(tender_id, await _run(tender_id), "compliance_review")

    decided = _decide(client, admin, gate_id, "request_changes", "y" * 2000)

    assert decided.status_code == 200, decided.text
    assert decided.json()["decision_payload"]["notes"] == "y" * 2000


@pytest.mark.asyncio
async def test_the_cost_gate_offers_approve_or_stop_only(client: TestClient, register_actor):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    gate_id = await _open(tender_id, await _run(tender_id), "cost_budget")

    assert _gate(client, admin, gate_id)["allowed_decisions"] == APPROVE_OR_STOP
    refused = _decide(client, admin, gate_id, "request_changes", NOTE)

    _refused(refused, 422, "SEND_BACK_NOT_OFFERED")
    assert _gate(client, admin, gate_id)["status"] == "pending"
    assert await _audit(tender_id) == []


@pytest.mark.asyncio
async def test_a_send_back_records_its_number_step_audit_row_and_history_key(
    client: TestClient, register_actor
):
    admin, admin_id, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    run_id = await _run(tender_id)
    gate_id = await _open(tender_id, run_id, "requirement_review")
    before = _run_body(client, admin, run_id)
    assert (before["send_back_count"], before["max_send_backs"]) == (0, 3)
    assert _gate(client, admin, gate_id)["allowed_decisions"] == ALL_THREE

    decided = _decide(client, admin, gate_id, "request_changes", NOTE)

    assert decided.status_code == 200, decided.text
    body = decided.json()
    assert body["status"] == "changes_requested"
    payload = body["decision_payload"]
    assert (payload["send_back_number"], payload["send_back_step"]) == (
        1,
        "extracting_requirements",
    )
    assert payload["notes"] == NOTE
    # A first opening names no gate it reopens.
    assert (body["reopened_from_gate_id"], body["send_back_number"]) == (None, None)

    [row] = await _audit(tender_id)
    assert row.action == "gate_sent_back"
    assert (row.actor_id, row.workflow_run_id) == (admin_id, run_id)
    keys = ("gate_type", "notes", "send_back_number", "send_back_step")
    assert {k: row.after[k] for k in keys} == {
        "gate_type": "requirement_review",
        "send_back_step": "extracting_requirements",
        "send_back_number": 1,
        "notes": NOTE,
    }

    entries = client.get(f"/tenders/{tender_id}/history", headers=admin).json()["entries"]
    counts = {key: n for entry in entries for key, n in entry["counts"].items()}
    assert counts.get("review_sent_back") == 1
    assert "review_decided" not in counts
    # The history serves the key, never the note.
    assert NOTE not in str(entries)

    after = _run_body(client, admin, run_id)
    assert (after["send_back_count"], after["max_send_backs"]) == (1, 3)
    [listed] = client.get(f"/tenders/{tender_id}/workflow-runs", headers=admin).json()
    assert listed["send_back_count"] == 1


@pytest.mark.asyncio
async def test_at_the_limit_request_changes_is_refused_and_no_longer_offered(
    client: TestClient, register_actor
):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    run_id = await _run(tender_id, max_send_backs=1)
    first = await _open(tender_id, run_id, "requirement_review")
    assert _decide(client, admin, first, "request_changes", NOTE).status_code == 200
    second = await _open(tender_id, run_id, "compliance_review")
    final = await _open(tender_id, run_id, "final_readiness")

    # Every review of the run now omits Request changes; sign-off keeps it.
    assert _gate(client, admin, second)["allowed_decisions"] == APPROVE_OR_STOP
    listed = {
        g["gate_type"]: g["allowed_decisions"]
        for g in client.get(f"/workflow-runs/{run_id}/gates", headers=admin).json()
    }
    assert listed["compliance_review"] == APPROVE_OR_STOP
    assert listed["final_readiness"] == ALL_THREE
    refused = _decide(client, admin, second, "request_changes", NOTE)

    error = _refused(refused, 409, "SEND_BACK_LIMIT_REACHED")
    assert error["details"] == {"limit": "1"}
    assert _gate(client, admin, second)["status"] == "pending"
    assert [row.action for row in await _audit(tender_id)] == ["gate_sent_back"]
    assert _run_body(client, admin, run_id)["send_back_count"] == 1
    # Approve and Stop stay offered, and decide.
    assert _decide(client, admin, second, "approve").status_code == 200
    assert _gate(client, admin, final)["status"] == "pending"


@pytest.mark.asyncio
async def test_a_sign_off_request_changes_does_not_use_up_the_limit(
    client: TestClient, register_actor
):
    """Mutation 19 on the decision's own count (count_sent_back, the limit
    check), not only the run response's: a run whose sign-off was decided
    Request changes still has its whole limit for the five reviews. The row
    is made through the route; the graph would have ended the run there, so
    this state is reached only by hand in PR 59. PR 60's pick-a-step reaches
    it, and the limit and the response must count the same gates."""
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    run_id = await _run(tender_id, max_send_backs=1)
    sign_off = await _open(tender_id, run_id, "final_readiness")
    assert _decide(client, admin, sign_off, "request_changes").status_code == 200
    review = await _open(tender_id, run_id, "requirement_review")

    decided = _decide(client, admin, review, "request_changes", NOTE)

    assert decided.status_code == 200, decided.text
    assert decided.json()["decision_payload"]["send_back_number"] == 1
    assert _run_body(client, admin, run_id)["send_back_count"] == 1


@pytest.mark.asyncio
async def test_the_count_is_the_runs_own(client: TestClient, register_actor):
    """A send-back on an earlier run of the bid does not count toward a
    later run's limit."""
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    earlier = await _run(tender_id, max_send_backs=1)
    sent = await _open(tender_id, earlier, "requirement_review")
    assert _decide(client, admin, sent, "request_changes", NOTE).status_code == 200
    async with UnitOfWork() as uow:
        await uow.workflow.update_run_status(earlier, "cancelled")
        await uow.commit()
    later = await _run(tender_id, max_send_backs=1)
    gate_id = await _open(tender_id, later, "requirement_review")

    assert _gate(client, admin, gate_id)["allowed_decisions"] == ALL_THREE
    decided = _decide(client, admin, gate_id, "request_changes", NOTE)

    assert decided.status_code == 200, decided.text
    assert decided.json()["decision_payload"]["send_back_number"] == 1


@pytest.mark.asyncio
async def test_sign_off_request_changes_is_not_a_send_back(client: TestClient, register_actor):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    run_id = await _run(tender_id, max_send_backs=0)
    gate_id = await _open(tender_id, run_id, "final_readiness")

    # Offered at a limit of 0, and decided without a note.
    assert _gate(client, admin, gate_id)["allowed_decisions"] == ALL_THREE
    decided = _decide(client, admin, gate_id, "request_changes")

    assert decided.status_code == 200, decided.text
    payload = decided.json()["decision_payload"]
    assert "send_back_number" not in payload and "send_back_step" not in payload
    [row] = await _audit(tender_id)
    assert row.action == "record_gate_decision"
    # Its gate is in changes_requested, but it is not counted: the count is
    # the five reviews' only.
    assert _run_body(client, admin, run_id)["send_back_count"] == 0
