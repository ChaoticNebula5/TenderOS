"""PR 53 (decision 0149): document text is served by the caller's role, on
every response that carries it.

The rule (tenderos_api.redaction.DOCUMENT_RULES) is tested where it is
written (tests/unit/test_document_kinds.py). This file tests that every
response obeys it, by looking for the text itself: the world
(need_to_know_world.py) puts a marker in each kind of need-to-know text, and
the tests search each response's whole body for it, as every role.

- The walk calls every B5a response as every role: the requirements list,
  the single requirement, PATCH, merge, split, the roles list, the
  submission items' list and PATCH (places only) and both traces. Asking for
  a requirement to be checked again answers with an operation, and is walked
  beside the writes to show it carries no document text for anyone.
    - the workbook's text and both pricing notes: the four pricing roles;
    - a resume's experience: all seven roles;
    - its contact details (two addresses, a phone number written two ways):
      the four personal-details roles, and "[contact hidden]" for the rest;
    - the employee's city: all seven (user, 2026-12-04: a city is not
      masked).
  The role sets are written out by hand, as the read matrix writes its own.
- The sweep calls every row of READ_MATRIX as every role it allows over the
  same world, so a read outside B5a cannot carry that text either.
- The OpenAPI check: a route whose response reaches a schema with
  `text_withheld` must be on the walk's list, so a route that embeds a
  citation later fails until it is walked.
- The idempotency check: none of those routes takes an Idempotency-Key. A
  stored reply is replayed for 24 hours. PR 53b made it the sender's own, so
  it no longer reaches another member; it would still reach the same user
  after their role changed, which is why the check stays.
"""

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from keyed_routes import keyed_routes
from need_to_know_world import (
    CITY,
    CONTACT_DETAILS,
    EXPERIENCE_MARKER,
    MASK,
    NOTE_MARKER,
    OTHER_NOTE_MARKER,
    WORKBOOK_FILENAME,
    WORKBOOK_MARKER,
    WORKBOOK_SHEET,
    NeedToKnowWorld,
    add_workbook_requirement,
    build_need_to_know_world,
)
from read_world import ROLES
from requirement_text import wording
from test_read_access_matrix import READ_MATRIX, _routes_serving

# Written by hand, never read from rbac.py.
PRICING = frozenset({"bid_manager", "commercial_reviewer", "approver", "admin"})
PERSONAL = frozenset({"bid_manager", "solution_architect", "talent_reviewer", "admin"})
# review_requirements: the roles that may PATCH, merge, split and ask for a
# check.
AUTHORING = frozenset({"bid_manager", "solution_architect", "proposal_writer", "admin"})

# Every route whose response carries document text, or its place, by role.
WALKED = frozenset(
    {
        ("GET", "/compliance/{compliance_id}/trace"),
        ("GET", "/proposal/claims/{claim_id}/trace"),
        ("GET", "/requirements/{requirement_id}"),
        ("GET", "/tenders/{tender_id}/requirements"),
        ("GET", "/tenders/{tender_id}/roles"),
        ("GET", "/tenders/{tender_id}/submission-items"),
        ("PATCH", "/requirements/{requirement_id}"),
        ("PATCH", "/submission-items/{submission_item_id}"),
        ("POST", "/requirements/merge"),
        ("POST", "/requirements/{requirement_id}/split"),
    }
)

# The ten operations that store their reply under an Idempotency-Key. PR 56
# adds compliance_check and reanalysis_rerun, and a requirement's check joined
# them when it stopped answering with the requirement: each answers with an
# operation (ids, a kind, a status, fixed sentences), the same for every
# caller.
KEYED_OPERATIONS = frozenset(
    {
        "compliance_check",
        "create_tender",
        "create_workflow_run",
        "gate_decision",
        "graph_projection_trigger",
        "knowledge_selection_change",
        "proposal_generation",
        "reanalysis_rerun",
        "requirement_check",
        "resource_selection",
    }
)


def _has(body: str, needle: str) -> bool:
    return needle.lower() in body.lower()


def _check_pricing_text(problems: list[str], label: str, role: str, body: str, markers) -> None:
    """Each pricing marker is in the body exactly for a pricing role."""
    for marker in markers:
        if _has(body, marker) != (role in PRICING):
            problems.append(
                f"{label} as {role}: {marker} "
                f"{'served' if _has(body, marker) else 'missing'}, pricing role: {role in PRICING}"
            )


