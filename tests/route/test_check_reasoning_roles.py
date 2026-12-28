"""Who is served the model's sentence about a requirement's last check
(RequirementDetailResponse.check_reasoning).

The sentence may quote the page it judged, so it goes by the page's own rule
for the caller's role: only a role that reads that page as written gets it.
Withheld is null, and so is masked, contact details in the page or not:
nothing hides them in the sentence.

- Every role, on the single read, for a page open to all (the RFP), one shown
  to some with contact details hidden (a resume) and one kept from some (the
  price sheet).
- Every role that may review, on every write that answers with a requirement:
  PATCH, merge and split, each keeping the wording, so the sentence is still
  there to be served or not.
- The page that counts is the primary one, the page that was judged.
- The list has it for nobody. The two answers are every member's.

The role sets are written by hand, never read from rbac.py. Each test looks
for the sentence's marker in the whole body. That no other code can read the
column is tests/unit/test_check_reasoning_readers.py. Every value is fake.
"""

import uuid
from dataclasses import dataclass

import pytest
from citation_seed import chunk_on_new_document, new_bid
from fastapi.testclient import TestClient
from read_world import ROLES
from tenderos_api.redaction import text_access
from tenderos_backend.core.enums import Role
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

PRICING = frozenset({"bid_manager", "commercial_reviewer", "approver", "admin"})
PERSONAL = frozenset({"bid_manager", "solution_architect", "talent_reviewer", "admin"})
REVIEWERS = ("bid_manager", "solution_architect", "proposal_writer", "admin")
# For each kind of page, the roles that read it as written.
READS_AS_WRITTEN = {
    "rfp": frozenset(ROLES),
    "resume": PERSONAL,
    "pricing_workbook": PRICING,
}
MARKER = "umber-lattice"
SENTENCE = f"The page asks for '{MARKER}', not for this."
WORDING = "The bidder shall keep an engineer on site."


@dataclass(frozen=True)
class World:
    headers: dict[str, dict[str, str]]
    org_id: str


@pytest.fixture
def world(client: TestClient, register_actor, add_member_with_role) -> World:
    """One organization with a member of every role."""
    admin, _, org_id = register_actor()
    headers = {"admin": admin}
    for role in ROLES:
        if role == "admin":
            continue
        email = f"{uuid.uuid4()}@example.com"
        headers[role], _, _ = register_actor(email=email)
        add_member_with_role(admin, org_id, email, role)
    return World(headers=headers, org_id=org_id)


async def _checked_requirement(
    org_id: str, kind: str, *, count: int = 1, also_cites: str | None = None
) -> tuple[str, list[str]]:
    """A bid with `count` requirements read from a page of this kind, each
    checked and not matched, with the model's sentence. The page's own text
    holds neither the marker nor a contact detail. Returns (tender,
    requirements)."""
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        _, chunk = await chunk_on_new_document(
            uow, kind=kind, filename=f"{kind}.pdf", text="A page.", tender_id=tender.id
        )
        ids = []
        for number in range(count):
            wording = f"{WORDING[:-1]}, shift {number}."
            requirement = await uow.requirements.create(
                tender_id=tender.id,
                display_code=f"STAFF-{number:03d}",
                requirement_text=wording,
                normalized_text=wording.lower(),
                category="staffing",
                mandatory=True,
                source_chunk_id=chunk.id,
                content_fingerprint=uuid.uuid4().hex,
            )
            if also_cites is not None:
                _, second = await chunk_on_new_document(
                    uow,
                    kind=also_cites,
                    filename=f"also-{also_cites}.pdf",
                    text="Another page.",
                    tender_id=tender.id,
                )
                await uow.requirements.add_citation(requirement.id, second.id)
            written = await uow.requirements.set_verdict_for_text(
                requirement.id,
                judged_text=wording,
                judged_chunk_id=chunk.id,
                supported_by_source=False,
                mandatory_language_supported=True,
                reasoning=SENTENCE,
            )
            assert written.outcome == "unchanged", "false stays false, and is written"
            ids.append(str(requirement.id))
        await uow.commit()
        return str(tender.id), ids


def _assert_served(response, role: str, kind: str, *, bodies: int = 1) -> None:
    """The sentence is in the body once per requirement still holding it for
    a role that reads the page as written, and nowhere in it otherwise."""
    assert response.status_code == 200, f"{kind} as {role}: {response.text}"
    expected = bodies if role in READS_AS_WRITTEN[kind] else 0
    assert response.text.count(MARKER) == expected, f"{kind} as {role}: {response.text}"


