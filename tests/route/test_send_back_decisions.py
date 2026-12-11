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
- PR 60: the sign-off's Request changes is a send-back too. It names the
  step to send the bid back to (send_back_to): without one it is 422
  SEND_BACK_STEP_REQUIRED, and a step on any other gate or decision is 422
  SEND_BACK_STEP_NOT_OFFERED, refused before readiness is read. It needs a
  note, counts toward the run's limit (at the limit the sign-off offers
  Approve and Stop, and no steps), records its number, step and pick, and
  is gate_sent_back and review_sent_back. Asked again by the same approver,
  the same step replays and another step is 409 GATE_ALREADY_DECIDED. A
  sent-back sign-off records no readiness report; the reopened one records
  its own on approval.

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


def _decide(
    client: TestClient,
    headers: dict,
    gate_id,
    decision: str,
    notes: str | None = None,
    send_back_to: str | None = None,
    **extra,
):
    body: dict = {"decision": decision, **extra}
    if notes is not None:
        body["notes"] = notes
    if send_back_to is not None:
        body["send_back_to"] = send_back_to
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

    # Every review of the run now omits Request changes, and since PR 60 so
    # does the sign-off (its Request changes counts toward the limit too).
    assert _gate(client, admin, second)["allowed_decisions"] == APPROVE_OR_STOP
    listed = {
        g["gate_type"]: g["allowed_decisions"]
        for g in client.get(f"/workflow-runs/{run_id}/gates", headers=admin).json()
    }
    assert listed["compliance_review"] == APPROVE_OR_STOP
    assert listed["final_readiness"] == APPROVE_OR_STOP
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
async def test_sign_off_send_back_counts_toward_the_limit(client: TestClient, register_actor):
    """PR 60 (D10), replacing PR 59's "does not use up the limit": the
    decision's own count (count_sent_back, the limit check) and the run
    response's count the sign-off now, so after it a review's send-back at a
    limit of 1 is refused. Mutation 1's killer."""
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    run_id = await _run(tender_id, max_send_backs=1)
    sign_off = await _open(tender_id, run_id, "final_readiness")
    sent = _decide(client, admin, sign_off, "request_changes", NOTE, "compliance")
    assert sent.status_code == 200, sent.text
    review = await _open(tender_id, run_id, "compliance_review")

    refused = _decide(client, admin, review, "request_changes", NOTE)

    _refused(refused, 409, "SEND_BACK_LIMIT_REACHED")
    assert _run_body(client, admin, run_id)["send_back_count"] == 1
    [listed] = client.get(f"/tenders/{tender_id}/workflow-runs", headers=admin).json()
    assert listed["send_back_count"] == 1


@pytest.mark.asyncio
async def test_at_the_limit_sign_off_offers_approve_and_reject(client: TestClient, register_actor):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    run_id = await _run(tender_id, max_send_backs=0)
    gate_id = await _open(tender_id, run_id, "final_readiness")

    gate = _gate(client, admin, gate_id)
    assert (gate["allowed_decisions"], gate["send_back_steps"]) == (APPROVE_OR_STOP, [])
    refused = _decide(client, admin, gate_id, "request_changes", NOTE, "team")

    _refused(refused, 409, "SEND_BACK_LIMIT_REACHED")
    assert _gate(client, admin, gate_id)["status"] == "pending"
    assert await _audit(tender_id) == []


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
async def test_sign_off_send_back_records_its_number_step_and_pick(
    client: TestClient, register_actor
):
    """PR 60, replacing PR 59's "is not a send-back": the sign-off's Request
    changes is one, with the step it was sent back to beside the step the
    run goes to, in the decision, the audit row and the history."""
    admin, admin_id, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    run_id = await _run(tender_id)
    gate_id = await _open(tender_id, run_id, "final_readiness")
    gate = _gate(client, admin, gate_id)
    assert gate["allowed_decisions"] == ALL_THREE
    assert gate["send_back_steps"] == ["requirements", "compliance", "team", "pricing", "proposal"]
    assert gate["kept_sections"] is None

    decided = _decide(client, admin, gate_id, "request_changes", NOTE, "requirements")

    assert decided.status_code == 200, decided.text
    body = decided.json()
    assert body["status"] == "changes_requested"
    # A decided sign-off offers no steps.
    assert body["send_back_steps"] == []
    payload = body["decision_payload"]
    assert (payload["send_back_number"], payload["send_back_step"], payload["send_back_to"]) == (
        1,
        "extracting_requirements",
        "requirements",
    )
    [row] = await _audit(tender_id)
    assert row.action == "gate_sent_back"
    assert (row.actor_id, row.workflow_run_id) == (admin_id, run_id)
    keys = ("gate_type", "notes", "send_back_number", "send_back_step", "send_back_to")
    assert {k: row.after[k] for k in keys} == {
        "gate_type": "final_readiness",
        "notes": NOTE,
        "send_back_number": 1,
        "send_back_step": "extracting_requirements",
        "send_back_to": "requirements",
    }
    entries = client.get(f"/tenders/{tender_id}/history", headers=admin).json()["entries"]
    counts = {key: n for entry in entries for key, n in entry["counts"].items()}
    assert counts.get("review_sent_back") == 1
    assert NOTE not in str(entries)
    assert _run_body(client, admin, run_id)["send_back_count"] == 1