def _check_resume_text(problems: list[str], label: str, role: str, body: str) -> None:
    if not _has(body, EXPERIENCE_MARKER):
        problems.append(f"{label} as {role}: the resume's experience is missing")
    if not _has(body, CITY):
        problems.append(f"{label} as {role}: the city is missing (it is not a contact detail)")
    for detail in CONTACT_DETAILS:
        if _has(body, detail) != (role in PERSONAL):
            problems.append(
                f"{label} as {role}: {detail!r} "
                f"{'served' if _has(body, detail) else 'missing'}, "
                f"personal-details role: {role in PERSONAL}"
            )
    if _has(body, MASK) != (role not in PERSONAL):
        problems.append(
            f"{label} as {role}: the marker is {'there' if _has(body, MASK) else 'missing'}"
        )


def _check_workbook_citation(
    problems: list[str], label: str, role: str, citation: dict, *, with_text: bool
) -> None:
    """A withheld citation keeps its file and place, and says who can read
    it; the flag is true exactly when the text is null."""
    withheld = role not in PRICING
    expected = {
        "document_filename": WORKBOOK_FILENAME,
        "document_kind": "pricing_workbook",
        "sheet_name": WORKBOOK_SHEET,
        "page_num": None,
        "heading_path": [],
        "text_withheld": withheld,
        "text_restricted_to": "pricing" if withheld else None,
    }
    for key, value in expected.items():
        if citation.get(key) != value:
            problems.append(f"{label} as {role}: {key} is {citation.get(key)!r}, not {value!r}")
    if not with_text:
        if "text" in citation or "contact_details_masked" in citation:
            problems.append(f"{label} as {role}: the list carries a text field")
        return
    if (citation["text"] is None) != citation["text_withheld"]:
        problems.append(f"{label} as {role}: text_withheld disagrees with a null text")
    if citation["contact_details_masked"] is not False:
        problems.append(f"{label} as {role}: a workbook is not masked")


def _check_requirement(
    problems: list[str], label: str, role: str, requirement: dict, world: NeedToKnowWorld
) -> None:
    cited = requirement["citations"]
    if [c["chunk_id"] for c in cited] != requirement["source_chunk_ids"]:
        problems.append(f"{label} as {role}: citations are not in source_chunk_ids' order")
    workbook = [c for c in cited if c["chunk_id"] == world.workbook_chunk_id]
    if len(workbook) != 1:
        problems.append(f"{label} as {role}: the workbook citation is missing")
        return
    _check_workbook_citation(problems, label, role, workbook[0], with_text=True)
    for citation in cited:
        if citation["chunk_id"] == world.rfp_chunk_id and (
            citation["text"] is None or citation["text_withheld"]
        ):
            problems.append(f"{label} as {role}: the RFP's text is every member's")


def _check_trace_evidence(
    problems: list[str], label: str, role: str, evidence: list[dict], world: NeedToKnowWorld
) -> None:
    by_id = {entry["evidence_link_id"]: entry for entry in evidence}
    missing = {world.resume_link_id, world.note_link_id, world.other_note_link_id} - set(by_id)
    if missing:
        problems.append(f"{label} as {role}: evidence missing: {sorted(missing)}")
        return
    resume = by_id[world.resume_link_id]
    if resume["text_withheld"] or resume["text_restricted_to"] is not None:
        problems.append(f"{label} as {role}: a resume's text is served, not withheld")
    if resume["contact_details_masked"] != (role not in PERSONAL):
        problems.append(
            f"{label} as {role}: contact_details_masked is {resume['contact_details_masked']}"
        )
    if resume["document_kind"] != "resume" or resume["page_num"] != 1:
        problems.append(f"{label} as {role}: the resume's kind or page is wrong")
    # A pricing note keeps its existence for every role: the source kind,
    # the file it sits on and its validity. Its text is the pricing roles'.
    for link_id, kind in (
        (world.note_link_id, "pricing_workbook"),
        (world.other_note_link_id, "rfp"),
    ):
        note = by_id[link_id]
        withheld = role not in PRICING
        expected = {
            "source_kind": "document_excerpt",
            "document_kind": kind,
            "validity_status": "valid",
            "text_withheld": withheld,
            "text_restricted_to": "pricing" if withheld else None,
            "contact_details_masked": False,
        }
        for key, value in expected.items():
            if note[key] != value:
                problems.append(f"{label} as {role}: note {key} is {note[key]!r}, not {value!r}")
        if (note["excerpt"] is None) != withheld:
            problems.append(f"{label} as {role}: the note's excerpt disagrees with text_withheld")
        if note["document_filename"] is None:
            problems.append(f"{label} as {role}: a withheld note lost its file name")


