"""One bid that holds every state a compliance answer can be in, and everything
that says which of them need a person or block the sign-off: the list, the
compliance review's live counts, the readiness report, and confirming many.

They go by one rule (domain/compliance_look.py; its cases are
tests/unit/test_compliance_look.py). Before it the review counted only the
answers that are not met, so a page could say that nothing needs anybody while
the sign-off stopped at a "met" that was opened again. A requirement nobody
has answered was in no count at all.

What each state is expected to say is written out once, by hand, and the four
are compared with it and so with each other. Real routes and services; every
value is fake.
"""

import uuid

import pytest
from compliance_acts import approve, change, seen
from fastapi.testclient import TestClient
from proof_world import (
    MET,
    NO_PROOF_FOUND,
    NOT_MET,
    WORDS,
    Bid,
    certificate,
    check,
    new_bid,
    requirement,
    reword,
    run_out,
)
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.compliance_look import ComplianceBlock
from tenderos_backend.domain.services import (
    gate_summary_service,
    readiness_service,
    requirement_service,
)
from tenderos_backend.orchestration.gates import build_gate_payload

pytestmark = pytest.mark.asyncio

PARTLY = "partially_compliant"
ASKS = "clarification_required"

UNRESOLVED = "unresolved_mandatory_requirement"
NOT_MET_BLOCK = "mandatory_requirement_not_met"
OLDER_WORDS = "compliance_decision_predates_edit"
OPENED_AGAIN = "reopened_compliance_decision"
NO_VALID_PROOF = "compliant_decision_without_valid_evidence"

# Each state by the code of the requirement that is in it: whether it is met,
# why it needs a person, what it blocks. _every_state builds them.
STATES: dict[str, tuple[bool, str | None, list[str]]] = {
    "MET": (True, None, []),
    "MET-CONFIRMED": (True, None, []),
    "MET-BY-A-PERSON": (True, None, []),
    "MET-BY-A-PERSON-ON-NOTHING": (True, None, [NO_VALID_PROOF]),
    # One proof that counts carries an answer; another that ran out does not
    # take that away.
    "MET-ON-ONE-OF-TWO": (True, None, []),
    "MET-ON-LAPSED": (True, None, [NO_VALID_PROOF]),
    "MET-ON-LAPSED-CONFIRMED": (True, None, [NO_VALID_PROOF]),
    "MET-OPENED-AGAIN": (True, "opened_again", [OPENED_AGAIN]),
    "MET-OLDER-WORDS": (True, "wording_changed", [OLDER_WORDS]),
    "PARTLY": (False, "not_met", []),
    "PARTLY-CONFIRMED": (False, None, []),
    "NOT-MET": (False, "not_met", [NOT_MET_BLOCK]),
    "NOT-MET-CONFIRMED": (False, None, [NOT_MET_BLOCK]),
    "NOT-MET-OPENED-AGAIN": (False, "opened_again", [NOT_MET_BLOCK, OPENED_AGAIN]),
    "NOT-MET-OPTIONAL": (False, "not_met", []),
    "ASKS": (False, "not_met", [UNRESOLVED]),
    "NO-PROOF-CONFIRMED": (False, None, [UNRESOLVED]),
}
NOT_ANSWERED = {"NONE": [UNRESOLVED], "NONE-OPTIONAL": []}


async def _every_state(bid: Bid) -> dict[str, uuid.UUID]:
    """A requirement in each of the states above, those with no answer, and
    one set aside whose answer would need a person and block. Returns the
    answers by code."""
    held, lapsed = await certificate(bid, "Held"), await certificate(bid, "Lapsed")
    ids: dict[str, uuid.UUID] = {}
    entries: dict[str, uuid.UUID] = {}

    async def answered(code: str, status: str, *cites: uuid.UUID, optional: bool = False) -> None:
        ids[code] = await requirement(bid, code, mandatory=not optional)
        entries[code] = await check(bid, ids[code], status, list(cites))

    await answered("MET", MET, held)
    await answered("MET-CONFIRMED", MET, held)
    await answered("MET-BY-A-PERSON", NO_PROOF_FOUND, held)
    await answered("MET-BY-A-PERSON-ON-NOTHING", NO_PROOF_FOUND)
    await answered("MET-ON-ONE-OF-TWO", MET, held, lapsed)
    await answered("MET-ON-LAPSED", MET, lapsed)
    await answered("MET-ON-LAPSED-CONFIRMED", MET, lapsed)
    await answered("MET-OPENED-AGAIN", MET, held)
    await answered("MET-OLDER-WORDS", MET, held)
    await answered("PARTLY", PARTLY, held)
    await answered("PARTLY-CONFIRMED", PARTLY, held)
    await answered("NOT-MET", NOT_MET)
    await answered("NOT-MET-CONFIRMED", NOT_MET)
    await answered("NOT-MET-OPENED-AGAIN", NOT_MET)
    await answered("NOT-MET-OPTIONAL", NOT_MET, optional=True)
    await answered("ASKS", ASKS)
    await answered("NO-PROOF-CONFIRMED", NO_PROOF_FOUND)
    await answered("SET-ASIDE", NOT_MET)

    for code in ("MET-CONFIRMED", "MET-ON-LAPSED-CONFIRMED"):
        await approve(entries[code], shows=MET)
    await approve(entries["PARTLY-CONFIRMED"], shows=PARTLY)
    await approve(entries["NOT-MET-CONFIRMED"], shows=NOT_MET)
    await approve(entries["NO-PROOF-CONFIRMED"], shows=NO_PROOF_FOUND)
    await change(entries["MET-BY-A-PERSON"], status=MET)
    await change(entries["MET-BY-A-PERSON-ON-NOTHING"], status=MET)
    await change(entries["MET-OPENED-AGAIN"])
    await check(bid, ids["MET-OPENED-AGAIN"], NOT_MET, [held])
    await change(entries["NOT-MET-OPENED-AGAIN"])
    await check(bid, ids["NOT-MET-OPENED-AGAIN"], PARTLY, [held])
    await reword(bid, ids["MET-OLDER-WORDS"], WORDS.replace("27001", "9001"))
    await requirement_service.patch_requirement(
        ids["SET-ASIDE"], bid.org, uuid.uuid4(), action="reject", notes="Not in scope."
    )
    for code in NOT_ANSWERED:
        ids[code] = await requirement(bid, code, mandatory=code != "NONE-OPTIONAL")
    await run_out(lapsed)

    aside = entries.pop("SET-ASIDE")
    assert aside not in entries.values()
    assert entries.keys() == STATES.keys()
    return entries


