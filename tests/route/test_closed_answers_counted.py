"""How many of the answers that need a person wait for somebody else: those
closed to whoever asks (domain/services/closed_answers.py).

A page says "two answers need you" from a number and not from the answers, so
the number has to leave out what this reader cannot answer. It is the
reader's own, unlike every other count of a review. So these hold that:

- it says what the list of answers says one by one, as every role, on every
  read that has it: the bid, the list of bids, the review and the run's;
- it follows a paper's kind at once, both ways;
- it is only where the counts of this moment are. Not in what a review
  stores when it opens, which everybody is shown, and not in a decision's
  stored answer, which its sender can be given again in another role.

One statement for a whole list of bids: test_bid_list_query_count.py. The
role set is written out by hand, never read from rbac.py. Every value is
made up.
"""

import json
import uuid

import pytest
from company_papers import ACCOUNTS, POLICY, POLICY_NAME, check_reading, paper, set_kind
from compliance_acts import approve, change
from fastapi.testclient import TestClient
from money_world import OPENS_MONEY
from proof_world import MET, NO_PROOF_FOUND, NOT_MET, Bid, check, new_bid, requirement
from read_world import ROLES
from readers import text_access
from sqlalchemy import select
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.idempotency import IdempotencyRecord
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    bid_list_service,
    gate_summary_service,
    requirement_service,
)
from tenderos_backend.orchestration.gates import build_gate_payload

pytestmark = pytest.mark.asyncio

KEY = "closed_needs_judgement_count"


async def _open_review(bid: Bid, gate_type: str = "compliance_review") -> tuple[str, str]:
    """A run that waits at this review. Returns the run's and the gate's id."""
    summarise = {
        "compliance_review": gate_summary_service.compliance_review_summary,
        "requirement_review": gate_summary_service.requirement_review_summary,
    }[gate_type]
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(bid.tender, "test", {})
        gate_id = uuid.uuid4()
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=bid.tender,
            workflow_run_id=run.id,
            gate_key=f"{gate_type}:plan-0",
            gate_type=gate_type,
            request_payload=build_gate_payload(
                gate_id, gate_type, run.id, targets=[], summary=await summarise(uow, bid.tender)
            ),
        )
        await uow.workflow.update_run_status(
            run.id, "waiting_for_human", step=f"awaiting_{gate_type}"
        )
        await uow.commit()
        return str(run.id), str(gate_id)


def _members(client: TestClient, register_actor, add_member_with_role) -> tuple[dict, str]:
    """One company with a member of every role: their headers, and its id."""
    admin, _, org_id = register_actor()
    headers = {"admin": admin}
    for role in ROLES:
        if role != "admin":
            email = f"{uuid.uuid4()}@example.com"
            headers[role], _, _ = register_actor(email=email)
            add_member_with_role(admin, org_id, email, role)
    return headers, org_id


