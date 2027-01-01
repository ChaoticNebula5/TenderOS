"""A money paper's words come out of the api to the four roles that open money
papers, and to nobody else, whatever they were written into.

The world (money_world.py) plants another figure in each place such words can
go: the file, the page's text, a heading, a sheet's name, TenderOS's
sentences and questions, and a person's reason. The tests look for the
figures in each response's whole body.

- The sweep calls every row of READ_MATRIX as every role, for each of the
  world's answers and papers. For a role outside the four, no response holds
  any figure, a refusal included. For one of the four, each response holds
  exactly the figures written down for it (money_world.SERVES), so a read
  that begins to serve one, or stops, is seen. The calls the matrix's own
  test makes over this world are held to the same there and not made again.
  A read route added later has to be on the matrix, and is swept by that.
- The acts do the same for the writes: an architect may act on answers and
  opens no money paper. Confirm, change, take and confirm many are refused
  for them with the papers' names and nothing of their words.
- Every route whose response has the closed answer's flags is on one of the
  two lists, and none of them stores its reply.

The role sets are written out by hand, never read from rbac.py. What closes
an answer, and when it opens again, is tests/integration/test_closed_answers.py.
"""

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from keyed_routes import keyed_routes
from money_world import (
    ACCOUNTS_NAME,
    CERTIFICATE_NAME,
    ITS_TRACE,
    ONE_ANSWER,
    OPENS_MONEY,
    OWN,
    PLANTED,
    SERVES,
    SERVES_ALWAYS,
    THE_LIST,
    MoneyWorld,
    build_money_world,
    figures_for,
    planted_in,
)
from read_world import ROLES, ReadWorld
from test_read_access_matrix import READ_MATRIX, Read, _routes_serving

# approve_compliance. The architect is the one who acts on answers and opens
# no money paper.
ACTS_ON_ANSWERS = frozenset({"bid_manager", "solution_architect", "approver", "admin"})
ARCHITECT = "solution_architect"

ACT_ROUTES = frozenset(
    {
        ("POST", "/compliance/{compliance_id}/approve"),
        ("POST", "/compliance/{compliance_id}/take-tenderos-answer"),
        ("POST", "/tenders/{tender_id}/compliance/confirm"),
        ("PATCH", "/compliance/{compliance_id}"),
    }
)
READ_ROUTES = frozenset({("GET", THE_LIST), ("GET", ONE_ANSWER), ("GET", ITS_TRACE)})


def test_each_place_has_a_figure_of_its_own():
    assert len(set(PLANTED.values())) == len(PLANTED) == 10
    assert set().union(*SERVES.values(), *SERVES_ALWAYS.values()) == set(PLANTED)


def _question(read: Read, rows: ReadWorld) -> tuple[str, str, dict | None, dict | None]:
    """What this read asks for over these rows."""
    return (
        read.method,
        read.path(rows),
        read.params(rows) if read.params else None,
        read.body(rows) if read.body else None,
    )


@pytest.mark.asyncio
async def test_no_read_gives_a_money_papers_words_to_a_role_that_cannot_open_it(
    client: TestClient, register_actor, add_member_with_role
):
    world = await build_money_world(client, register_actor, add_member_with_role)
    views = world.views()
    own = views.pop(OWN)
    # test_every_read_answers_each_role_as_the_matrix_says asks these.
    asked = [_question(read, own) for read in READ_MATRIX]
    problems: list[str] = []
    seen: set[tuple[str, str]] = set()
    for view, rows in views.items():
        for read in READ_MATRIX:
            question = _question(read, rows)
            if question in asked:
                continue
            asked.append(question)
            seen.add((read.template, view))
            method, path, params, body = question
            for role in ROLES:
                response = client.request(
                    method, path, params=params, json=body, headers=world.headers[role]
                )
                label = f"{method} {read.template} for {view} as {role}"
                if response.status_code >= 500:
                    problems.append(f"{label}: {response.status_code}")
                came, may = planted_in(response.text), figures_for(read.template, view, role)
                if came != may:
                    problems.append(f"{label}: gives {sorted(came)}, not {sorted(may)}")
    assert problems == [], f"{len(problems)} problems:\n" + "\n".join(problems)
    # Each line of the table was asked for here.
    assert set(SERVES) <= seen


