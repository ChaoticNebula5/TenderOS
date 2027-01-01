"""What a page sends and gets when a person acts on a compliance answer:
approve, change, take TenderOS's answer, confirm many.

- Every act names the answer by the updated_at the api served, to the
  microsecond. None goes through without it, or with one that names no zone.
- A change needs a reason, trimmed and 2,000 characters at most, and has to
  change something.
- Each refusal has its own code, and the answer is as it was after it.
- What the reads say of an answer: whether it needs a person, what it blocks,
  why TenderOS lowered it, what it asks the client, who decided last. The
  list, the single read, the trace and an act's own answer say the same.

Which act is refused after which write is test_compliance_old_page.py, what
confirming many does test_compliance_confirm_many.py, and who may act
test_compliance_routes.py. Real routes; every value is fake.
"""

import uuid
from dataclasses import dataclass, replace
from typing import Any

import pytest
from all_text import ALL_TEXT
from compliance_acts import seen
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
)
from sqlalchemy import text
from tenderos_api.schemas.compliance import CONFIRM_MAX_ANSWERS, REASON_MAX_CHARS
from tenderos_backend.db.session import get_session
from tenderos_backend.domain.services import compliance_service

pytestmark = pytest.mark.asyncio

PARTLY = "partially_compliant"
REASON = "Seen the original."


@dataclass(frozen=True)
class Page:
    """A person signed in to a company with one bid, whose one requirement
    TenderOS has answered."""

    client: TestClient
    headers: dict[str, str]
    user_id: str
    bid: Bid
    requirement_id: uuid.UUID
    held: uuid.UUID
    entry_id: str

    def read(self) -> dict[str, Any]:
        response = self.client.get(f"/compliance/{self.entry_id}", headers=self.headers)
        assert response.status_code == 200, response.text
        return response.json()

    def listed(self) -> dict[str, Any]:
        """The same answer in the bid's list."""
        response = self.client.get(f"/tenders/{self.bid.tender}/compliance", headers=self.headers)
        assert response.status_code == 200, response.text
        (one,) = [row for row in response.json() if row["id"] == self.entry_id]
        return one

    def trace(self) -> dict[str, Any]:
        response = self.client.get(f"/compliance/{self.entry_id}/trace", headers=self.headers)
        assert response.status_code == 200, response.text
        return response.json()

    def send(self, act: str, **body: Any):
        """One of the four acts, with exactly this body."""
        if act == "confirm":
            path = f"/tenders/{self.bid.tender}/compliance/confirm"
            body = {"entries": [{"id": self.entry_id, **body}]}
        else:
            path = f"/compliance/{self.entry_id}" + ("" if act == "change" else f"/{act}")
        return self.client.request(
            "PATCH" if act == "change" else "POST", path, json=body, headers=self.headers
        )

    def act(self, act: str, **body: Any) -> dict[str, Any]:
        """The act on the answer as it is now, which goes through. The answer
        the api gives back."""
        shown = seen(self.client, self.headers, self.entry_id)
        response = self.send(act, **shown, **body)
        assert response.status_code == 200, response.text
        if act != "confirm":
            return response.json()
        assert response.json()["left_out"] == []
        (one,) = response.json()["confirmed"]
        return one


@pytest.fixture
def open_page(client: TestClient, register_actor):
    """Factory: the page, with TenderOS's answer of this status."""

    async def _open(status: str = MET, **answered: Any) -> Page:
        headers, user_id, org_id = register_actor(display_name="Asha Rao")
        bid = await new_bid(org_id=uuid.UUID(org_id))
        requirement_id, held = await requirement(bid), await certificate(bid, "Held")
        entry_id = await check(bid, requirement_id, status, [held], **answered)
        return Page(client, headers, user_id, bid, requirement_id, held, str(entry_id))

    return _open


TAKE = "take-tenderos-answer"
ACTS = ["approve", "change", TAKE, "confirm"]
# What each act sends beside the time.
WITH = {"change": {"status": PARTLY, "reasoning_summary": REASON}}


# --- the answer the person saw ------------------------------------------------


@pytest.mark.parametrize("act", ACTS)
@pytest.mark.parametrize(
    "shown",
    [
        {},
        {"updated_at": None},
        {"updated_at": "yesterday"},
        # No zone: it would name a moment only by a guess.
        {"updated_at": "2026-12-30T10:00:00.000001"},
        # What the acts took before.
        {"status": MET},
        {"shown_status": MET},
    ],
    ids=["nothing", "null", "not-a-time", "no-zone", "a-status", "a-shown-status"],
)
async def test_no_act_goes_through_without_the_time(open_page, act: str, shown: dict):
    page = await open_page()
    before = page.read()

    response = page.send(act, **{**WITH.get(act, {}), **shown})

    assert response.status_code == 422, response.text
    assert any(error["loc"][-1] == "updated_at" for error in response.json()["detail"])
    assert page.read() == before