def _get(client: TestClient, path: str, headers: dict) -> dict:
    response = client.get(path, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


async def _every_kind_of_answer(bid: Bid) -> dict[str, bool]:
    """An answer for each way it can be closed, and each way it can need
    nobody. By its code: whether it waits for somebody else, for a reader who
    opens no money paper."""
    accounts = await paper(bid.org)
    tax = await paper(bid.org, "tax_paper", "Tax return 2025-26")
    policy = await paper(bid.org, POLICY, POLICY_NAME)
    entries: dict[str, uuid.UUID] = {}
    asked: dict[str, uuid.UUID] = {}

    async def answered(code: str, status: str = NOT_MET, **papers) -> None:
        asked[code] = await requirement(bid, code)
        entries[code] = await check_reading(bid, asked[code], status, **papers)

    await answered("CITED", cites=[accounts])
    await answered("ONLY-READ", read=[accounts])
    # Two papers close it, and it is one answer.
    await answered("TWO-PAPERS", cites=[accounts], read=[tax])
    # A person answered it, and TenderOS has answered differently since: one
    # after reading the accounts, the other without them.
    asked["ONLY-THE-NEWER"] = await requirement(bid, "ONLY-THE-NEWER")
    entries["ONLY-THE-NEWER"] = await check(bid, asked["ONLY-THE-NEWER"], NO_PROOF_FOUND, [])
    await change(entries["ONLY-THE-NEWER"], status=MET)
    await check_reading(bid, asked["ONLY-THE-NEWER"], NOT_MET, read=[accounts])
    await answered("ONLY-THE-PERSONS", read=[accounts])
    await change(entries["ONLY-THE-PERSONS"], status=MET)
    await check(bid, asked["ONLY-THE-PERSONS"], NO_PROOF_FOUND, [])

    await answered("MET", MET, cites=[accounts])
    await answered("CONFIRMED", read=[accounts])
    await approve(entries["CONFIRMED"], shows=NOT_MET)
    await answered("SET-ASIDE", read=[accounts])
    await requirement_service.patch_requirement(
        asked["SET-ASIDE"], bid.org, uuid.uuid4(), action="reject", notes="Not in scope."
    )
    await answered("A-POLICY", read=[policy])
    await answered("NO-PAPER")

    waits = {"CITED", "ONLY-READ", "TWO-PAPERS", "ONLY-THE-NEWER", "ONLY-THE-PERSONS"}
    return {code: code in waits for code in entries}


async def test_it_says_what_the_list_of_answers_says_to_each_role(
    client: TestClient, register_actor, add_member_with_role
):
    headers, org_id = _members(client, register_actor, add_member_with_role)
    bid = await new_bid(org_id=uuid.UUID(org_id))
    another = await new_bid(org_id=uuid.UUID(org_id))
    waits = await _every_kind_of_answer(bid)
    await check_reading(
        another, await requirement(another), NOT_MET, read=[await paper(another.org)]
    )
    run_id, gate_id = await _open_review(bid)
    await _open_review(another)

    for role in ROLES:
        mine = headers[role]
        listed = client.get(f"/tenders/{bid.tender}/compliance", headers=mine).json()
        codes = {
            r["id"]: r["display_code"]
            for r in client.get(f"/tenders/{bid.tender}/requirements", headers=mine).json()
        }
        one_by_one = {
            codes[a["requirement_id"]]
            for a in listed
            if a["needs_look"] is not None and (a["answer_closed"] or a["latest_closed"])
        }
        expected = set() if role in OPENS_MONEY else {code for code, w in waits.items() if w}
        assert one_by_one == expected, role

        bids = client.get(f"/organizations/{org_id}/tenders", headers=mine).json()
        by_bid = {one["id"]: one["open_gate"] for one in bids}
        [of_the_run] = client.get(f"/workflow-runs/{run_id}/gates", headers=mine).json()
        served = {
            "the bid": _get(client, f"/tenders/{bid.tender}", mine)["open_gate"][KEY],
            "the list of bids": by_bid[str(bid.tender)][KEY],
            "the review": _get(client, f"/gates/{gate_id}", mine)["live_summary"][KEY],
            "the run's reviews": of_the_run["live_summary"][KEY],
        }
        assert served == dict.fromkeys(served, len(expected)), role
        # Each bid's own.
        assert by_bid[str(another.tender)][KEY] == (0 if role in OPENS_MONEY else 1), role


async def test_it_follows_a_papers_kind_at_once(
    client: TestClient, register_actor, add_member_with_role
):
    headers, org_id = _members(client, register_actor, add_member_with_role)
    bid = await new_bid(org_id=uuid.UUID(org_id))
    one = await paper(bid.org, POLICY, POLICY_NAME)
    await check_reading(bid, await requirement(bid), NOT_MET, read=[one])
    await _open_review(bid)

    for kind, waits in ((POLICY, 0), (ACCOUNTS, 1), (POLICY, 0)):
        await set_kind(one, kind)
        seen = _get(client, f"/tenders/{bid.tender}", headers["solution_architect"])
        assert seen["open_gate"][KEY] == waits, kind


async def test_it_is_only_where_the_counts_of_this_moment_are(
    client: TestClient, register_actor, add_member_with_role
):
    """Not in what the review stored, as any role reads it. Not in the answer
    of the decision, nor in the stored one its sender is given again. And
    another review of a bid with the same answers has none."""
    headers, org_id = _members(client, register_actor, add_member_with_role)
    bid = await new_bid(org_id=uuid.UUID(org_id))
    await check_reading(bid, await requirement(bid), NOT_MET, read=[await paper(bid.org)])
    architect = headers["solution_architect"]

    another = await new_bid(org_id=uuid.UUID(org_id))
    await check_reading(
        another, await requirement(another), NOT_MET, read=[await paper(another.org)]
    )
    _, requirements_gate = await _open_review(another, "requirement_review")
    assert KEY not in _get(client, f"/tenders/{another.tender}", architect)["open_gate"]
    assert KEY not in json.dumps(_get(client, f"/gates/{requirements_gate}", architect))
    # That review's response has no place for it either. So this asks the service:
    # it looks for closed answers only where a compliance review is open.
    role = Role.SOLUTION_ARCHITECT
    of_the_service = await bid_list_service.get_bid(another.tender, role, text_access(role))
    assert of_the_service is not None and of_the_service.open_gate is not None
    assert of_the_service.open_gate.closed_needs_judgement_count is None

    _, gate_id = await _open_review(bid)
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(uuid.UUID(gate_id))
        assert gate is not None and KEY not in json.dumps(gate.request_payload)
    for role in ROLES:
        served = _get(client, f"/gates/{gate_id}", headers[role])
        assert KEY not in served["summary"] and KEY in served["live_summary"], role
        on_the_bid = _get(client, f"/tenders/{bid.tender}", headers[role])["open_gate"]
        assert KEY not in on_the_bid["summary"] and KEY in on_the_bid, role

    # The architect can still finish the review, and the answer waits.
    decide = {
        "url": f"/gates/{gate_id}/decision",
        "json": {"decision": "approve"},
        "headers": {**architect, "Idempotency-Key": f"finish-{gate_id}"},
    }
    first, again = client.post(**decide), client.post(**decide)
    assert (first.status_code, again.status_code) == (200, 200), (first.text, again.text)
    assert again.json() == first.json()
    assert KEY not in first.text
    async with UnitOfWork() as uow:
        stored = (await uow.session.scalars(select(IdempotencyRecord.response_body))).all()
    assert any((body or {}).get("gate_id") == gate_id for body in stored)
    assert all(KEY not in json.dumps(body) for body in stored)