def _money_papers(only: str | None = None, *, cited: bool) -> list[tuple]:
    names = [ACCOUNTS_NAME, CERTIFICATE_NAME] if only is None else [only]
    kinds = {ACCOUNTS_NAME: "audited_accounts", CERTIFICATE_NAME: "turnover_certificate"}
    return [(name, kinds[name], True, True, cited, cited) for name in names]


@pytest.mark.asyncio
async def test_every_member_is_told_which_papers_and_whether_it_is_closed_to_them(
    client: TestClient, register_actor, add_member_with_role
):
    """The papers are the same for every role: a bid manager is told why an
    architect did not confirm. The flags are the reader's own, and a text
    that is not there is so for one of them. The list, the single read and
    the trace say the same."""
    world = await build_money_world(client, register_actor, add_member_with_role)
    papers = {
        world.cited_answer: _money_papers(cited=True),
        world.read_answer: _money_papers(ACCOUNTS_NAME, cited=False),
        world.read.compliance_id: [],
    }
    for role in ROLES:
        headers = world.headers[role]
        listed = client.get(f"/tenders/{world.read.tender_id}/compliance", headers=headers).json()
        by_id = {answer["id"]: answer for answer in listed}
        assert set(by_id) == set(papers)
        for entry_id, expected in papers.items():
            one = client.get(f"/compliance/{entry_id}", headers=headers).json()
            trace = client.get(f"/compliance/{entry_id}/trace", headers=headers).json()
            assert one == by_id[entry_id], (role, entry_id)
            closed = bool(expected) and role not in OPENS_MONEY
            for answer in (one, trace):
                assert [
                    (
                        read["name"],
                        read["kind"],
                        read["in_effect"],
                        read["read_for_latest"],
                        read["cited"],
                        read["cited_by_latest"],
                    )
                    for read in answer["money_papers"]
                ] == expected, role
                assert answer["answer_closed"] is answer["latest_closed"] is closed, role
                if expected:
                    assert (answer["reasoning_summary"] is None) is closed, role
                    assert (answer["automated_reasoning_summary"] is None) is closed, role
                # Whether it is met stays every member's.
                assert answer["status"] in ("fully_compliant", "non_compliant", "not_reviewed")
            assert one["question_closed"] is closed, role
            assert (one["question"] is None) is (closed or not expected), role


@pytest.mark.asyncio
async def test_a_closed_pages_headings_and_sheet_name_go_with_its_text(
    client: TestClient, register_actor, add_member_with_role
):
    """Both traces. The name, the file and the page's number stay."""
    world = await build_money_world(client, register_actor, add_member_with_role)
    by_name = {
        ACCOUNTS_NAME: (
            "audited_accounts",
            14,
            None,
            ["Note 24: revenue of " + PLANTED["HEADING"]],
        ),
        CERTIFICATE_NAME: (
            "turnover_certificate",
            None,
            "Average " + PLANTED["SHEET_NAME"],
            None,
        ),
    }
    for role in ROLES:
        opens = role in OPENS_MONEY
        for path, lists in (
            (f"/compliance/{world.cited_answer}/trace", ("evidence", "automated_evidence")),
            (f"/proposal/claims/{world.read.claim_id}/trace", ("evidence",)),
        ):
            trace = client.get(path, headers=world.headers[role]).json()
            for name in lists:
                proof = {one["knowledge_item_title"]: one for one in trace[name]}
                assert set(proof) == set(by_name), (role, path, name)
                for title, (kind, page, sheet, headings) in by_name.items():
                    one = proof[title]
                    assert one["document_kind"] == kind
                    assert one["document_filename"] is not None
                    assert one["page_num"] == page
                    assert one["text_withheld"] is not opens
                    assert one["text_restricted_to"] == (None if opens else "money_papers")
                    assert (one["excerpt"] is None) is not opens
                    assert one["sheet_name"] == (sheet if opens else None)
                    assert (one["heading_path"] or None) == (headings if opens else None)