async def _live_counts(client: TestClient, headers: dict, bid: Bid) -> dict:
    """The compliance review's counts, as an open review serves them."""
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=bid.tender, prompt_bundle_version="test", model_config={}
        )
        gate_id = uuid.uuid4()
        summary = await gate_summary_service.compliance_review_summary(uow, bid.tender)
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=bid.tender,
            workflow_run_id=run.id,
            gate_key="compliance_review:plan-0",
            gate_type="compliance_review",
            request_payload=build_gate_payload(
                gate_id, "compliance_review", run.id, targets=[], summary=summary
            ),
        )
        await uow.commit()
    response = client.get(f"/gates/{gate_id}", headers=headers)
    assert response.status_code == 200, response.text
    live = response.json()["live_summary"]
    # One count more than the snapshot, the reader's own
    # (test_closed_answers_counted.py). Nothing is closed to an admin.
    assert live == {**response.json()["summary"], "closed_needs_judgement_count": 0}
    return live


async def test_everything_that_says_it_says_the_same(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    bid = await new_bid(org_id=uuid.UUID(org_id))
    entries = await _every_state(bid)
    codes = {str(entry_id): code for code, entry_id in entries.items()}

    # The list.
    response = client.get(f"/tenders/{bid.tender}/compliance", headers=headers)
    assert response.status_code == 200, response.text
    listed = response.json()
    said = {codes[r["id"]]: (r["status"] == MET, r["needs_look"], r["blocks"]) for r in listed}
    assert said == STATES

    # The review's counts.
    counts = await _live_counts(client, headers, bid)
    need = [code for code, (_, look, _) in STATES.items() if look is not None]
    blocked = {code: blocks for code, (_, _, blocks) in STATES.items()} | NOT_ANSWERED
    assert counts["compliance_entry_count"] == len(STATES)
    assert counts["needs_judgement_count"] == len(need) == 7
    assert counts["met_needs_judgement_count"] == len([c for c in need if STATES[c][0]]) == 2
    assert counts["not_checked_count"] == len(NOT_ANSWERED) == 2
    assert counts["blocking_count"] == len([c for c, blocks in blocked.items() if blocks]) == 11
    assert counts["status_counts"][MET] == len([c for c, (met, _, _) in STATES.items() if met])

    # The readiness report: each block, with the requirement it is about.
    report = await readiness_service.evaluate_readiness(bid.tender)
    names = set(ComplianceBlock.__args__)
    found = sorted(
        (blocker["labels"]["requirement_code"], blocker["category"])
        for blocker in report.blockers
        if blocker["category"] in names
    )
    assert found == sorted((code, block) for code, blocks in blocked.items() for block in blocks)
    assert report.counts["requirements_not_checked"] == counts["not_checked_count"]

    # Confirming all of them takes the met ones that need nothing, and no
    # other.
    done = client.post(
        f"/tenders/{bid.tender}/compliance/confirm",
        json={
            "entries": [
                {"id": str(entry_id), **seen(client, headers, entry_id)}
                for entry_id in entries.values()
            ]
        },
        headers=headers,
    )
    assert done.status_code == 200, done.text
    assert [codes[row["id"]] for row in done.json()["confirmed"]] == ["MET", "MET-ON-ONE-OF-TWO"]
    left_out = {codes[row["id"]]: row["reason"] for row in done.json()["left_out"]}
    for code, (met, look, _) in STATES.items():
        if look is not None:
            assert left_out[code] == look, code
        elif not met:
            assert left_out[code] == "not_met", code
    assert left_out["MET-ON-LAPSED"] == "proof_does_not_count"
    assert (
        left_out["MET-CONFIRMED"]
        == left_out["MET-BY-A-PERSON"]
        == left_out["MET-BY-A-PERSON-ON-NOTHING"]
        == left_out["MET-ON-LAPSED-CONFIRMED"]
        == "already_confirmed"
    )


async def test_a_date_that_passes_blocks_and_needs_nobody(client: TestClient, register_actor):
    """Nothing was written on the answer: its time is the same, and what the
    page is told is worked out now."""
    headers, _, org_id = register_actor()
    bid = await new_bid(org_id=uuid.UUID(org_id))
    held = await certificate(bid, "Held")
    entry_id = await check(bid, await requirement(bid), MET, [held])
    await approve(entry_id, shows=MET)
    before = client.get(f"/compliance/{entry_id}", headers=headers).json()
    assert (before["needs_look"], before["blocks"]) == (None, [])

    await run_out(held)

    after = client.get(f"/compliance/{entry_id}", headers=headers).json()
    assert after == {**before, "blocks": [NO_VALID_PROOF]}
    counts = await _live_counts(client, headers, bid)
    assert (counts["needs_judgement_count"], counts["blocking_count"]) == (0, 1)