async def test_the_kinds_named_here_are_an_open_a_masked_and_a_withheld_one():
    """The premise, by the table the routes use: one role that gets each."""
    rules = {
        kind: text_access(Role.PROPOSAL_WRITER).rule_for(kind, synthetic=False, on_bid=True)[0]
        for kind in READS_AS_WRITTEN
    }
    assert rules == {"rfp": "full", "resume": "masked", "pricing_workbook": "withheld"}


@pytest.mark.parametrize("kind", READS_AS_WRITTEN)
async def test_the_single_read_serves_it_only_where_the_page_is_read_as_written(
    client: TestClient, world: World, kind: str
):
    tender_id, (requirement_id,) = await _checked_requirement(world.org_id, kind)
    for role in ROLES:
        single = client.get(f"/requirements/{requirement_id}", headers=world.headers[role])

        _assert_served(single, role, kind)
        body = single.json()
        assert body["check_reasoning"] == (SENTENCE if role in READS_AS_WRITTEN[kind] else None), (
            role
        )
        # The answers themselves, and what they come to, are every member's.
        assert (body["supported_by_source"], body["mandatory_language_supported"]) == (False, True)
        assert body["needs_look"] == "not_on_page"

        listed = client.get(f"/tenders/{tender_id}/requirements", headers=world.headers[role])
        assert listed.status_code == 200, listed.text
        assert MARKER not in listed.text, role
        assert "check_reasoning" not in listed.json()[0], role
        assert (
            listed.json()[0]["supported_by_source"],
            listed.json()[0]["mandatory_language_supported"],
            listed.json()[0]["needs_look"],
        ) == (False, True, "not_on_page"), role


@pytest.mark.parametrize("kind", READS_AS_WRITTEN)
@pytest.mark.parametrize("role", REVIEWERS)
async def test_every_writes_answer_goes_by_the_same_rule(
    client: TestClient, world: World, kind: str, role: str
):
    """May edit does not mean may read the page: a proposal writer edits a
    requirement read from the price sheet and is told nothing of it. Each
    write keeps the first one's wording, so its check still stands."""
    headers = world.headers[role]
    _, (first, second) = await _checked_requirement(world.org_id, kind, count=2)
    wording = client.get(f"/requirements/{first}", headers=headers).json()["requirement_text"]

    confirmed = client.patch(f"/requirements/{first}", json={"action": "confirm"}, headers=headers)
    _assert_served(confirmed, role, kind)

    edited = client.patch(f"/requirements/{first}", json={"category": "legal"}, headers=headers)
    _assert_served(edited, role, kind)

    merged = client.post(
        "/requirements/merge",
        json={
            "requirement_ids": [first, second],
            "merged_text": wording,
            "category": "legal",
            "mandatory": True,
        },
        headers=headers,
    )
    _assert_served(merged, role, kind)

    split = client.post(
        f"/requirements/{first}/split",
        json={
            "expected_text": wording,
            "new_items": [{"requirement_text": wording}, {"requirement_text": "A later part."}],
        },
        headers=headers,
    )
    # The first part keeps its check; the later part never had one.
    _assert_served(split, role, kind)
    assert split.json()[1]["check_reasoning"] is None


@pytest.mark.parametrize(
    ("judged", "also", "served"),
    [("rfp", "pricing_workbook", True), ("pricing_workbook", "rfp", False)],
)
async def test_the_page_that_was_judged_is_the_one_that_counts(
    client: TestClient, world: World, judged: str, also: str, served: bool
):
    """A second citation neither opens the sentence nor closes it."""
    _, (requirement_id,) = await _checked_requirement(world.org_id, judged, also_cites=also)

    body = client.get(
        f"/requirements/{requirement_id}", headers=world.headers["proposal_writer"]
    ).json()

    assert len(body["citations"]) == 2, "the premise"
    assert (body["check_reasoning"] == SENTENCE) is served
    assert (body["check_reasoning"] is None) is not served


async def test_a_file_given_a_closed_kind_takes_the_sentence_with_it(
    client: TestClient, world: World
):
    """The rule is read each time, from the kind the document has now."""
    headers = world.headers["proposal_writer"]
    _, (requirement_id,) = await _checked_requirement(world.org_id, "rfp")
    before = client.get(f"/requirements/{requirement_id}", headers=headers).json()
    assert before["check_reasoning"] == SENTENCE
    async with UnitOfWork() as uow:
        document = await uow.documents.get(uuid.UUID(before["citations"][0]["document_id"]))
        assert document is not None
        document.doc_type = "pricing_workbook"
        await uow.commit()

    after = client.get(f"/requirements/{requirement_id}", headers=headers)

    assert after.json()["check_reasoning"] is None
    assert MARKER not in after.text
