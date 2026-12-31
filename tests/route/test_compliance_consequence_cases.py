"""What each act on a compliance answer leaves blocking the sign-off is what the
Compliance page says beforehand.

`blocks` is the API's word for an answer as it is. In the form a person picks an
answer that nobody has given yet, so the page works out for itself what that one
would block (apps/web/src/compliance/consequence.ts). One list of cases holds the
two together, apps/web/src/compliance/consequenceCases.json: the web's own test
puts them to that function, and here each is brought about in the database, the
act is sent to the real route, and the `blocks` that come back are compared.

Comparing with compliance_look.blocks alone would not do. Which proof an answer
rests on after an act is the part that can drift, and that is decided by the
writes. So every case first shows, from the trace, that it is what it says it is.
Every value is fake.
"""

import json
import uuid
from dataclasses import dataclass
from itertools import product
from pathlib import Path
from typing import Any, get_args

import pytest
from compliance_acts import REASON, seen
from fastapi.testclient import TestClient
from proof_world import NOT_MET, WORDS, Bid, certificate, check, new_bid, requirement, reword
from proof_world import run_out as ran_out
from tenderos_backend.agents.schemas.compliance import ComplianceProposal

pytestmark = pytest.mark.asyncio

CASES = json.loads(
    (
        Path(__file__).resolve().parents[2] / "apps/web/src/compliance/consequenceCases.json"
    ).read_text(encoding="utf-8")
)
ASK = "clarification_required"
NEW_WORDS = WORDS.replace("27001", "9001")


@dataclass(frozen=True)
class Case:
    """One bid with one requirement, and a person who may answer it."""

    client: TestClient
    headers: dict[str, str]
    bid: Bid
    requirement_id: uuid.UUID

    async def proof(self, kind: str) -> list[uuid.UUID]:
        """What TenderOS cites: a certificate, or nothing. One that fails is
        valid while it is cited, or the answer would be lowered."""
        return [] if kind == "none" else [await certificate(self.bid, f"Certificate {kind}")]

    async def tenderos(self, status: str, cites: list[uuid.UUID], words: str = WORDS) -> str:
        """TenderOS answers. The entry's id."""
        entry = await check(self.bid, self.requirement_id, status, cites, words=words)
        return str(entry)

    def read(self, entry_id: str, more: str = "") -> dict[str, Any]:
        response = self.client.get(f"/compliance/{entry_id}{more}", headers=self.headers)
        assert response.status_code == 200, response.text
        return response.json()

    def act(self, entry_id: str, act: dict[str, str]) -> list[str]:
        """The act as the page sends it. What the answer then blocks."""
        shown = seen(self.client, self.headers, entry_id)
        path = f"/compliance/{entry_id}"
        if act["act"] == "change":
            # Another reason alone names no status.
            is_another = act["status"] != self.read(entry_id)["status"]
            status = {"status": act["status"]} if is_another else {}
            body = {**shown, **status, "reasoning_summary": REASON}
            response = self.client.patch(path, json=body, headers=self.headers)
        else:
            route = {"keep": "approve", "take": "take-tenderos-answer"}[act["act"]]
            response = self.client.post(f"{path}/{route}", json=shown, headers=self.headers)
        assert response.status_code == 200, response.text
        blocks = response.json()["blocks"]
        assert self.read(entry_id)["blocks"] == blocks, "a read says the same as the act"
        return blocks


@pytest.fixture
def new_case(client: TestClient, register_actor):
    async def _new(*, mandatory: bool) -> Case:
        headers, _, org_id = register_actor(display_name="Asha Rao")
        bid = await new_bid(org_id=uuid.UUID(org_id))
        return Case(client, headers, bid, await requirement(bid, mandatory=mandatory))

    return _new


def kind_of(evidence: list[dict[str, Any]]) -> str:
    """'counts', 'fails' or 'none', as the page tells them apart."""
    if not evidence:
        return "none"
    (one,) = evidence
    return "counts" if one["verified"] and one["validity_status"] == "valid" else "fails"


