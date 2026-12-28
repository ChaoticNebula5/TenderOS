"""PR 53b: an idempotency record is its caller's own.

idempotency_records is unique on (organization, operation, key), with no
user in it, and until this PR the request hash held the method, path, query
and body only. So a second member of the same organization, allowed the same
route, who sent the first member's key and the same request was handed the
first member's stored reply, and took it for their own action (an approver
"deciding" a gate that someone else had decided).

The caller's user id is now part of the hash
(tenderos_api.idempotency.request_hash), so that second member gets
IDEMPOTENCY_CONFLICT, the answer a different body gets, and nothing runs.

- Every keyed route, read from the route table (keyed_routes.py), is called
  for real by the organization's admin. A bid manager then sends the same
  key and the same request: a conflict, not one write statement, and every
  table's row count as it was (so no second row and no event). The admin's
  own retry still replays the stored status and body.
- A member whose role is not allowed the route gets the 403 they got before:
  the permission check still runs ahead of the key, so the key's existence
  is not told to someone who may not call the route.
- A record still in progress is the same: another member neither waits on
  it nor takes it over when its lease has lapsed.
- The token is read once for a keyed request: the idempotency dependency
  and the permission check share one get_current_user.

Who may call what is written by hand below (rbac.py as it stands on
2026-12-05), never read from the role table: bid_manager and admin are the
two roles allowed all ten routes (PR 56 added a requirement's compliance
check and a failed reanalysis applied again; a requirement checked against
its page again came after), and commercial_reviewer is allowed none.
Rows are made through the repositories, as the other route tests seed
theirs. Every value is fake.
"""

import io
import re
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import timedelta

import docx
import httpx
import pytest
from fastapi.testclient import TestClient
from keyed_routes import keyed_routes
from sqlalchemy import event, func, select, text
from tenderos_api import dependencies
from tenderos_api.idempotency import request_hash
from tenderos_backend.db import session as db_session
from tenderos_backend.db.models import Base
from tenderos_backend.db.models.idempotency import IdempotencyRecord
from tenderos_backend.db.models.reanalysis_claim import ReanalysisClaim
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.orchestration.gates import build_gate_payload, derive_gate_key
from tenderos_worker.jobs.ingestion import parse_and_embed_document

# The dependency's own lease and retention (tenderos_api.idempotency), for
# the records seeded by hand below.
_LEASE = timedelta(seconds=60)
_RETENTION = timedelta(hours=24)
_DOCX_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_GATE_SUMMARY = dict.fromkeys(
    (
        "clarification_count",
        "mandatory_count",
        "requirement_count",
        "submission_item_count",
        "unverified_mandatory_count",
    ),
    0,
)


@dataclass(frozen=True)
class Members:
    """One organization and three of its members."""

    org_id: str
    # The organization's admin: makes each request first.
    first: dict[str, str]
    first_id: uuid.UUID
    # A bid manager: allowed every keyed route, and not the first member.
    second: dict[str, str]
    second_id: uuid.UUID
    # A commercial reviewer: a member allowed none of the keyed routes.
    not_allowed: dict[str, str]


@dataclass(frozen=True)
class Call:
    """One request to a keyed route, and the status its first run answers."""

    method: str
    path: str
    json: dict | None
    status: int


def _members(register_actor, add_member_with_role) -> Members:
    first, first_id, org_id = register_actor()
    added = {}
    for role in ("bid_manager", "commercial_reviewer"):
        email = f"{uuid.uuid4().hex}@example.com"
        headers, user_id, _ = register_actor(email=email)
        add_member_with_role(first, org_id, email, role)
        added[role] = (headers, uuid.UUID(user_id))
    return Members(
        org_id=org_id,
        first=first,
        first_id=uuid.UUID(first_id),
        second=added["bid_manager"][0],
        second_id=added["bid_manager"][1],
        not_allowed=added["commercial_reviewer"][0],
    )


def _new_tender(client: TestClient, members: Members) -> str:
    """A bid, made with no key, so it leaves no idempotency record."""
    response = client.post(
        f"/organizations/{members.org_id}/tenders",
        json={"name": "Keyed bid"},
        headers=members.first,
    )
    assert response.status_code == 201, response.text
    return response.json()["id"]


# --- One case per keyed operation: seed what the route needs, then say how
# --- to call it. Each returns the request and the status of its first run.


async def _create_tender(client: TestClient, members: Members) -> Call:
    return Call("POST", f"/organizations/{members.org_id}/tenders", {"name": "By key"}, 201)