@pytest.mark.parametrize("act", ACTS)
async def test_the_time_is_compared_to_the_microsecond(open_page, act: str):
    """A script's own date holds milliseconds. The text it was served goes
    through, and the same time cut to milliseconds names another answer."""
    page = await open_page()
    if act == TAKE:
        page.act("change", reasoning_summary=REASON)
    async with get_session() as session:
        await session.execute(
            text("UPDATE compliance_entries SET updated_at = '2026-12-30T10:00:00.123456Z'")
        )
        await session.commit()
    served = page.read()["updated_at"]
    assert served == "2026-12-30T10:00:00.123456Z"

    cut = page.send(act, updated_at="2026-12-30T10:00:00.123Z", **WITH.get(act, {}))
    if act == "confirm":
        assert cut.json() == {
            "confirmed": [],
            "left_out": [{"id": page.entry_id, "reason": "changed"}],
        }
    else:
        assert cut.status_code == 409, cut.text
        assert cut.json()["error"]["code"] == "COMPLIANCE_ENTRY_CHANGED"
    assert page.read()["updated_at"] == served

    kept = page.send(act, updated_at=served, **WITH.get(act, {}))
    assert kept.status_code == 200, kept.text
    assert page.read()["updated_at"] != served


@pytest.mark.parametrize("act", ["approve", "change", TAKE])
async def test_an_older_answer_is_named_with_what_it_is_now(open_page, act: str):
    page = await open_page()
    shown = seen(page.client, page.headers, page.entry_id)
    await check(page.bid, page.requirement_id, NOT_MET, [page.held])
    before = page.read()

    response = page.send(act, **shown, **WITH.get(act, {}))

    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert (error["code"], error["details"]) == (
        "COMPLIANCE_ENTRY_CHANGED",
        {"current_status": NOT_MET},
    )
    assert page.read() == before


# --- a change and its reason --------------------------------------------------


@pytest.mark.parametrize(
    ("body", "code"),
    [
        ({"status": NOT_MET}, "COMPLIANCE_REASON_REQUIRED"),
        ({"status": NOT_MET, "reasoning_summary": None}, "COMPLIANCE_REASON_REQUIRED"),
        ({"status": NOT_MET, "reasoning_summary": ""}, "COMPLIANCE_REASON_REQUIRED"),
        ({"status": NOT_MET, "reasoning_summary": " \n\t "}, "COMPLIANCE_REASON_REQUIRED"),
        # Back to TenderOS's own answer: the person's old reason would stay.
        ({"status": MET}, "COMPLIANCE_REASON_REQUIRED"),
        ({"reasoning_summary": "   "}, "COMPLIANCE_REASON_REQUIRED"),
        ({"status": PARTLY, "reasoning_summary": "   "}, "COMPLIANCE_REASON_REQUIRED"),
        ({}, "COMPLIANCE_NOTHING_TO_CHANGE"),
        ({"status": PARTLY}, "COMPLIANCE_NOTHING_TO_CHANGE"),
        ({"reasoning_summary": "x" * (REASON_MAX_CHARS + 1)}, None),
        # An answer nobody can give.
        ({"status": "not_reviewed", "reasoning_summary": REASON}, None),
    ],
    ids=[
        "another-status-alone",
        "a-null-reason",
        "an-empty-reason",
        "a-blank-reason",
        "back-to-tenderos-answer-alone",
        "a-blank-reason-alone",
        "the-same-status-and-a-blank-reason",
        "nothing",
        "the-same-status",
        "too-long-a-reason",
        "not-reviewed",
    ],
)
async def test_a_change_that_is_refused_writes_nothing(
    open_page, body: dict[str, Any], code: str | None
):
    """On an answer opened again, which a change that went through would
    approve."""
    page = await open_page()
    page.act("change", status=PARTLY, reasoning_summary="Held, for one site only.")
    await check(page.bid, page.requirement_id, NOT_MET, [page.held])
    await check(page.bid, page.requirement_id, MET, [page.held])
    before = page.read()
    assert (before["status"], before["automated_status"], before["human_approved"]) == (
        PARTLY,
        MET,
        False,
    ), "the premise"

    response = page.send("change", updated_at=before["updated_at"], **body)

    assert response.status_code == 422, response.text
    assert (response.json().get("error") or {}).get("code") == code
    assert page.read() == before


