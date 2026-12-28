"""PR 51 (decision 0147): the bid list (GET /organizations/{org_id}/tenders)
and the bid read (GET /tenders/{tender_id}) serve one item per bid: its
phase, its documents, its latest run with extraction progress, the review
waiting on a person with who may decide it, and how the last run ended.

Through the real routes and real Postgres. Runs, gates and tasks are written
with the repositories (no graph runs here: tests/integration/test_run_step.py
drives the graph); the phase and outcome rules themselves are pinned in
tests/unit/test_bid_progress.py, so here each case checks the wiring.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update
from tenderos_api.schemas.readiness import ReadinessCounts
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.models.workflow import ApprovalGate
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key

pytestmark = pytest.mark.asyncio

_REQUIREMENT_SUMMARY = {
    "requirement_count": 12,
    "mandatory_count": 5,
    "unverified_mandatory_count": 1,
    "submission_item_count": 3,
    "clarification_count": 2,
}


async def _bid(
    org_id: str,
    name: str = "Listed bid",
    *,
    status: str = "created",
    due: datetime | None = None,
    created_by: str | None = None,
) -> uuid.UUID:
    async with UnitOfWork() as uow:
        tender = Tender(
            organization_id=uuid.UUID(org_id),
            name=name,
            status=status,
            submission_due_at=due,
            due_time_set=due is not None,
            created_by=uuid.UUID(created_by) if created_by else None,
        )
        uow.session.add(tender)
        await uow.session.flush()
        await uow.commit()
        return tender.id


async def _documents(tender_id: uuid.UUID, *parse_statuses: str) -> None:
    async with UnitOfWork() as uow:
        for parse_status in parse_statuses:
            uow.session.add(
                Document(
                    tender_id=tender_id,
                    side="client",
                    doc_type="rfp",
                    filename="rfp.docx",
                    storage_key=uuid.uuid4().hex,
                    sha256=uuid.uuid4().hex,
                    parse_status=parse_status,
                )
            )
        await uow.commit()


@dataclass(frozen=True)
class G:
    """A gate to open on a run: its type and snapshot summary, and the
    decision on it (None: still pending)."""

    gate_type: str
    summary: dict
    decision: str | None = None
    decided_by: str | None = None


async def _run(
    tender_id: uuid.UUID,
    status: str,
    step: str | None = None,
    *gates: G,
    error_code: str | None = None,
    revision_count: int = 0,
) -> tuple[uuid.UUID, list[uuid.UUID]]:
    """A run with these gates, then put at `status`. The gates open first: a
    gate opens only on an active run (GateRepository.create), as in the
    graph."""
    gate_ids = []
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {})
        run.revision_count = revision_count
        await uow.session.flush()
        for i, gate in enumerate(gates):
            gate_id = uuid.uuid4()
            await uow.gates.create(
                gate_id,
                tender_id,
                run.id,
                derive_gate_key(gate.gate_type, i),
                gate.gate_type,
                build_gate_payload(
                    gate_id, gate.gate_type, run.id, targets=[], summary=gate.summary
                ),
            )
            if gate.decision is not None:
                assert gate.decided_by is not None
                await uow.gates.record_decision(
                    gate_id,
                    uuid.UUID(gate.decided_by),
                    gate.decision,
                    {"decision": gate.decision},
                    decided_by_role="admin",
                )
            gate_ids.append(gate_id)
        await uow.workflow.update_run_status(run.id, status, step=step)
        await uow.commit()
    if error_code is not None:
        async with UnitOfWork() as uow:
            stored = await uow.workflow.get_run(run.id)
            assert stored is not None
            stored.error_code = error_code
            await uow.commit()
    return run.id, gate_ids


async def _extraction(run_id: uuid.UUID, done: int | None, total: int | None) -> None:
    async with UnitOfWork() as uow:
        task = await uow.workflow.create_task(
            workflow_run_id=run_id,
            task_key=f"requirement_extraction:{run_id}",
            task_type="requirement_extraction",
            assigned_agent="requirements",
            priority=10,
            input_refs={},
        )
        task.progress_done, task.progress_total = done, total
        await uow.commit()


def _list(client: TestClient, org_id: str, headers: dict, state: str | None = None) -> list[dict]:
    query = "" if state is None else f"?state={state}"
    response = client.get(f"/organizations/{org_id}/tenders{query}", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _item(client: TestClient, org_id: str, headers: dict, tender_id: uuid.UUID) -> dict:
    [item] = [b for b in _list(client, org_id, headers, "all") if b["id"] == str(tender_id)]
    # The bid read serves the very same item.
    response = client.get(f"/tenders/{tender_id}", headers=headers)
    assert response.status_code == 200, response.text
    assert response.json() == item
    return item


# ------------------------------------------------------- a bid with no run


async def test_a_bid_with_no_run_reads_the_tender_phase_and_its_documents(
    client: TestClient, register_actor
):
    headers, user_id, org_id = register_actor(display_name="Asha Rao")
    tender_id = await _bid(org_id, created_by=user_id)
    await _documents(tender_id, "parsed", "parsed", "failed", "parsing")

    item = _item(client, org_id, headers, tender_id)

    assert item["phase"] == {"number": 1, "label": "The tender"}
    assert item["documents"] == {"total": 4, "parsed": 2, "failed": 1}
    assert (item["run"], item["open_gate"], item["outcome"]) == (None, None, None)
    assert item["created_by_name"] == "Asha Rao"


async def test_a_bid_with_nothing_uploaded_counts_no_documents(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)

    item = _item(client, org_id, headers, tender_id)

    assert item["documents"] == {"total": 0, "parsed": 0, "failed": 0}


# ------------------------------------------------- the latest run and review


async def test_the_open_review_names_who_may_decide_it_and_whether_the_caller_may(
    client: TestClient, register_actor, add_member_with_role
):
    admin, admin_id, org_id = register_actor(display_name="Asha Rao")
    reviewer_email = f"{uuid.uuid4()}@example.com"
    # Their own token; the membership added here is checked per request.
    reviewer, _, _ = register_actor(email=reviewer_email, display_name="Ravi Iyer")
    add_member_with_role(admin, org_id, reviewer_email, "talent_reviewer")
    tender_id = await _bid(org_id)
    run_id, [gate_id] = await _run(
        tender_id,
        "waiting_for_human",
        "awaiting_requirement_review",
        G("requirement_review", _REQUIREMENT_SUMMARY),
    )
    await _extraction(run_id, 3, 3)

    item = _item(client, org_id, admin, tender_id)

    assert item["phase"] == {"number": 1, "label": "The tender"}
    assert item["run"]["id"] == str(run_id)
    assert (item["run"]["status"], item["run"]["step"]) == (
        "waiting_for_human",
        "awaiting_requirement_review",
    )
    assert (item["run"]["revision_count"], item["run"]["max_revisions"]) == (0, 2)
    assert item["run"]["extraction"] == {"done": 3, "total": 3}
    gate = item["open_gate"]
    assert (gate["gate_id"], gate["gate_type"]) == (str(gate_id), "requirement_review")
    # The snapshot from when it opened, as stored; a count the snapshot
    # lacks is null, never worked out live.
    summary = gate["summary"]
    assert {key: summary[key] for key in _REQUIREMENT_SUMMARY} == _REQUIREMENT_SUMMARY
    assert {key: value for key, value in summary.items() if key not in _REQUIREMENT_SUMMARY} == {
        "mandatory_not_verified_yet_count": None,
        "mandatory_verification_failed_count": None,
        "needs_look_count": None,
    }
    assert gate["can_decide"] is True
    # A talent reviewer may not decide a requirements review: not listed.
    assert [(d["user_id"], d["display_name"], d["role"]) for d in gate["deciders"]] == [
        (admin_id, "Asha Rao", "admin")
    ]
    assert item["outcome"] is None

    seen_by_reviewer = _item(client, org_id, reviewer, tender_id)
    assert seen_by_reviewer["open_gate"]["can_decide"] is False
    assert {**seen_by_reviewer["open_gate"], "can_decide": True} == gate


async def test_the_final_review_is_served_as_counts_without_its_blockers(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    counts = dict.fromkeys(ReadinessCounts.model_fields, 0)
    blockers = [{"category": "x", "message": "One."}, {"category": "y", "message": "Two."}]
    await _run(
        tender_id,
        "waiting_for_human",
        "awaiting_final_approval",
        G("final_readiness", {"ready": False, "blockers": blockers, "counts": counts}),
    )

    item = _item(client, org_id, headers, tender_id)

    assert item["phase"] == {"number": 3, "label": "Submission"}
    assert item["open_gate"]["summary"] == {"ready": False, "blocker_count": 2, "counts": counts}


async def test_a_running_run_has_no_open_review_and_no_progress_until_planned(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    run_id, _ = await _run(tender_id, "running", "extracting_requirements")
    await _extraction(run_id, None, None)

    item = _item(client, org_id, headers, tender_id)

    assert item["run"]["extraction"] is None
    assert (item["open_gate"], item["outcome"]) == (None, None)


async def test_only_the_latest_run_is_served(client: TestClient, register_actor):
    headers, user_id, org_id = register_actor()
    tender_id = await _bid(org_id)
    await _run(
        tender_id,
        "changes_requested",
        "awaiting_requirement_review",
        G("requirement_review", _REQUIREMENT_SUMMARY, "changes_requested", user_id),
    )
    new, _ = await _run(tender_id, "running", "planning")

    item = _item(client, org_id, headers, tender_id)

    assert item["run"]["id"] == str(new)
    assert item["outcome"] is None


# ----------------------------------------------------- how the run ended


async def test_a_signed_off_run_names_who_signed_it_off(client: TestClient, register_actor):
    headers, user_id, org_id = register_actor(display_name="Asha Rao")
    tender_id = await _bid(org_id)
    await _run(
        tender_id,
        "completed",
        "awaiting_final_approval",
        G("final_readiness", {"ready": True, "blockers": [], "counts": {}}, "approved", user_id),
    )

    item = _item(client, org_id, headers, tender_id)

    outcome = item["outcome"]
    assert outcome["kind"] == "signed_off"
    assert (outcome["gate_type"], outcome["decided_by"], outcome["decided_by_name"]) == (
        "final_readiness",
        user_id,
        "Asha Rao",
    )
    assert outcome["decided_at"] is not None
    assert outcome["reason"] is None
    assert item["phase"]["number"] == 3


async def test_changes_requested_names_the_review_that_asked(client: TestClient, register_actor):
    headers, user_id, org_id = register_actor()
    tender_id = await _bid(org_id)
    await _run(
        tender_id,
        "changes_requested",
        "awaiting_requirement_review",
        G("requirement_review", _REQUIREMENT_SUMMARY, "changes_requested", user_id),
    )

    outcome = _item(client, org_id, headers, tender_id)["outcome"]

    assert (outcome["kind"], outcome["gate_type"], outcome["decided_by"]) == (
        "changes_requested",
        "requirement_review",
        user_id,
    )


async def _stamp_before(gate_id: uuid.UUID, earlier: uuid.UUID) -> None:
    """Stamps this gate an hour before `earlier`, which opened first: what a
    database clock that steps back leaves behind."""
    async with UnitOfWork() as uow:
        stamped = select(ApprovalGate.requested_at).where(ApprovalGate.id == earlier)
        await uow.session.execute(
            update(ApprovalGate)
            .where(ApprovalGate.id == gate_id)
            .values(requested_at=stamped.scalar_subquery() - timedelta(hours=1))
        )
        await uow.commit()


async def test_the_newest_review_that_asked_is_named_whatever_the_clock_said(
    client: TestClient, register_actor
):
    headers, user_id, org_id = register_actor()
    tender_id = await _bid(org_id)
    _run_id, (first, second) = await _run(
        tender_id,
        "changes_requested",
        "awaiting_compliance_review",
        G("requirement_review", _REQUIREMENT_SUMMARY, "changes_requested", user_id),
        G("compliance_review", {}, "changes_requested", user_id),
    )
    await _stamp_before(second, first)

    outcome = _item(client, org_id, headers, tender_id)["outcome"]

    assert (outcome["kind"], outcome["gate_type"]) == ("changes_requested", "compliance_review")


async def test_a_run_with_no_step_takes_its_phase_from_the_newest_review_opened(
    client: TestClient, register_actor
):
    headers, user_id, org_id = register_actor()
    tender_id = await _bid(org_id)
    _run_id, (first, second) = await _run(
        tender_id,
        "running",
        None,
        G("requirement_review", _REQUIREMENT_SUMMARY, "approved", user_id),
        G("compliance_review", {}, "approved", user_id),
    )
    await _stamp_before(second, first)

    assert _item(client, org_id, headers, tender_id)["phase"]["number"] == 2


async def test_a_reviewers_stop_is_stopped(client: TestClient, register_actor):
    headers, user_id, org_id = register_actor()
    tender_id = await _bid(org_id)
    await _run(
        tender_id,
        "failed",
        "awaiting_requirement_review",
        G("requirement_review", _REQUIREMENT_SUMMARY, "rejected", user_id),
    )

    item = _item(client, org_id, headers, tender_id)

    assert (item["outcome"]["kind"], item["outcome"]["gate_type"]) == (
        "stopped",
        "requirement_review",
    )
    assert item["open_gate"] is None
    assert item["phase"]["number"] == 1


async def test_a_failed_run_carries_a_fixed_code_and_a_plain_message(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    await _run(tender_id, "failed", "extracting_requirements", error_code="JOB_TIMEOUT")

    item = _item(client, org_id, headers, tender_id)

    assert item["outcome"] == {
        "kind": "failed",
        "gate_type": None,
        "decided_by": None,
        "decided_by_name": None,
        "decided_at": None,
        "reason": {"code": "TIMED_OUT", "message": "Timed out taking requirements"},
    }


async def test_a_failed_tasks_error_gives_the_reason(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    run_id, _ = await _run(tender_id, "running", "drafting", revision_count=1)
    async with UnitOfWork() as uow:
        task = await uow.workflow.create_task(
            workflow_run_id=run_id,
            task_key=f"proposal:{run_id}",
            task_type="proposal_drafting",
            assigned_agent="proposal",
            priority=0,
            input_refs={},
        )
        await uow.workflow.mark_task_failed(task.id, error_code="RateLimitedError")
        await uow.workflow.update_run_status(run_id, "failed")
        await uow.commit()

    item = _item(client, org_id, headers, tender_id)

    assert item["outcome"]["reason"] == {
        "code": "AI_PROVIDER_FAILED",
        "message": "The AI provider kept failing while revising the proposal",
    }
    assert item["phase"]["number"] == 3, "a revision stays in the final check"
    assert item["run"]["revision_count"] == 1


async def test_a_cancelled_run_reads_cancelled(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    await _run(tender_id, "cancelled", "running_specialists")

    item = _item(client, org_id, headers, tender_id)

    assert item["outcome"]["kind"] == "cancelled"
    assert item["phase"]["number"] == 2


async def test_bid_phase_during_a_redo(client: TestClient, register_actor):
    """PR 60 (D19): a run whose latest sign-off was sent back is in a redo,
    and its step decides its phase, even after an earlier red-team revision.
    The list reads it from the gates it already loads, and counts the
    sign-off as sent back."""
    headers, user_id, org_id = register_actor()
    tender_id = await _bid(org_id)
    sign_off = {"ready": False, "blockers": [], "counts": None, "degraded_stages": []}
    await _run(
        tender_id,
        "running",
        "running_specialists",
        G("final_readiness", sign_off, "changes_requested", user_id),
        revision_count=1,
    )

    item = _item(client, org_id, headers, tender_id)

    assert item["phase"]["number"] == 2
    assert item["outcome"] is None
    assert item["run"]["send_back_count"] == 1


async def test_bid_phase_at_the_reopened_sign_off(client: TestClient, register_actor):
    """PR 60 (D19): two sign-offs, the first sent back and the reopened one
    pending. The redo flag reads any sent-back sign-off, not the latest, and
    at the reopened sign-off the step reads 3 either way."""
    headers, user_id, org_id = register_actor()
    tender_id = await _bid(org_id)
    sign_off = {"ready": False, "blockers": [], "counts": None, "degraded_stages": []}
    await _run(
        tender_id,
        "waiting_for_human",
        "awaiting_final_approval",
        G("final_readiness", sign_off, "changes_requested", user_id),
        G("final_readiness", sign_off),
        revision_count=1,
    )

    item = _item(client, org_id, headers, tender_id)

    assert item["phase"]["number"] == 3
    assert item["outcome"] is None
    assert item["open_gate"]["gate_type"] == "final_readiness"
    assert item["run"]["send_back_count"] == 1


# ------------------------------------------------------ open, closed, order


async def test_open_bids_by_default_closest_due_first_then_by_name(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    later = await _bid(org_id, "Later", due=datetime(2027, 1, 10, 12, tzinfo=UTC))
    sooner = await _bid(org_id, "Sooner", due=datetime(2027, 1, 5, 12, tzinfo=UTC))
    zulu = await _bid(org_id, "Zulu")
    alpha = await _bid(org_id, "Alpha")
    submitted = await _bid(org_id, "Submitted", status="submitted")
    won = await _bid(org_id, "Won", status="won", due=datetime(2026, 1, 1, tzinfo=UTC))

    def ids(items: list[dict]) -> list[str]:
        return [item["id"] for item in items]

    expected_open = [str(t) for t in (sooner, later, alpha, zulu)]
    assert ids(_list(client, org_id, headers)) == expected_open
    assert ids(_list(client, org_id, headers, "open")) == expected_open
    assert ids(_list(client, org_id, headers, "closed")) == [str(won), str(submitted)]
    assert ids(_list(client, org_id, headers, "all")) == [
        str(t) for t in (won, sooner, later, alpha, submitted, zulu)
    ]
    response = client.get(f"/organizations/{org_id}/tenders?state=archived", headers=headers)
    assert response.status_code == 422


async def test_a_status_outside_the_five_is_refused_and_a_closed_bid_leaves_the_open_list(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)

    refused = client.patch(f"/tenders/{tender_id}", json={"status": "draft"}, headers=headers)
    assert refused.status_code == 422, refused.text
    closed = client.patch(f"/tenders/{tender_id}", json={"status": "submitted"}, headers=headers)
    assert closed.status_code == 200, closed.text

    assert _list(client, org_id, headers) == []
    assert [b["id"] for b in _list(client, org_id, headers, "closed")] == [str(tender_id)]


async def test_a_caller_outside_the_organization_reads_no_bid(client: TestClient, register_actor):
    _, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    outsider, _, _ = register_actor()

    response = client.get(f"/tenders/{tender_id}", headers=outsider)

    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED"