def _the_three_writes(
    client: TestClient,
    world: NeedToKnowWorld,
    role: str,
    merge_ids: list[str],
    split_id: str,
    split_text: str,
) -> dict[tuple[str, str], Response]:
    """PATCH (a bare confirm), merge and split, as this role, on
    requirements that cite the workbook: each route's answer. PR 55: the
    split names the wording it splits (split_text)."""
    headers = world.headers[role]
    return {
        ("PATCH", "/requirements/{requirement_id}"): client.patch(
            f"/requirements/{world.requirement_id}", json={}, headers=headers
        ),
        ("POST", "/requirements/merge"): client.post(
            "/requirements/merge",
            json={
                "requirement_ids": merge_ids,
                "merged_text": f"The bidder shall price site supervision (merged, {role}).",
                "category": "commercial",
                "mandatory": True,
            },
            headers=headers,
        ),
        ("POST", "/requirements/{requirement_id}/split"): client.post(
            f"/requirements/{split_id}/split",
            json={
                "expected_text": split_text,
                "new_items": [
                    {"requirement_text": f"Price supervision, part one ({role})."},
                    {"requirement_text": f"Price supervision, part two ({role})."},
                ],
            },
            headers=headers,
        ),
    }


@pytest.mark.asyncio
async def test_every_b5a_response_serves_text_by_the_callers_role(
    client: TestClient, register_actor, add_member_with_role
):
    world = await build_need_to_know_world(client, register_actor, add_member_with_role)
    tender_id = world.read.tender_id
    problems: list[str] = []
    called: set[tuple[str, str]] = set()

    for role in ROLES:
        headers = world.headers[role]

        # The list: places, and no text for anyone.
        called.add(("GET", "/tenders/{tender_id}/requirements"))
        response = client.get(f"/tenders/{tender_id}/requirements", headers=headers)
        assert response.status_code == 200, response.text
        if _has(response.text, WORKBOOK_MARKER):
            problems.append(f"list as {role}: the list carries source text")
        (listed,) = [r for r in response.json() if r["id"] == world.requirement_id]
        (place,) = [c for c in listed["citations"] if c["chunk_id"] == world.workbook_chunk_id]
        _check_workbook_citation(problems, "list", role, place, with_text=False)
        if [c["chunk_id"] for c in listed["citations"]] != [
            world.workbook_chunk_id,
            world.rfp_chunk_id,
        ]:
            problems.append(f"list as {role}: the primary citation is not first")

        # The single requirement.
        called.add(("GET", "/requirements/{requirement_id}"))
        response = client.get(f"/requirements/{world.requirement_id}", headers=headers)
        assert response.status_code == 200, response.text
        _check_pricing_text(problems, "single", role, response.text, [WORKBOOK_MARKER])
        _check_requirement(problems, "single", role, response.json(), world)

        # Asking for a check: an operation, with no document text for anyone,
        # a pricing role included. Its reply is stored under the key.
        asked = client.post(
            f"/requirements/{world.requirement_id}/verify",
            headers={**headers, "Idempotency-Key": f"check-{role}"},
        )
        assert asked.status_code == (202 if role in AUTHORING else 403), asked.text
        if _has(asked.text, WORKBOOK_MARKER) or "citations" in asked.json():
            problems.append(f"asking for a check as {role}: the answer carries document text")

        # The three writes. A role that may edit a requirement does not for
        # that reason read the workbook it cites.
        merge_ids = [await add_workbook_requirement(world, f"M-{role}-{n}") for n in (1, 2)]
        split_id = await add_workbook_requirement(world, f"S-{role}")
        writes = _the_three_writes(
            client, world, role, merge_ids, split_id, await wording(split_id)
        )
        for key, response in writes.items():
            called.add(key)
            label = f"{key[0]} {key[1]}"
            if role not in AUTHORING:
                assert response.status_code == 403, f"{label} as {role}: {response.text}"
                continue
            assert response.status_code == 200, f"{label} as {role}: {response.text}"
            _check_pricing_text(problems, label, role, response.text, [WORKBOOK_MARKER])
            body = response.json()
            for requirement in body if isinstance(body, list) else [body]:
                (cited,) = [
                    c for c in requirement["citations"] if c["chunk_id"] == world.workbook_chunk_id
                ]
                _check_workbook_citation(problems, label, role, cited, with_text=True)

        # The roles list: the role read from the workbook.
        called.add(("GET", "/tenders/{tender_id}/roles"))
        response = client.get(f"/tenders/{tender_id}/roles", headers=headers)
        assert response.status_code == 200, response.text
        _check_pricing_text(problems, "roles", role, response.text, [WORKBOOK_MARKER])
        sources = {r["id"]: r["source"] for r in response.json()}
        _check_workbook_citation(
            problems, "roles", role, sources[world.workbook_role_id], with_text=True
        )
        if sources[world.read.role_id] is not None:
            problems.append(f"roles as {role}: a role with no source chunk has a source")

        # The submission items, listed and changed: places, and no text for
        # anyone. A role that may tick an item still learns from its place
        # that it may not read the workbook.
        called.add(("GET", "/tenders/{tender_id}/submission-items"))
        response = client.get(f"/tenders/{tender_id}/submission-items", headers=headers)
        assert response.status_code == 200, response.text
        items = {i["id"]: i for i in response.json()}
        answers = [("items", response.text, items[world.workbook_item_id])]
        called.add(("PATCH", "/submission-items/{submission_item_id}"))
        response = client.patch(
            f"/submission-items/{world.workbook_item_id}",
            json={"status": "needs_review"},
            headers=headers,
        )
        if role in AUTHORING:
            assert response.status_code == 200, response.text
            answers.append(("item PATCH", response.text, response.json()))
        else:
            assert response.status_code == 403, response.text
        for label, text, item in answers:
            if _has(text, WORKBOOK_MARKER):
                problems.append(f"{label} as {role}: carries source text")
            _check_workbook_citation(problems, label, role, item["location"], with_text=False)

        # Both traces: the resume's excerpt and the two pricing notes. The
        # compliance trace serves them in each of its two lists.
        for key, path, groups in (
            (
                ("GET", "/compliance/{compliance_id}/trace"),
                f"/compliance/{world.read.compliance_id}/trace",
                (("evidence",), ("automated_evidence",)),
            ),
            (
                ("GET", "/proposal/claims/{claim_id}/trace"),
                f"/proposal/claims/{world.read.claim_id}/trace",
                (("evidence", "currently_in_scope_evidence"),),
            ),
        ):
            called.add(key)
            label = f"{key[0]} {key[1]}"
            response = client.get(path, headers=headers)
            assert response.status_code == 200, response.text
            _check_pricing_text(
                problems, label, role, response.text, [NOTE_MARKER, OTHER_NOTE_MARKER]
            )
            _check_resume_text(problems, label, role, response.text)
            for lists in groups:
                evidence = [entry for name in lists for entry in response.json()[name]]
                _check_trace_evidence(
                    problems, f"{label} {' and '.join(lists)}", role, evidence, world
                )

    assert called == WALKED, "the walk and its list of routes disagree"
    assert problems == [], f"{len(problems)} problems:\n" + "\n".join(problems)