async def test_every_status_is_among_the_cases():
    """A new status, or one that goes, needs cases of its own."""
    statuses = get_args(ComplianceProposal.model_fields["status"].annotation)
    found = {(c["to"], c["mandatory"], c["proof"]) for c in CASES["after_a_change"]}
    assert found == set(product(statuses, [True, False], ["counts", "none"]))


@pytest.mark.parametrize(
    "case",
    CASES["after_a_change"],
    ids=lambda c: f"{c['to']}-{'mandatory' if c['mandatory'] else 'optional'}-{c['proof']}",
)
async def test_a_change_of_status(new_case, case: dict):
    page = await new_case(mandatory=case["mandatory"])
    # One that is another than the status it is changed to.
    before = NOT_MET if case["to"] == ASK else ASK
    entry_id = await page.tenderos(before, await page.proof(case["proof"]))
    trace = page.read(entry_id, "/trace")
    assert (trace["status"], kind_of(trace["automated_evidence"])) == (before, case["proof"]), (
        "the premise"
    )

    assert page.act(entry_id, {"act": "change", "status": case["to"]}) == case["blocks"]


@pytest.mark.parametrize("case", CASES["which_proof"], ids=lambda c: c["name"])
async def test_which_proof_it_rests_on(new_case, case: dict):
    """A person's answer over TenderOS's first one, whose proof stays theirs,
    and then TenderOS's second with a proof of its own."""
    now, page = case["now"], await new_case(mandatory=True)
    words_changed, answered = now.get("words_changed", False), now.get("answered", True)
    own, latest = await page.proof(now["own"]), await page.proof(now["latest"])
    # The same status twice opens nothing again.
    is_opened = now.get("opened_again", False) or words_changed
    entry_id = await page.tenderos(NOT_MET if is_opened else now["automated"], own)
    page.act(entry_id, {"act": "change", "status": now["status"]})
    if words_changed and answered:
        await reword(page.bid, page.requirement_id, NEW_WORDS)
        await page.tenderos(now["automated"], latest, NEW_WORDS)
    else:
        await page.tenderos(now["automated"], latest)
        if words_changed:
            await reword(page.bid, page.requirement_id, NEW_WORDS)
    fails = [*(own if now["own"] == "fails" else []), *(latest if now["latest"] == "fails" else [])]
    if fails:
        await ran_out(*fails)

    entry, trace = page.read(entry_id), page.read(entry_id, "/trace")
    look = "wording_changed" if words_changed else "opened_again" if is_opened else None
    assert {
        "status": entry["status"],
        "own": kind_of(trace["evidence"]),
        "automated": entry["automated_status"],
        "latest": kind_of(trace["automated_evidence"]),
    } == {key: now[key] for key in ("status", "own", "automated", "latest")}, "the premise"
    assert (entry["decided_by"], entry["needs_look"]) == ("reviewer", look), "the premise"
    assert entry["analysis_for_current_wording"] is answered, "the premise"

    assert page.act(entry_id, case["act"]) == case["blocks"]


async def test_from_no_proof_to_nothing_blocking(new_case):
    """Only taking TenderOS's answer clears one that a person answered met
    before there was any proof."""
    path = CASES["from_no_proof_to_nothing_blocking"]
    page = await new_case(mandatory=path["mandatory"])
    seen_blocks: list[list[str]] = []
    entry_id = ""
    for step in path["steps"]:
        if step["who"] == "tenderos":
            entry_id = await page.tenderos(step["says"], await page.proof(step["proof"]))
            seen_blocks.append(page.read(entry_id)["blocks"])
        else:
            seen_blocks.append(page.act(entry_id, step["act"]))

    assert seen_blocks == [step["blocks"] for step in path["steps"]]
    assert seen_blocks[-1] == []