@pytest.mark.parametrize(
    ("body", "stored"),
    [
        (
            {"status": NOT_MET, "reasoning_summary": "  It ran out. \n"},
            (NOT_MET, "It ran out."),
        ),
        ({"reasoning_summary": REASON}, (MET, REASON)),
        ({"status": MET, "reasoning_summary": REASON}, (MET, REASON)),
        # The spaces around it do not count.
        (
            {"reasoning_summary": " " + "x" * REASON_MAX_CHARS + " "},
            (MET, "x" * REASON_MAX_CHARS),
        ),
    ],
    ids=["another-status-and-a-reason", "a-reason", "the-same-status-and-a-reason", "the-longest"],
)
async def test_a_change_keeps_the_persons_reason_trimmed(
    open_page, body: dict[str, Any], stored: tuple[str, str]
):
    assert REASON_MAX_CHARS == 2000
    page = await open_page()

    changed = page.act("change", **body)

    assert (changed["status"], changed["reasoning_summary"]) == stored
    assert (changed["decided_by"], changed["human_approved"]) == ("reviewer", True)
    assert page.read() == changed


# --- taking TenderOS's answer ---------------------------------------------------


async def test_taking_it_and_its_two_refusals(open_page):
    page = await open_page()

    def refusal() -> tuple[int, str, dict[str, str]]:
        before = page.read()
        response = page.send(TAKE, updated_at=before["updated_at"])
        assert page.read() == before
        error = response.json()["error"]
        return response.status_code, error["code"], error["details"]

    not_offered = (409, "COMPLIANCE_ANSWER_NOT_OFFERED")
    assert refusal() == (*not_offered, {"reason": "already_tenderos_answer"})

    page.act("change", status=NOT_MET, reasoning_summary=REASON)
    other_words = WORDS.replace("27001", "9001")
    await reword(page.bid, page.requirement_id, other_words)
    assert refusal() == (*not_offered, {"reason": "for_older_words"})

    await check(page.bid, page.requirement_id, MET, [page.held], words=other_words)
    taken = page.act(TAKE)
    assert (taken["status"], taken["decided_by"], taken["human_approved"]) == (
        MET,
        "analysis",
        True,
    )
    assert taken["reasoning_summary"] == taken["automated_reasoning_summary"]


# --- confirming many ------------------------------------------------------------


async def test_the_list_that_is_sent_and_what_comes_back(open_page):
    page = await open_page()
    partly = await check(page.bid, await requirement(page.bid, "ELG-002"), PARTLY, [page.held])
    unknown = str(uuid.uuid4())
    shown = seen(page.client, page.headers, page.entry_id)

    response = page.client.post(
        f"/tenders/{page.bid.tender}/compliance/confirm",
        json={
            "entries": [
                {"id": str(partly), **seen(page.client, page.headers, partly)},
                {"id": page.entry_id, **shown},
                {"id": unknown, **shown},
            ]
        },
        headers=page.headers,
    )

    assert response.status_code == 200, response.text
    # A confirmed one is the whole answer, as it is served now.
    assert response.json() == {
        "confirmed": [page.read()],
        "left_out": [
            {"id": str(partly), "reason": "not_met"},
            {"id": unknown, "reason": "gone"},
        ],
    }
    assert page.read()["human_approved"] is True


@pytest.mark.parametrize(
    "count", [0, 2, CONFIRM_MAX_ANSWERS + 1], ids=["none", "twice", "too-many"]
)
async def test_a_list_that_is_no_list_of_answers(open_page, count: int):
    """None at all, one of them twice, or more than one request takes."""
    page = await open_page()
    shown = seen(page.client, page.headers, page.entry_id)
    ids = [page.entry_id] * count if count == 2 else [str(uuid.uuid4()) for _ in range(count)]

    response = page.client.post(
        f"/tenders/{page.bid.tender}/compliance/confirm",
        json={"entries": [{"id": one, **shown} for one in ids]},
        headers=page.headers,
    )

    assert response.status_code == 422, response.text
    assert page.read()["human_approved"] is False


