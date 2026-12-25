"""PR 56: a bid's reanalysis claims as the API serves them, and applying a
failed one again.

- GET /tenders/{id}/reanalysis-claims: one row per attempt, newest first,
  with exactly the fields listed below. Nothing of a claim's machinery (its
  token, its lease, the reaper's rule) is in any body. Which rows block
  readiness, which the caller may apply again, and the item's re-run in
  progress are per row. A page at a time, by (started_at, id); the number of
  statements does not grow with the page.
- POST /reanalysis-claims/{id}/rerun: the four roles that may approve a
  compliance answer; 202 with a reanalysis_rerun operation whose target is
  the knowledge item. A claim that is not its item's blocking claim is 409
  REANALYSIS_NOT_RERUNNABLE with one of four reasons, and nothing is stored.

What a re-run then does is tests/integration/test_reanalysis_rerun.py. Real
routes; no worker runs here. Every value is fake.
"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from citation_seed import new_bid
from fastapi.testclient import TestClient
from manual_analysis_seed import active_run, gate, task
from sqlalchemy import event, func, select
from tenderos_backend.core.config import settings
from tenderos_backend.core.enums import Role
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models.async_operation import AsyncOperation
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.idempotency import IdempotencyRecord
from tenderos_backend.db.models.knowledge import KnowledgeItem
from tenderos_backend.db.models.reanalysis_claim import ReanalysisClaim
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import reanalysis_service

pytestmark = pytest.mark.asyncio

MAY_RERUN = {"bid_manager", "solution_architect", "approver", "admin"}
ROLES = tuple(role.value for role in Role)
T0 = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)

# Every field a claim is served with. A field added to the response fails
# here until someone decides it is not the claim's machinery.
FIELDS = {
    "id",
    "knowledge_item_id",
    "item_title",
    "state_version",
    "attempt",
    "status",
    "started_at",
    "completed_at",
    "failed_at",
    "failure_code",
    "failure_message",
    "blocks_readiness",
    "can_rerun",
    "rerun_operation_id",
}


async def _bid(org_id: str) -> str:
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id, name="Claims bid")
        await uow.commit()
        return str(tender.id)


async def _item(org_id: str, title: str) -> uuid.UUID:
    async with UnitOfWork() as uow:
        item = KnowledgeItem(
            organization_id=uuid.UUID(org_id),
            item_type="capability",
            title=title,
            content_fingerprint=uuid.uuid4().hex,
        )
        uow.session.add(item)
        await uow.session.flush()
        await uow.commit()
        return item.id


async def _claim(
    tender_id: str,
    item_id: uuid.UUID,
    state_version: int,
    status: str,
    *,
    attempt: int = 1,
    code: str = "WORKER_LOST",
    rule: str | None = None,
    at: datetime | None = None,
) -> ReanalysisClaim:
    """A claim as the job or the reaper leaves it, started at `at`."""
    ended = {
        "running": {},
        "completed": {"completed_at": func.now()},
        "failed": {"failed_at": func.now(), "error_code": code, "reaped_rule": rule},
    }[status]
    async with UnitOfWork() as uow:
        claim = ReanalysisClaim(
            tender_id=uuid.UUID(tender_id),
            knowledge_item_id=item_id,
            state_version=state_version,
            attempt=attempt,
            status=status,
            claim_token=uuid.uuid4(),
            locked_until=func.now(),
            **ended,
        )
        if at is not None:
            claim.created_at = at
        uow.session.add(claim)
        await uow.session.flush()
        await uow.commit()
    async with get_session() as session:
        stored = await session.get(ReanalysisClaim, claim.id)
        assert stored is not None
        return stored


def _claims(client: TestClient, tender_id: str, headers: dict, **params) -> dict:
    response = client.get(f"/tenders/{tender_id}/reanalysis-claims", params=params, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _rerun(client: TestClient, claim_id: uuid.UUID | str, headers: dict, key: str | None = None):
    return client.post(
        f"/reanalysis-claims/{claim_id}/rerun",
        headers={**headers, "Idempotency-Key": key or str(uuid.uuid4())},
    )


async def _stored(tender_id: str) -> dict[str, int]:
    """What a request leaves: the bid's operations, its request history
    rows, and every idempotency record."""
    tid = uuid.UUID(tender_id)
    async with get_session() as session:

        async def count(stmt) -> int:
            return (await session.execute(stmt)).scalar_one()

        return {
            "operations": await count(
                select(func.count())
                .select_from(AsyncOperation)
                .where(AsyncOperation.tender_id == tid)
            ),
            "history": await count(
                select(func.count())
                .select_from(AuditEvent)
                .where(
                    AuditEvent.tender_id == tid,
                    AuditEvent.action == "reanalysis_rerun_request",
                )
            ),
            "keys": await count(select(func.count()).select_from(IdempotencyRecord)),
        }


NOTHING = {"operations": 0, "history": 0, "keys": 0}


def _members(register_actor, add_member_with_role) -> tuple[dict[str, dict], str]:
    """One organization with a member of every role: role -> headers."""
    admin, _, org_id = register_actor()
    headers = {"admin": admin}
    for role in ROLES:
        if role == "admin":
            continue
        email = f"{uuid.uuid4()}@example.com"
        member, _, _ = register_actor(email=email)
        add_member_with_role(admin, org_id, email, role)
        headers[role] = member
    return headers, org_id


async def test_the_roles_named_here_are_every_role():
    assert len(ROLES) == 7
    assert set(ROLES) >= MAY_RERUN and len(MAY_RERUN) == 4


# --- the read ------------------------------------------------------------------


async def test_the_claims_are_served_newest_first_with_these_fields_and_nothing_of_the_machinery(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    certificate = await _item(org_id, "ISO 27001 certificate")
    dredging = await _item(org_id, "Past project: harbour dredging")
    gone = uuid.uuid4()
    applied = await _claim(tender_id, certificate, 3, "completed", at=T0)
    first_try = await _claim(
        tender_id, certificate, 5, "failed", code="GRAPH_STALE", at=T0 + timedelta(hours=1)
    )
    second_try = await _claim(
        tender_id,
        certificate,
        5,
        "failed",
        attempt=2,
        code="EVALUATION_FAILED",
        at=T0 + timedelta(hours=2),
    )
    lost = await _claim(tender_id, gone, 6, "failed", rule="lease", at=T0 + timedelta(hours=3))
    running = await _claim(tender_id, dredging, 7, "running", at=T0 + timedelta(hours=4))
    # Another bid's claim is not this bid's.
    await _claim(await _bid(org_id), certificate, 5, "failed")

    response = client.get(f"/tenders/{tender_id}/reanalysis-claims", headers=headers)

    assert response.status_code == 200, response.text
    page = response.json()
    assert page["next_cursor"] is None
    rows = page["claims"]
    assert [row["id"] for row in rows] == [
        str(c.id) for c in (running, lost, second_try, first_try, applied)
    ]
    assert all(set(row) == FIELDS for row in rows)
    by_id = {row["id"]: row for row in rows}

    row = by_id[str(running.id)]
    assert (row["status"], row["item_title"]) == ("running", "Past project: harbour dredging")
    assert (row["completed_at"], row["failed_at"]) == (None, None)
    assert (row["failure_code"], row["failure_message"]) == (None, None)
    assert (row["blocks_readiness"], row["can_rerun"]) == (False, False)

    row = by_id[str(lost.id)]
    # Its knowledge item no longer exists: no title, and nothing to apply.
    assert (row["knowledge_item_id"], row["item_title"]) == (str(gone), None)
    assert (row["failure_code"], row["failure_message"]) == (
        "WORKER_LOST",
        "The background job stopped before finishing.",
    )
    assert (row["blocks_readiness"], row["can_rerun"]) == (True, False)

    row = by_id[str(second_try.id)]
    assert (row["state_version"], row["attempt"], row["status"]) == (5, 2, "failed")
    assert (row["failure_code"], row["failure_message"]) == (
        "EVALUATION_FAILED",
        "Some compliance answers could not be worked out again.",
    )
    assert row["failed_at"] is not None and row["completed_at"] is None
    assert datetime.fromisoformat(row["started_at"]) == T0 + timedelta(hours=2)
    # The item's last ended attempt, and it failed: the one to apply again.
    assert (row["blocks_readiness"], row["can_rerun"], row["rerun_operation_id"]) == (
        True,
        True,
        None,
    )

    row = by_id[str(first_try.id)]
    assert (row["state_version"], row["attempt"]) == (5, 1)
    assert (row["failure_code"], row["failure_message"]) == (
        "GRAPH_STALE",
        "The bid kept changing while the change was being applied.",
    )
    # A later attempt at the same change ended after it.
    assert (row["blocks_readiness"], row["can_rerun"]) == (False, False)

    row = by_id[str(applied.id)]
    assert (row["status"], row["attempt"], row["item_title"]) == (
        "completed",
        1,
        "ISO 27001 certificate",
    )
    assert row["completed_at"] is not None and row["failed_at"] is None
    assert (row["failure_code"], row["failure_message"]) == (None, None)

    # Nothing of the machinery, by name or by value.
    for name in ("claim_token", "locked_until", "reaped_rule", "error_code"):
        assert name not in response.text
    for claim in (applied, first_try, second_try, lost, running):
        assert str(claim.claim_token) not in response.text
    assert '"lease"' not in response.text


async def test_every_member_reads_the_claims_and_can_rerun_is_true_for_the_four_roles_only(
    client: TestClient, register_actor, add_member_with_role
):
    headers, org_id = _members(register_actor, add_member_with_role)
    tender_id = await _bid(org_id)
    failed = await _claim(tender_id, await _item(org_id, "ISO 27001 certificate"), 5, "failed")

    for role in ROLES:
        (row,) = _claims(client, tender_id, headers[role])["claims"]

        assert (row["id"], row["blocks_readiness"]) == (str(failed.id), True), role
        assert row["can_rerun"] is (role in MAY_RERUN), role


async def test_a_rerun_under_way_shows_on_the_blocking_row_and_ends_the_offer(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    item_id = await _item(org_id, "ISO 27001 certificate")
    failed = await _claim(tender_id, item_id, 5, "failed", at=T0)

    started = _rerun(client, failed.id, headers)

    assert started.status_code == 202, started.text
    operation_id = started.json()["operation_id"]
    # Queued: the row names the operation to follow.
    (row,) = _claims(client, tender_id, headers)["claims"]
    assert (row["blocks_readiness"], row["rerun_operation_id"]) == (True, operation_id)

    # The worker claims the re-run: attempt 2 is running.
    rerun = await reanalysis_service.claim_rerun(
        uuid.UUID(tender_id), item_id, uuid.UUID(operation_id)
    )
    assert rerun is not None
    attempt, original = _claims(client, tender_id, headers)["claims"]

    assert (attempt["id"], attempt["attempt"], attempt["status"]) == (
        str(rerun.claim_id),
        2,
        "running",
    )
    assert (attempt["blocks_readiness"], attempt["can_rerun"]) == (False, False)
    # A running attempt does not clear the blocker; it only ends the offer.
    assert (original["id"], original["blocks_readiness"], original["can_rerun"]) == (
        str(failed.id),
        True,
        False,
    )
    assert original["rerun_operation_id"] == operation_id


async def test_pages_follow_started_at_then_id_and_miss_or_repeat_no_row(
    client: TestClient, register_actor
):
    """Two claims share one start time, and with a page of two the boundary
    falls between them: a cursor compared on the time alone would skip the
    second twin (strictly older) or serve the first again (older or equal)."""
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    item_id = await _item(org_id, "ISO 27001 certificate")
    twin_time = T0 + timedelta(hours=2)
    claims = [
        await _claim(tender_id, item_id, 1, "completed", at=T0),
        await _claim(tender_id, item_id, 2, "completed", at=T0 + timedelta(hours=1)),
        await _claim(tender_id, item_id, 3, "completed", at=twin_time),
        await _claim(tender_id, item_id, 4, "completed", at=twin_time),
        await _claim(tender_id, item_id, 5, "completed", at=T0 + timedelta(hours=3)),
    ]
    expected = [str(c.id) for c in sorted(claims, key=lambda c: (c.created_at, c.id), reverse=True)]

    served: list[str] = []
    cursor = None
    pages = 0
    while True:
        params = {"limit": 2} if cursor is None else {"limit": 2, "cursor": cursor}
        page = _claims(client, tender_id, headers, **params)
        served.extend(row["id"] for row in page["claims"])
        pages += 1
        cursor = page["next_cursor"]
        if cursor is None:
            break
        assert len(page["claims"]) == 2
        assert pages < 10, "the cursor does not advance"

    assert served == expected
    assert pages == 3
    # The twins are the second row of page one and the first of page two.
    twins = {str(claims[2].id), str(claims[3].id)}
    assert {served[1], served[2]} == twins
    # A page that holds exactly the rest says there is no more.
    whole = _claims(client, tender_id, headers, limit=5)
    assert (len(whole["claims"]), whole["next_cursor"]) == (5, None)


async def test_a_bad_cursor_or_page_size_is_refused(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    url = f"/tenders/{tender_id}/reanalysis-claims"

    for params in ({"cursor": "not-a-cursor"}, {"limit": 0}, {"limit": 201}):
        response = client.get(url, params=params, headers=headers)
        assert response.status_code == 422, f"{params}: {response.text}"
    assert _claims(client, tender_id, headers, limit=200) == {"claims": [], "next_cursor": None}


async def test_a_page_costs_the_same_number_of_statements_for_3_claims_as_for_30(
    client: TestClient, register_actor
):
    """Each claim is a different knowledge item's, failed, so each needs a
    title and each is a blocking claim: a statement per row, per item or per
    blocker would grow with the page."""
    counts = {}
    for size in (3, 30):
        headers, _, org_id = register_actor()
        tender_id = await _bid(org_id)
        for number in range(size):
            item_id = await _item(org_id, f"Capability {number}")
            await _claim(tender_id, item_id, number + 1, "failed")
        statements: list[str] = []

        def _record(conn, cursor, statement, parameters, context, executemany, into=statements):
            into.append(statement)

        # The route tests' conftest swaps the app's engine at run time, so
        # it is read here, not imported.
        app_engine = db_session.engine.sync_engine
        event.listen(app_engine, "before_cursor_execute", _record)
        try:
            page = _claims(client, tender_id, headers)
        finally:
            event.remove(app_engine, "before_cursor_execute", _record)
        assert len(page["claims"]) == size
        assert all(row["item_title"] and row["can_rerun"] for row in page["claims"])
        counts[size] = len(statements)

    assert counts[30] == counts[3], counts


# --- the re-run ----------------------------------------------------------------


async def test_the_four_roles_that_approve_compliance_may_apply_a_change_again_and_no_other(
    client: TestClient, register_actor, add_member_with_role
):
    headers, org_id = _members(register_actor, add_member_with_role)
    # One bid per role, so no role's operation is the next role's answer.
    for role in ROLES:
        tender_id = await _bid(org_id)
        item_id = await _item(org_id, f"Capability for {role}")
        failed = await _claim(tender_id, item_id, 5, "failed")

        response = _rerun(client, failed.id, headers[role])

        if role in MAY_RERUN:
            assert response.status_code == 202, f"{role}: {response.text}"
            body = response.json()
            assert (body["kind"], body["status"]) == ("reanalysis_rerun", "queued"), role
            assert (body["tender_id"], body["target_id"]) == (tender_id, str(item_id)), role
            expected = (1, 1)
        else:
            assert response.status_code == 403, f"{role}: {response.text}"
            assert response.json()["error"]["code"] == "ROLE_NOT_PERMITTED", role
            expected = (0, 0)
        stored = await _stored(tender_id)
        assert (stored["operations"], stored["history"]) == expected, role


async def test_a_second_request_for_the_item_gets_the_same_operation(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    failed = await _claim(tender_id, await _item(org_id, "ISO 27001 certificate"), 5, "failed")
    key = str(uuid.uuid4())

    first = _rerun(client, failed.id, headers, key)
    replay = _rerun(client, failed.id, headers, key)
    double_click = _rerun(client, failed.id, headers)

    assert [r.status_code for r in (first, replay, double_click)] == [202] * 3
    assert replay.json() == first.json()
    assert double_click.json()["operation_id"] == first.json()["operation_id"]
    assert await _stored(tender_id) == {"operations": 1, "history": 1, "keys": 2}


async def test_a_claim_that_does_not_exist_or_is_another_organizations_is_refused(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    stranger, _, _ = register_actor(email=f"{uuid.uuid4()}@example.com", org_name="Other Org")
    tender_id = await _bid(org_id)
    failed = await _claim(tender_id, await _item(org_id, "ISO 27001 certificate"), 5, "failed")

    unknown = _rerun(client, uuid.uuid4(), headers)
    theirs = _rerun(client, failed.id, stranger)
    no_key = client.post(f"/reanalysis-claims/{failed.id}/rerun", headers=headers)

    assert unknown.status_code == 404, unknown.text
    assert theirs.status_code == 403, theirs.text
    assert theirs.json()["error"]["code"] == "ORG_ACCESS_DENIED"
    assert no_key.status_code == 400, no_key.text
    assert no_key.json()["error"]["code"] == "IDEMPOTENCY_KEY_REQUIRED"
    assert await _stored(tender_id) == NOTHING


_REASONS = {
    "not_failed": "This change is still being applied, or was applied.",
    "already_applied": "This change has been applied since.",
    "superseded": "A later attempt at this change failed. Apply that one again.",
    "item_gone": (
        "This knowledge item no longer exists, so its change cannot be applied again. "
        "Sign off with a waiver."
    ),
}


async def _a_completed_claim(tender_id: str, item_id: uuid.UUID) -> ReanalysisClaim:
    return await _claim(tender_id, item_id, 5, "completed")


async def _a_running_claim(tender_id: str, item_id: uuid.UUID) -> ReanalysisClaim:
    return await _claim(tender_id, item_id, 5, "running")


async def _a_failed_claim_being_rerun(tender_id: str, item_id: uuid.UUID) -> ReanalysisClaim:
    """Its next attempt's row is running and no operation is active behind
    it: a re-run whose job was stopped, until its lease lapses."""
    failed = await _claim(tender_id, item_id, 5, "failed", at=T0)
    await _claim(tender_id, item_id, 5, "running", attempt=2, at=T0 + timedelta(hours=1))
    return failed


async def _a_failed_claim_applied_since(tender_id: str, item_id: uuid.UUID) -> ReanalysisClaim:
    failed = await _claim(tender_id, item_id, 5, "failed")
    await _claim(tender_id, item_id, 7, "completed")
    return failed


async def _a_failed_claim_rerun_and_applied(tender_id: str, item_id: uuid.UUID) -> ReanalysisClaim:
    failed = await _claim(tender_id, item_id, 5, "failed")
    await _claim(tender_id, item_id, 5, "completed", attempt=2)
    return failed


async def _a_failed_claim_whose_rerun_failed(tender_id: str, item_id: uuid.UUID) -> ReanalysisClaim:
    failed = await _claim(tender_id, item_id, 5, "failed")
    await _claim(tender_id, item_id, 5, "failed", attempt=2, code="EVALUATION_FAILED")
    return failed


async def _a_failed_claim_before_a_later_failure(
    tender_id: str, item_id: uuid.UUID
) -> ReanalysisClaim:
    failed = await _claim(tender_id, item_id, 5, "failed")
    await _claim(tender_id, item_id, 8, "failed", code="GRAPH_STALE")
    return failed


@pytest.mark.parametrize(
    ("seed", "reason"),
    [
        (_a_completed_claim, "not_failed"),
        (_a_running_claim, "not_failed"),
        (_a_failed_claim_being_rerun, "not_failed"),
        (_a_failed_claim_applied_since, "already_applied"),
        (_a_failed_claim_rerun_and_applied, "already_applied"),
        (_a_failed_claim_whose_rerun_failed, "superseded"),
        (_a_failed_claim_before_a_later_failure, "superseded"),
    ],
    ids=lambda value: value.__name__.lstrip("_") if callable(value) else value,
)
async def test_a_claim_that_is_not_its_items_blocking_claim_is_refused_with_the_reason(
    client: TestClient, register_actor, seed, reason
):
    """The path names the claim the screen showed, so a screen that is out
    of date is told why, and can read the claims again."""
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    named = await seed(tender_id, await _item(org_id, "ISO 27001 certificate"))

    response = _rerun(client, named.id, headers)

    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert error["code"] == "REANALYSIS_NOT_RERUNNABLE"
    assert error["details"] == {"reason": reason}
    assert error["message"] == _REASONS[reason]
    assert await _stored(tender_id) == NOTHING


async def test_a_claim_whose_knowledge_item_is_gone_cannot_be_applied_again(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    failed = await _claim(tender_id, uuid.uuid4(), 5, "failed")

    response = _rerun(client, failed.id, headers)

    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert (error["code"], error["details"]) == (
        "REANALYSIS_NOT_RERUNNABLE",
        {"reason": "item_gone"},
    )
    assert error["message"] == _REASONS["item_gone"]
    assert await _stored(tender_id) == NOTHING


async def _step_running(tender_id: str) -> None:
    await task(await active_run(tender_id), "compliance_analysis", running=True)


async def _cost_check_pending(tender_id: str) -> None:
    await gate(tender_id, await active_run(tender_id), "cost_budget")


@pytest.mark.parametrize(
    ("seed", "status", "code"),
    [
        (_step_running, 409, "COMPLIANCE_STEP_RUNNING"),
        (_cost_check_pending, 409, "COST_CHECK_PENDING"),
        (None, 429, "MANUAL_ANALYSIS_LIMIT_REACHED"),
    ],
    ids=["compliance-step-running", "cost-check-pending", "daily-limit"],
)
async def test_the_bids_own_refusals_reach_the_rerun_too(
    client: TestClient, register_actor, monkeypatch, seed, status, code
):
    """The three refusals about the bid are one function for both kinds
    (their rules are in test_compliance_check_routes.py); here, that the
    re-run's route answers each with its status and code and stores
    nothing, its key included."""
    headers, _, org_id = register_actor()
    tender_id = await _bid(org_id)
    failed = await _claim(tender_id, await _item(org_id, "ISO 27001 certificate"), 5, "failed")
    if seed is None:
        monkeypatch.setattr(settings, "manual_analysis_daily_limit", 0)
    else:
        await seed(tender_id)

    response = _rerun(client, failed.id, headers)

    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    assert await _stored(tender_id) == NOTHING