async def _create_workflow_run(client: TestClient, members: Members) -> Call:
    """A run needs a parsed document. No worker runs in the test process, so
    the parse job is called directly, as test_workflow_routes.py does."""
    tender_id = _new_tender(client, members)
    document = docx.Document()
    document.add_paragraph("Bidders must hold a valid tax clearance certificate.")
    buffer = io.BytesIO()
    document.save(buffer)
    upload = client.post(
        f"/tenders/{tender_id}/documents",
        files={"file": ("rfp.docx", buffer.getvalue(), _DOCX_TYPE)},
        headers=members.first,
    )
    assert upload.status_code == 202, upload.text
    await parse_and_embed_document(upload.json()["id"])
    return Call("POST", f"/tenders/{tender_id}/workflow-runs", None, 202)


async def _gate_decision(client: TestClient, members: Members) -> Call:
    """A pending requirement review, a hand-built row as
    test_gate_people_routes.py builds its gates."""
    tender_id = uuid.UUID(_new_tender(client, members))
    gate_id = uuid.uuid4()
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(tender_id, "v1", {})
        await uow.gates.create(
            gate_id,
            tender_id,
            run.id,
            derive_gate_key("requirement_review", 0),
            "requirement_review",
            build_gate_payload(
                gate_id, "requirement_review", run.id, targets=[], summary=_GATE_SUMMARY
            ),
        )
        await uow.commit()
    return Call("POST", f"/gates/{gate_id}/decision", {"decision": "approve"}, 200)


async def _graph_projection_trigger(client: TestClient, members: Members) -> Call:
    tender_id = _new_tender(client, members)
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.txt",
            storage_key=f"test/{uuid.uuid4().hex}",
            sha256=uuid.uuid4().hex,
            mime_type="text/plain",
            file_size_bytes=10,
            tender_id=uuid.UUID(tender_id),
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text="Sample requirement text.",
            normalized_text="sample requirement text.",
            content_hash=uuid.uuid4().hex,
        )
        await uow.requirements.create(
            tender_id=uuid.UUID(tender_id),
            display_code="REQ-001",
            requirement_text="Sample requirement text.",
            normalized_text="sample requirement text.",
            category="experience",
            mandatory=True,
            source_chunk_id=chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
    return Call("POST", f"/tenders/{tender_id}/graph/project", None, 200)


async def _knowledge_selection_change(client: TestClient, members: Members) -> Call:
    tender_id = _new_tender(client, members)
    async with UnitOfWork() as uow:
        item, _employee = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(members.org_id),
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
        )
        await uow.commit()
    return Call(
        "PUT",
        f"/tenders/{tender_id}/knowledge-selections/{item.id}",
        {"selected": True, "change_reason": "matches the role"},
        200,
    )


async def _proposal_generation(client: TestClient, members: Members) -> Call:
    """The route records an operation and an event for the worker, and
    answers 202: nothing drafts inside the request."""
    tender_id = _new_tender(client, members)
    return Call("POST", f"/tenders/{tender_id}/proposal/generate", None, 202)