# --- the acts ---------------------------------------------------------------


def _shown(client: TestClient, world: MoneyWorld, entry_id: str) -> str:
    response = client.get(f"/compliance/{entry_id}", headers=world.headers["admin"])
    assert response.status_code == 200, response.text
    return response.json()["updated_at"]


def _act(
    client: TestClient, world: MoneyWorld, route: tuple[str, str], entry_id: str, role: str
) -> Response:
    """This act on this answer as it is now, as this role."""
    method, template = route
    shown = _shown(client, world, entry_id)
    path = template.format(compliance_id=entry_id, tender_id=world.read.tender_id)
    body: dict = {"updated_at": shown}
    if method == "PATCH":
        body["reasoning_summary"] = f"Seen by {role}."
    if template.endswith("/confirm"):
        body = {"entries": [{"id": entry_id, "updated_at": shown}]}
    return client.request(method, path, json=body, headers=world.headers[role])


@pytest.mark.asyncio
@pytest.mark.parametrize("route", sorted(ACT_ROUTES), ids=lambda route: " ".join(route))
async def test_an_act_on_an_answer_that_is_closed_is_refused_and_says_nothing(
    client: TestClient, register_actor, add_member_with_role, route: tuple[str, str]
):
    """An architect is refused, and told the papers' names. The three roles
    that act on answers and open money papers do it, and one that does not
    act on answers is refused as before."""
    world = await build_money_world(client, register_actor, add_member_with_role)
    answers = {world.cited_answer: [ACCOUNTS_NAME, CERTIFICATE_NAME]}
    if not route[1].endswith("/take-tenderos-answer"):
        # That one is a person's answer to give up; this is TenderOS's own.
        answers[world.read_answer] = [ACCOUNTS_NAME]
    is_confirm = route[1].endswith("/confirm")
    was_taken = False

    # The architect before the others, whose act may leave nothing to do.
    for role in sorted(ROLES, key=lambda role: role in OPENS_MONEY):
        for entry_id, names in answers.items():
            before = _shown(client, world, entry_id)
            response = _act(client, world, route, entry_id, role)
            label = (route, role, response.text)
            if role not in OPENS_MONEY:
                assert planted_in(response.text) == set(), label
                assert _shown(client, world, entry_id) == before, label
            if role not in ACTS_ON_ANSWERS:
                assert response.status_code == 403, label
                assert response.json()["error"]["code"] == "ROLE_NOT_PERMITTED", label
            elif role == ARCHITECT and is_confirm:
                assert response.status_code == 200, label
                reason = (
                    # Confirmed by the change that is on it: nothing was left
                    # to ask of this person.
                    "already_confirmed" if entry_id == world.cited_answer else "proof_is_closed"
                )
                assert response.json() == {
                    "confirmed": [],
                    "left_out": [{"id": entry_id, "reason": reason}],
                }, label
            elif role == ARCHITECT:
                assert response.status_code == 403, label
                error = response.json()["error"]
                assert (error["code"], error["message"], error["details"]) == (
                    "ANSWER_RESTRICTED",
                    "This answer was written from papers your role cannot open, so your role "
                    "cannot decide on it.",
                    {"restricted_to": "money_papers", "papers": names},
                ), label
            elif was_taken:
                # The first of the three took it, so there is none to take.
                assert response.status_code == 409, label
                assert response.json()["error"]["code"] == "COMPLIANCE_ANSWER_NOT_OFFERED", label
            else:
                assert response.status_code == 200, label
                was_taken = route[1].endswith("/take-tenderos-answer")


# --- no way round -----------------------------------------------------------


def test_every_route_that_serves_an_answer_is_on_one_of_the_two_lists():
    serving = set(_routes_serving(frozenset({"answer_closed"})))
    assert serving == READ_ROUTES | ACT_ROUTES, (
        "a route serves a compliance answer and nothing here calls it"
    )


def test_no_route_that_serves_an_answer_stores_its_reply():
    """A stored reply goes back to its sender for 24 hours, also when their
    role changed since, or when the paper's kind did."""
    assert set(_routes_serving(frozenset({"answer_closed"}))) & set(keyed_routes()) == set()