@pytest.mark.asyncio
async def test_a_decided_sign_off_replays_only_its_own_step(client: TestClient, register_actor):
    """PR 60, mutation 12, one request after another: once the sign-off is
    sent back, the same approver asking again with the same step is a replay
    (200, nothing new written); with another step it is 409
    GATE_ALREADY_DECIDED, since a 200 would confirm a step that will not
    run. The race test covers the two arriving together."""
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    run_id = await _run(tender_id)
    gate_id = await _open(tender_id, run_id, "final_readiness")
    first = _decide(client, admin, gate_id, "request_changes", NOTE, "compliance")
    assert first.status_code == 200, first.text

    again = _decide(client, admin, gate_id, "request_changes", NOTE, "compliance")
    assert again.status_code == 200, again.text
    assert again.json()["decision_payload"] == first.json()["decision_payload"]

    other = _decide(client, admin, gate_id, "request_changes", NOTE, "pricing")
    _refused(other, 409, "GATE_ALREADY_DECIDED")

    payload = _gate(client, admin, gate_id)["decision_payload"]
    assert (payload["send_back_to"], payload["send_back_number"]) == ("compliance", 1)
    assert [row.action for row in await _audit(tender_id)] == ["gate_sent_back"]
    assert _run_body(client, admin, run_id)["send_back_count"] == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("send_back_to", [None, "null"])
async def test_sign_off_send_back_needs_a_step(client: TestClient, register_actor, send_back_to):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    gate_id = await _open(tender_id, await _run(tender_id), "final_readiness")

    extra = {} if send_back_to is None else {"send_back_to": None}
    refused = _decide(client, admin, gate_id, "request_changes", NOTE, **extra)

    error = _refused(refused, 422, "SEND_BACK_STEP_REQUIRED")
    assert error["message"] == "Sending the sign-off back needs a step. Pick the step to do again."
    assert _gate(client, admin, gate_id)["status"] == "pending"
    assert await _audit(tender_id) == []


@pytest.mark.asyncio
async def test_sign_off_send_back_to_an_unknown_step_is_refused_by_the_schema(
    client: TestClient, register_actor
):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    gate_id = await _open(tender_id, await _run(tender_id), "final_readiness")

    refused = _decide(client, admin, gate_id, "request_changes", NOTE, "graph")

    assert refused.status_code == 422, refused.text
    assert _gate(client, admin, gate_id)["status"] == "pending"


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("gate_type", "decision"),
    [
        ("requirement_review", "request_changes"),
        ("compliance_review", "approve"),
        ("compliance_review", "reject"),
        ("cost_budget", "request_changes"),
        ("final_readiness", "approve"),
        ("final_readiness", "reject"),
    ],
)
async def test_a_step_is_refused_on_every_other_gate_and_decision(
    client: TestClient, register_actor, gate_type, decision
):
    """Mutation 13's killer. Refused before anything else: on the cost gate
    before SEND_BACK_NOT_OFFERED, and on the sign-off's approval before
    readiness is read or generated (no report is stored)."""
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    gate_id = await _open(tender_id, await _run(tender_id), gate_type)

    refused = _decide(client, admin, gate_id, decision, NOTE, "pricing", waive=True)

    error = _refused(refused, 422, "SEND_BACK_STEP_NOT_OFFERED")
    assert error["message"] == (
        "Only the sign-off's Request changes picks a step to send the bid back to."
    )
    assert _gate(client, admin, gate_id)["status"] == "pending"
    assert await _audit(tender_id) == []
    async with UnitOfWork() as uow:
        assert await uow.readiness.get_latest_for_tender(tender_id) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("notes", [None, "", "   "])
async def test_sign_off_send_back_needs_a_note(client: TestClient, register_actor, notes):
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    gate_id = await _open(tender_id, await _run(tender_id), "final_readiness")

    refused = _decide(client, admin, gate_id, "request_changes", notes, "proposal")

    _refused(refused, 422, "SEND_BACK_NOTE_REQUIRED")
    assert _gate(client, admin, gate_id)["status"] == "pending"
    assert await _audit(tender_id) == []


@pytest.mark.asyncio
async def test_the_sent_back_sign_off_records_no_report_and_the_reopened_one_records_its_own(
    client: TestClient, register_actor
):
    """D13 and D17: readiness is read for an approval only, so a sent-back
    sign-off records no report. The sign-off the redo reopens is approved
    against its own report, which B11 reads as the latest approved sign-off."""
    admin, _, org_id = register_actor()
    tender_id = _tender(client, admin, org_id)
    run_id = await _run(tender_id)
    first = await _open(tender_id, run_id, "final_readiness")
    sent = _decide(client, admin, first, "request_changes", NOTE, "pricing")
    assert sent.status_code == 200, sent.text
    reopened = uuid.uuid4()
    async with UnitOfWork() as uow:
        assert await uow.readiness.get_latest_for_tender(tender_id) is None
        await uow.gates.create(
            reopened,
            tender_id,
            run_id,
            derive_gate_key("final_readiness", 0, 1),
            "final_readiness",
            build_gate_payload(
                reopened,
                "final_readiness",
                run_id,
                targets=[],
                summary=_SUMMARIES["final_readiness"],
            )
            | {"reopened_from": str(first), "send_back_number": 1, "kept_sections": []},
        )
        await uow.commit()
    generated = client.post(f"/tenders/{tender_id}/readiness/generate", headers=admin)
    assert generated.status_code == 200, generated.text

    approved = _decide(client, admin, reopened, "approve", "The client accepted it.", waive=True)

    assert approved.status_code == 200, approved.text
    body = approved.json()
    assert body["kept_sections"] == []
    assert body["decision_payload"]["readiness_report_id"] == generated.json()["id"]
    assert "readiness_report_id" not in _gate(client, admin, first)["decision_payload"]