@pytest.mark.asyncio
async def test_no_other_read_serves_need_to_know_text_to_a_role_without_it(
    client: TestClient, register_actor, add_member_with_role
):
    """Every row of the read matrix, as every role it allows, over the same
    world: a pricing marker only for a pricing role, a contact detail only
    for a personal-details role. So a read outside B5a (the graph, the
    history, a gate's payload, the knowledge library) cannot carry the text
    either, today or when one is added to the matrix."""
    world = await build_need_to_know_world(client, register_actor, add_member_with_role)
    problems: list[str] = []
    answered = 0
    for read in READ_MATRIX:
        path = read.path(world.read)
        params = read.params(world.read) if read.params else None
        body = read.body(world.read) if read.body else None
        for role in ROLES:
            if role not in read.allowed:
                continue
            response = client.request(
                read.method, path, params=params, json=body, headers=world.headers[role]
            )
            label = f"{read.method} {read.template}"
            assert response.status_code == 200, f"{label} as {role}: {response.text[:200]}"
            answered += 1
            if role not in PRICING:
                for marker in (WORKBOOK_MARKER, NOTE_MARKER, OTHER_NOTE_MARKER):
                    if _has(response.text, marker):
                        problems.append(f"{label} as {role}: serves {marker}")
            if role not in PERSONAL:
                for detail in CONTACT_DETAILS:
                    if _has(response.text, detail):
                        problems.append(f"{label} as {role}: serves {detail!r}")
    assert answered > len(READ_MATRIX), "the sweep called almost nothing"
    assert problems == [], f"{len(problems)} problems:\n" + "\n".join(problems)


def test_every_route_that_serves_cited_text_is_on_the_walk():
    serving = set(_routes_serving(frozenset({"text_withheld"})))
    assert serving - WALKED == set(), (
        "a route's response carries a citation and the walk does not call it: "
        "add it to WALKED and to the walk"
    )
    assert WALKED - serving == set(), "WALKED names a route that serves no citation"


def test_no_route_that_serves_text_by_role_takes_an_idempotency_key():
    """A stored reply is replayed for 24 hours. Since PR 53b it goes back
    only to the user who sent the request (their id is in the request hash),
    so one member no longer gets another's reply. The guard stays for what
    that leaves open: the same user, after their role changes inside those
    24 hours, would be sent the reply stored under their old role, with text
    their new role may not read. So a reply that differs by the caller's
    role must still never be stored. The routes are read from the route
    table (keyed_routes.py)."""
    keyed = keyed_routes()
    assert set(keyed.values()) == KEYED_OPERATIONS, "the walk of keyed routes found a wrong set"
    by_role = set(_routes_serving(frozenset({"text_withheld"})))
    assert by_role & set(keyed) == set(), (
        "a route whose reply carries text by the caller's role stores that reply"
    )