async def test_the_most_one_request_takes(open_page):
    page = await open_page()
    shown = seen(page.client, page.headers, page.entry_id)
    ids = [page.entry_id, *(str(uuid.uuid4()) for _ in range(CONFIRM_MAX_ANSWERS - 1))]
    assert len(ids) == 500

    response = page.client.post(
        f"/tenders/{page.bid.tender}/compliance/confirm",
        json={"entries": [{"id": one, **shown} for one in ids]},
        headers=page.headers,
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert [one["id"] for one in body["confirmed"]] == [page.entry_id]
    assert [one["id"] for one in body["left_out"]] == ids[1:]


# --- what the reads say of it ---------------------------------------------------


async def test_every_read_and_an_acts_own_answer_say_the_same(open_page):
    page = await open_page(asks="Is a copy enough?")
    for act, body in (("approve", {}), ("change", WITH["change"]), (TAKE, {}), ("approve", {})):
        returned = page.act(act, **body)
        assert returned == page.read() == page.listed()
        assert page.trace()["updated_at"] == returned["updated_at"]

    # A check that says the same is another answer all the same.
    await check(page.bid, page.requirement_id, MET, [page.held])
    assert page.trace()["updated_at"] == page.listed()["updated_at"] != returned["updated_at"]


async def test_what_an_answer_needs_and_blocks(open_page):
    page = await open_page()
    assert (page.read()["needs_look"], page.read()["blocks"]) == (None, [])

    page.act("change", reasoning_summary=REASON)
    await check(page.bid, page.requirement_id, NOT_MET, [page.held])
    assert (page.read()["needs_look"], page.read()["blocks"]) == (
        "opened_again",
        ["reopened_compliance_decision"],
    )
    taken = page.act(TAKE)
    assert (taken["needs_look"], taken["blocks"]) == (None, ["mandatory_requirement_not_met"])


async def test_why_tenderos_lowered_its_answer(open_page):
    """The stored reason is of the answer the model proposed, so the code is
    served beside it, whoever's answer is in effect."""
    page = await open_page()
    assert page.read()["automated_lowered_because"] is None

    await check(page.bid, page.requirement_id, MET, [])
    lowered = page.read()
    assert (lowered["status"], lowered["automated_lowered_because"]) == (
        NO_PROOF_FOUND,
        "none_cited",
    )
    changed = page.act("change", status=MET, reasoning_summary=REASON)
    assert (changed["status"], changed["automated_lowered_because"]) == (MET, "none_cited")

    await check(page.bid, page.requirement_id, MET, [page.held])
    assert page.read()["automated_lowered_because"] is None

    # A requirement's first answer says it as well.
    first = await check(page.bid, await requirement(page.bid, "ELG-002"), MET, [])
    assert replace(page, entry_id=str(first)).read()["automated_lowered_because"] == "none_cited"


async def test_the_question_is_served_while_tenderos_asks_it(open_page):
    page = await open_page(PARTLY, asks="Is a copy enough?")
    assert page.read()["question"] == "Is a copy enough?"
    # A person who answers otherwise closes it, and the page still has it.
    assert page.act("change", status=MET, reasoning_summary=REASON)["question"] is not None

    await check(page.bid, page.requirement_id, PARTLY, [page.held])
    assert page.read()["question"] is None


# --- who decided last -------------------------------------------------------------


async def test_the_last_decision_names_what_was_done_and_by_whom(open_page):
    page = await open_page()
    assert page.read()["last_decision"] is None, "TenderOS's, and nobody approved it"

    def decided(returned: dict[str, Any]) -> str:
        decision = returned["last_decision"]
        assert (decision["user_id"], decision["display_name"]) == (page.user_id, "Asha Rao")
        assert decision["at"] is not None
        assert page.listed()["last_decision"] == decision
        return decision["what"]

    assert decided(page.act("confirm")) == "confirmed_with_others"
    # The next answer is another one, which nobody has approved.
    await check(page.bid, page.requirement_id, PARTLY, [page.held])
    assert page.read()["last_decision"] is None
    assert decided(page.act("approve")) == "confirmed"

    assert decided(page.act("change", status=MET, reasoning_summary=REASON)) == "changed"
    # Opened again, it is still what this person said.
    await check(page.bid, page.requirement_id, NOT_MET, [page.held])
    assert page.read()["human_approved"] is False
    assert decided(page.read()) == "changed"
    assert decided(page.act("approve")) == "confirmed"

    assert decided(page.act(TAKE)) == "took_tenderos_answer"
    await reword(page.bid, page.requirement_id, WORDS.replace("27001", "9001"))
    assert page.read()["last_decision"] is None, "nobody has approved it for the new words"


async def test_somebody_without_an_account_is_named_by_nobody(open_page):
    page = await open_page()
    gone = uuid.uuid4()
    entry = await compliance_service.get_compliance_entry(uuid.UUID(page.entry_id))
    assert entry is not None
    await compliance_service.approve_compliance_entry(
        entry.id, gone, shown_updated_at=entry.updated_at, access=ALL_TEXT
    )

    decision = page.read()["last_decision"]

    assert (decision["what"], decision["user_id"], decision["display_name"]) == (
        "confirmed",
        str(gone),
        None,
    )