async def _resource_selection(client: TestClient, members: Members) -> Call:
    tender_id = _new_tender(client, members)
    async with UnitOfWork() as uow:
        item, _employee = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(members.org_id),
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
        )
        role = await uow.talent.create_role_requirement(
            tender_id=uuid.UUID(tender_id),
            role_name="Site lead",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.talent.create_role_match(
            role_requirement_id=role.id, employee_knowledge_item_id=item.id
        )
        await uow.commit()
    return Call(
        "POST",
        f"/roles/{role.id}/select-candidate",
        {"employee_knowledge_item_id": str(item.id), "selected": True},
        200,
    )


async def _new_requirement(client: TestClient, members: Members) -> uuid.UUID:
    """A requirement on a new bid, read from one page of its RFP."""
    tender_id = uuid.UUID(_new_tender(client, members))
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.txt",
            storage_key=f"test/{uuid.uuid4().hex}",
            sha256=uuid.uuid4().hex,
            mime_type="text/plain",
            file_size_bytes=10,
            tender_id=tender_id,
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text="Sample requirement text.",
            normalized_text="sample requirement text.",
            content_hash=uuid.uuid4().hex,
        )
        requirement = await uow.requirements.create(
            tender_id=tender_id,
            display_code="REQ-001",
            requirement_text="Sample requirement text.",
            normalized_text="sample requirement text.",
            category="experience",
            mandatory=True,
            source_chunk_id=chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
    return requirement.id


async def _compliance_check(client: TestClient, members: Members) -> Call:
    """PR 56. The route records an operation for the worker and answers 202:
    no model is called inside the request."""
    requirement_id = await _new_requirement(client, members)
    return Call("POST", f"/requirements/{requirement_id}/compliance-check", None, 202)


async def _requirement_check(client: TestClient, members: Members) -> Call:
    """The same, for the requirement against its page."""
    requirement_id = await _new_requirement(client, members)
    return Call("POST", f"/requirements/{requirement_id}/verify", None, 202)


async def _reanalysis_rerun(client: TestClient, members: Members) -> Call:
    """PR 56. A failed reanalysis claim of a knowledge item that exists: the
    item's blocking claim, so the route accepts it."""
    tender_id = uuid.UUID(_new_tender(client, members))
    async with UnitOfWork() as uow:
        item, _capability = await uow.knowledge.create_capability(
            organization_id=uuid.UUID(members.org_id),
            title="Tunnel ventilation",
            content_fingerprint=uuid.uuid4().hex,
        )
        claim = ReanalysisClaim(
            tender_id=tender_id,
            knowledge_item_id=item.id,
            state_version=1,
            status="failed",
            claim_token=uuid.uuid4(),
            locked_until=func.now(),
            failed_at=func.now(),
            error_code="WORKER_LOST",
        )
        uow.session.add(claim)
        await uow.session.flush()
        await uow.commit()
    return Call("POST", f"/reanalysis-claims/{claim.id}/rerun", None, 202)


_CASES: dict[str, Callable[[TestClient, Members], Awaitable[Call]]] = {
    "compliance_check": _compliance_check,
    "create_tender": _create_tender,
    "create_workflow_run": _create_workflow_run,
    "gate_decision": _gate_decision,
    "graph_projection_trigger": _graph_projection_trigger,
    "knowledge_selection_change": _knowledge_selection_change,
    "proposal_generation": _proposal_generation,
    "reanalysis_rerun": _reanalysis_rerun,
    "requirement_check": _requirement_check,
    "resource_selection": _resource_selection,
}

# Read from the route table, so a route that takes a key later is a
# parameter here at once, and fails on the first line of each test until it
# has a case above.
_KEYED = sorted(keyed_routes().items())
_IDS = [f"{operation}: {method} {path}" for (method, path), operation in _KEYED]


def _send(
    client: TestClient, call: Call, headers: dict[str, str], key: str
) -> tuple[httpx.Response, list[str]]:
    """The response, and every statement the request sent that is not a
    SELECT. Recorded on the app's engine with before_cursor_execute, as
    test_citation_query_counts.py counts; the engine is read here, not
    imported, because the route tests' conftest swaps it at run time."""
    writes: list[str] = []

    def _record(conn, cursor, statement, parameters, context, executemany):
        if not statement.lstrip().upper().startswith("SELECT"):
            writes.append(statement)

    app_engine = db_session.engine.sync_engine
    event.listen(app_engine, "before_cursor_execute", _record)
    try:
        response = client.request(
            call.method, call.path, json=call.json, headers={**headers, "Idempotency-Key": key}
        )
    finally:
        event.remove(app_engine, "before_cursor_execute", _record)
    return response, writes


async def _row_counts() -> dict[str, int]:
    """How many rows every table holds: the tenders, runs, decisions,
    selections, operations, audit events, outbox events and idempotency
    records among them."""
    async with UnitOfWork() as uow:
        return {
            table.name: (
                await uow.session.execute(select(func.count()).select_from(table))
            ).scalar_one()
            for table in Base.metadata.sorted_tables
        }


def _changed(before: dict[str, int], after: dict[str, int]) -> str:
    return "row counts moved: " + ", ".join(
        f"{name} {before[name]} -> {after[name]}" for name in before if before[name] != after[name]
    )


async def _record_for(org_id: str, operation: str, key: str) -> IdempotencyRecord:
    async with UnitOfWork() as uow:
        record = await uow.idempotency.get(uuid.UUID(org_id), operation, key)
    assert record is not None, "the first request left no record"
    return record


def _hash_of(sent: httpx.Request, user_id: uuid.UUID) -> str:
    """The hash of exactly what was sent, in the name of `user_id`."""
    return request_hash(
        sent.method, sent.url.path, sent.url.query.decode(), sent.content, user_id=user_id
    )


def _matches(template: str, path: str) -> bool:
    return re.fullmatch(re.sub(r"\{\w+\}", "[^/]+", template), path) is not None


@pytest.fixture
def token_reads(monkeypatch) -> list[uuid.UUID]:
    """Every time a bearer token is turned into a user, and who it was.
    dependencies._user_from_token is the one place that happens, and
    get_current_user looks it up at call time."""
    reads: list[uuid.UUID] = []
    original = dependencies._user_from_token

    async def _counting(raw_token: str):
        user = await original(raw_token)
        reads.append(user.id)
        return user

    monkeypatch.setattr(dependencies, "_user_from_token", _counting)
    return reads


def test_every_keyed_operation_has_a_case():
    assert {operation for _, operation in _KEYED} == set(_CASES)


@pytest.mark.asyncio
@pytest.mark.parametrize(("route", "operation"), _KEYED, ids=_IDS)
async def test_another_members_request_under_the_same_key_is_a_conflict_and_runs_nothing(
    client: TestClient,
    register_actor,
    add_member_with_role,
    token_reads,
    route: tuple[str, str],
    operation: str,
):
    assert operation in _CASES, f"{operation} takes a key and has no case in this file"
    members = _members(register_actor, add_member_with_role)
    call = await _CASES[operation](client, members)
    assert call.method == route[0], "the case does not call the route it is listed under"
    assert _matches(route[1], call.path), "the case does not call the route it is listed under"
    key = str(uuid.uuid4())

    # The first member's request runs and its reply is stored.
    token_reads.clear()
    first, first_writes = _send(client, call, members.first, key)
    assert first.status_code == call.status, first.text
    assert first_writes, "the request ran and no write was recorded: the recorder is off the path"
    assert token_reads == [members.first_id], "the token was read more than once for one request"
    record = await _record_for(members.org_id, operation, key)
    assert record.status == "completed"
    before = await _row_counts()
    assert before["idempotency_records"] == 1

    # A second member, allowed the route, sends that key and that request.
    second, second_writes = _send(client, call, members.second, key)
    assert second.request.content == first.request.content
    assert second.status_code == 409, (
        f"another member was answered {second.status_code}: {second.text[:300]}"
    )
    assert second.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
    # PR 54: the sentence no longer says "payload". Here the two requests'
    # bodies are byte for byte the same and only the sender differs, so
    # "a different request" is the true description.
    assert second.json()["error"]["message"] == "Idempotency-Key reused with a different request."
    assert second_writes == [], "the refused request wrote"
    after = await _row_counts()
    assert after == before, _changed(before, after)

    # The first member's own retry still replays what was stored.
    retry, retry_writes = _send(client, call, members.first, key)
    assert retry.status_code == first.status_code
    assert retry.json() == first.json()
    assert retry_writes == [], "a replay wrote"
    after = await _row_counts()
    assert after == before, _changed(before, after)
    kept = await _record_for(members.org_id, operation, key)
    assert (kept.id, kept.request_hash, kept.response_body) == (
        record.id,
        record.request_hash,
        record.response_body,
    ), "the other member's request changed the record"

    # Why it was a conflict: the record is hashed in the first member's name.
    assert record.request_hash == _hash_of(first.request, members.first_id), (
        "the stored hash is not the request's in the name of the member who sent it"
    )
    assert record.request_hash != _hash_of(first.request, members.second_id)


@pytest.mark.asyncio
@pytest.mark.parametrize(("route", "operation"), _KEYED, ids=_IDS)
async def test_a_member_not_allowed_the_route_gets_the_403_and_not_a_word_about_the_key(
    client: TestClient, register_actor, add_member_with_role, route: tuple[str, str], operation: str
):
    """The permission check still runs ahead of the idempotency dependency:
    a role that may not call the route is refused as it always was, whether
    or not the key it sends is someone's."""
    assert operation in _CASES, f"{operation} takes a key and has no case in this file"
    members = _members(register_actor, add_member_with_role)
    call = await _CASES[operation](client, members)
    key = str(uuid.uuid4())
    first, _ = _send(client, call, members.first, key)
    assert first.status_code == call.status, first.text
    before = await _row_counts()

    refused, writes = _send(client, call, members.not_allowed, key)

    assert refused.status_code == 403, refused.text
    assert refused.json()["error"]["code"] == "ROLE_NOT_PERMITTED"
    assert writes == []
    after = await _row_counts()
    assert after == before, _changed(before, after)


@pytest.mark.asyncio
async def test_each_member_runs_their_own_action_under_their_own_key(
    client: TestClient, register_actor, add_member_with_role
):
    """The conflict is about the key, not the request: the same request from
    the second member under a key of their own runs, and makes their own
    bid."""
    members = _members(register_actor, add_member_with_role)
    call = await _create_tender(client, members)

    first, _ = _send(client, call, members.first, str(uuid.uuid4()))
    second, _ = _send(client, call, members.second, str(uuid.uuid4()))

    assert (first.status_code, second.status_code) == (201, 201), second.text
    assert first.json()["id"] != second.json()["id"]
    counts = await _row_counts()
    assert (counts["tenders"], counts["idempotency_records"]) == (2, 2)


async def _seed_in_progress(
    members: Members, call: Call, body: bytes, key: str, lease_seconds: int
) -> IdempotencyRecord:
    """An in_progress create_tender record held by the first member, as if
    their request were still running (a positive lease) or had died (a
    negative one: already lapsed)."""
    async with UnitOfWork() as uow:
        record = await uow.idempotency.create_in_progress(
            organization_id=uuid.UUID(members.org_id),
            operation="create_tender",
            idempotency_key=key,
            request_hash=request_hash(call.method, call.path, "", body, user_id=members.first_id),
            lease=_LEASE,
            retention=_RETENTION,
        )
        await uow.session.execute(
            text(
                "UPDATE idempotency_records "
                "SET locked_until = now() + make_interval(secs => :secs) WHERE id = :id"
            ),
            {"id": record.id, "secs": lease_seconds},
        )
        await uow.commit()
    async with UnitOfWork() as uow:
        seeded = await uow.idempotency.get(uuid.UUID(members.org_id), "create_tender", key)
    assert seeded is not None
    return seeded


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "lease_seconds", [30, -1], ids=["while the lease is live", "after the lease lapsed"]
)
async def test_another_member_neither_waits_on_nor_takes_over_a_record_in_progress(
    client: TestClient, register_actor, add_member_with_role, lease_seconds: int
):
    """A live lease answers the owner's retry IDEMPOTENCY_IN_PROGRESS, and a
    lapsed one lets the owner's retry take the record over and do the work
    (tests/integration/test_idempotency.py). Neither is for another member:
    the hash is compared first, so they get the conflict, the record keeps
    its holder and its lease, and no bid is made."""
    members = _members(register_actor, add_member_with_role)
    call = await _create_tender(client, members)
    key = str(uuid.uuid4())
    body = httpx.Request(call.method, "http://testserver" + call.path, json=call.json).content
    seeded = await _seed_in_progress(members, call, body, key, lease_seconds)
    before = await _row_counts()

    response, writes = _send(client, call, members.second, key)

    assert response.request.content == body, "the seeded hash is not over the bytes sent"
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "IDEMPOTENCY_CONFLICT"
    assert "Retry-After" not in response.headers
    assert writes == []
    after = await _row_counts()
    assert after == before, _changed(before, after)
    kept = await _record_for(members.org_id, "create_tender", key)
    assert (kept.status, kept.claim_token, kept.locked_until) == (
        "in_progress",
        seeded.claim_token,
        seeded.locked_until,
    )


@pytest.mark.asyncio
async def test_control_the_owner_of_that_record_is_told_to_wait(
    client: TestClient, register_actor, add_member_with_role
):
    """The seeded record does match its owner's request: the same seed, sent
    by the first member, is IDEMPOTENCY_IN_PROGRESS. So the conflict above
    is the user in the hash, not a seed that matches nobody."""
    members = _members(register_actor, add_member_with_role)
    call = await _create_tender(client, members)
    key = str(uuid.uuid4())
    body = httpx.Request(call.method, "http://testserver" + call.path, json=call.json).content
    await _seed_in_progress(members, call, body, key, 30)

    response, _ = _send(client, call, members.first, key)

    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "IDEMPOTENCY_IN_PROGRESS"


def test_the_same_request_in_two_users_names_makes_two_hashes():
    """The function itself, with no route and no database: the user is part
    of what is hashed, and in one user's name the hash is the same every
    time."""
    one, other = uuid.uuid4(), uuid.uuid4()
    request = ("POST", "/gates/1/decision", "", b'{"decision":"approve"}')

    assert request_hash(*request, user_id=one) == request_hash(*request, user_id=one)
    assert request_hash(*request, user_id=one) != request_hash(*request, user_id=other)
