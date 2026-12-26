"""Route-level coverage for readiness.py (G11's readiness pair) - 2 routes,
zero HTTP-level coverage anywhere before this file. Two different actions:
view_readiness (7 roles) for GET, generate_readiness (5 roles - Talent
reviewer/Commercial reviewer excluded, per rbac.py) for POST .../generate -
checked against rbac.py directly, not assumed.

evaluate_readiness reaches graph_service.check_freshness (Neo4j) as part
of its own stale-graph blocker check (readiness_service.py:322-329) - it
already catches GraphStaleError itself and turns it into a real blocker,
unlike the redteam.py bug found earlier this step, so no product fix is
needed here. The route tests still need the same session-per-call Neo4j
fix (tests/route/conftest.py's autouse _no_pooling_for_neo4j/_clean_neo4j)
since check_freshness reaches Neo4j regardless of which branch it takes.
"""

import io
import re
import uuid

import pytest
from fastapi.testclient import TestClient
from readiness_facts import record_complete_pass
from sqlalchemy import select
from tenderos_backend.db.models.readiness import ReadinessReport
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

# PR 55: a blocker is served with its code (category, reason), the server's
# words (title, message), its facts and its labels. These are the parts a
# test can write out in full; the people and times are asserted beside them.
_CORE = (
    "category",
    "reason",
    "target_type",
    "target_id",
    "title",
    "message",
    "facts",
    "labels",
    "stored_wording",
)
# "Added on 5 Dec 2026, 14:05 IST." with no name: nobody is recorded.
_ADDED_ON = re.compile(r"Added on \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} IST\.")


def _core(served: dict) -> dict:
    return {key: served[key] for key in _CORE}


async def test_get_readiness_404s_before_any_report_has_been_generated(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Readiness Route Test Bid"},
        headers=headers,
    ).json()

    response = client.get(f"/tenders/{tender['id']}/readiness", headers=headers)

    assert response.status_code == 404, response.text


async def test_generate_readiness_persists_and_returns_a_real_report(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Readiness Route Test Bid 2"},
        headers=headers,
    ).json()

    response = client.post(f"/tenders/{tender['id']}/readiness/generate", headers=headers)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["tender_id"] == tender["id"]
    assert body["ready"] is False
    # A fresh tender has never had a graph projection - blocker category 7
    # (stale_graph_projection) is expected, not a surprise; confirms
    # readiness_service's own GraphStaleError handling actually ran, not
    # just that the route returned 200.
    assert any(b["category"] == "stale_graph_projection" for b in body["blockers"])


async def test_get_readiness_returns_the_generated_report(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Readiness Route Test Bid 3"},
        headers=headers,
    ).json()
    generated = client.post(f"/tenders/{tender['id']}/readiness/generate", headers=headers).json()

    response = client.get(f"/tenders/{tender['id']}/readiness", headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["id"] == generated["id"]


async def test_generate_readiness_rejects_a_role_outside_generate_readiness(
    client: TestClient, register_actor, add_member_with_role
):
    # generate_readiness's own ACTION_ROLES row is {bid_manager,
    # solution_architect, proposal_writer, approver, admin} -
    # talent_reviewer is a real member (and IS in view_readiness's wider
    # 7-role set) but not in this narrower one.
    admin_headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Readiness Route Test Bid 4"},
        headers=admin_headers,
    ).json()

    member_email = f"{uuid.uuid4()}@example.com"
    member_headers, _, _ = register_actor(email=member_email)
    add_member_with_role(admin_headers, org_id, member_email, "talent_reviewer")

    generate_response = client.post(
        f"/tenders/{tender['id']}/readiness/generate", headers=member_headers
    )
    assert generate_response.status_code == 403, generate_response.text

    # Same role IS allowed to view - confirms the two actions are genuinely
    # different gates, not both narrow or both wide by accident.
    view_response = client.get(f"/tenders/{tender['id']}/readiness", headers=member_headers)
    assert view_response.status_code == 404, (
        view_response.text
    )  # allowed through RBAC, no report yet


async def test_readiness_routes_reject_a_caller_outside_the_organization(
    client: TestClient, register_actor
):
    admin_headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Readiness Route Test Bid 5"},
        headers=admin_headers,
    ).json()
    client.post(f"/tenders/{tender['id']}/readiness/generate", headers=admin_headers)

    outsider_headers, _, _ = register_actor()

    generate_response = client.post(
        f"/tenders/{tender['id']}/readiness/generate", headers=outsider_headers
    )
    assert generate_response.status_code == 403, generate_response.text
    assert generate_response.json()["error"]["code"] == "ORG_ACCESS_DENIED"

    view_response = client.get(f"/tenders/{tender['id']}/readiness", headers=outsider_headers)
    assert view_response.status_code == 403, view_response.text
    assert view_response.json()["error"]["code"] == "ORG_ACCESS_DENIED"


async def test_generate_readiness_returns_a_removed_selected_employee_blocker(
    client: TestClient, register_actor
):
    """Plan item 86, through the route: archiving the selected employee in
    the talent library bumps the bid, the next report carries the new
    blocker, and the response schema accepts its category (it answered 500
    on the fake stack before the schema's Literal listed it)."""
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Readiness Removed Employee Bid"},
        headers=headers,
    ).json()
    async with UnitOfWork() as uow:
        item, _ = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(org_id),
            name="Removed Lead",
            content_fingerprint=uuid.uuid4().hex,
            title="Removed Lead",
        )
        role = await uow.talent.create_role_requirement(
            tender_id=uuid.UUID(tender["id"]),
            role_name="Site Lead",
            content_fingerprint=uuid.uuid4().hex,
        )
        match = await uow.talent.create_role_match(role.id, item.id)
        await uow.talent.update_role_match(match.id, human_selected=True)
        await uow.commit()
    before = client.post(f"/tenders/{tender['id']}/readiness/generate", headers=headers).json()

    archived = client.patch(f"/knowledge/{item.id}", json={"status": "archived"}, headers=headers)
    after = client.post(f"/tenders/{tender['id']}/readiness/generate", headers=headers)

    assert archived.status_code == 200, archived.text
    assert after.status_code == 200, after.text
    body = after.json()
    assert body["tender_state_version"] == before["tender_state_version"] + 1
    assert [_core(b) for b in body["blockers"] if b["category"] == "selected_employee_removed"] == [
        {
            "category": "selected_employee_removed",
            "reason": None,
            "target_type": "role_match",
            "target_id": str(match.id),
            "title": "Selected person left the roster",
            "message": (
                "Removed Lead, selected for 'Site Lead', has left the roster. Select someone else."
            ),
            "facts": {"employee_item_id": str(item.id)},
            "labels": {"role_name": "Site Lead", "person_name": "Removed Lead"},
            "stored_wording": False,
        }
    ]
    assert body["counts"]["selected_employees_removed"] == 1


def _upload(client: TestClient, path: str, headers: dict, content: str) -> str:
    response = client.post(
        path,
        files={
            "file": (
                "tax.pdf",
                io.BytesIO(f"%PDF-1.7\n{content}\n%%EOF\n".encode()),
                "application/pdf",
            )
        },
        headers=headers,
    )
    assert response.status_code == 202, response.text
    return response.json()["id"]


async def test_a_replaced_required_document_blocks_until_its_file_is_chosen_again(
    client: TestClient, register_actor
):
    """Through the real routes: a required document is matched to a file, the
    file is replaced, and readiness blocks on it on both routes, in the
    words a person reads and as one a waiver may pass. Choosing the file
    again, and taking it off to hand in on paper, both clear it."""
    headers, _, org_id = register_actor()
    tender_id = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Replaced form bid"}, headers=headers
    ).json()["id"]
    async with UnitOfWork() as uow:
        item = await uow.requirements.create_submission_item(
            uuid.UUID(tender_id), "Tax clearance certificate", True, uuid.uuid4().hex
        )
        await uow.commit()

    def choose(**body: object) -> None:
        response = client.patch(f"/submission-items/{item.id}", json=body, headers=headers)
        assert response.status_code == 200, response.text

    def served(report: dict) -> list[dict]:
        return [b for b in report["blockers"] if b["target_id"] == str(item.id)]

    def generate() -> dict:
        response = client.post(f"/tenders/{tender_id}/readiness/generate", headers=headers)
        assert response.status_code == 200, response.text
        return response.json()

    first = _upload(client, f"/tenders/{tender_id}/documents", headers, "one")
    choose(status="present", matched_document_id=first)
    assert served(generate()) == []
    second = _upload(client, f"/documents/{first}/replacement", headers, "two")

    generated = generate()
    shown = client.get(f"/tenders/{tender_id}/readiness", headers=headers).json()
    for body in (generated, shown):
        (blocker,) = served(body)
        assert _core(blocker) == {
            "category": "submission_item_needs_review",
            "reason": "replaced",
            "target_type": "submission_item",
            "target_id": str(item.id),
            "title": "Required submission document needs another look",
            "message": "The file chosen for 'Tax clearance certificate' has a newer version. "
            "Choose its file again.",
            "facts": {},
            "labels": {"item_name": "Tax clearance certificate"},
            "stored_wording": False,
        }
        assert blocker["waivable"] is True
        assert blocker["decided_line"] is None
        assert body["ready"] is False
        assert body["counts"]["submission_items_need_review"] == 1
        assert body["counts"]["missing_submission_artefacts"] == 0

    choose(status="present", matched_document_id=second)
    assert served(generate()) == []
    choose(status="needs_review")
    assert [b["reason"] for b in served(generate())] == ["marked"]
    choose(status="present", matched_document_id=None)
    cleared = generate()
    assert served(cleared) == []
    assert cleared["counts"]["submission_items_need_review"] == 0


async def test_a_report_stored_before_the_newest_count_still_opens(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Old report bid"}, headers=headers
    ).json()["id"]
    report = client.post(f"/tenders/{tender_id}/readiness/generate", headers=headers).json()
    async with UnitOfWork() as uow:
        stored = await uow.readiness.get(uuid.UUID(report["id"]))
        assert stored is not None
        stored.counts = {
            key: value
            for key, value in stored.counts.items()
            if key != "submission_items_need_review"
        }
        await uow.commit()

    shown = client.get(f"/tenders/{tender_id}/readiness", headers=headers)

    assert shown.status_code == 200, shown.text
    assert shown.json()["id"] == report["id"]
    # Never counted, which is not the same as none.
    assert shown.json()["counts"]["submission_items_need_review"] is None


async def test_final_check_current_is_the_bids_now_and_not_the_reports(
    client: TestClient, register_actor
):
    """A complete final check, then the due date moves to another day, then
    another check. The answer follows the bid each time. No report is
    generated in between, and the one stored does not change."""
    headers, _, org_id = register_actor()
    tender_id = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Final check bid", "submission_due_at": "2027-03-31T15:00:00+05:30"},
        headers=headers,
    ).json()["id"]

    def shown() -> dict:
        response = client.get(f"/tenders/{tender_id}/readiness", headers=headers)
        assert response.status_code == 200, response.text
        return response.json()

    async def rows() -> list[tuple]:
        async with UnitOfWork() as uow:
            result = await uow.session.execute(
                select(ReadinessReport).where(ReadinessReport.tender_id == uuid.UUID(tender_id))
            )
            return [
                (r.id, r.content_hash, r.generation, r.counts, r.blockers, r.ready)
                for r in result.scalars()
            ]

    path = f"/tenders/{tender_id}/readiness/generate"
    assert client.post(path, headers=headers).json()["final_check_current"] is False

    # A critical finding is open: a current check is not a clean one.
    async with UnitOfWork() as uow:
        await uow.redteam.create_finding(
            tender_id=uuid.UUID(tender_id),
            target_type="requirement",
            target_id=None,
            finding_category="missed_mandatory_requirement",
            severity="critical",
            finding_text="Test finding.",
            violated_condition="test",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
    await record_complete_pass(uuid.UUID(tender_id))
    generated = client.post(path, headers=headers).json()
    assert generated["final_check_current"] is True
    assert generated["ready"] is False
    stored = await rows()
    assert "final_check_current" not in str(stored)

    moved = client.patch(
        f"/tenders/{tender_id}",
        json={"submission_due_at": "2027-04-02T15:00:00+05:30"},
        headers=headers,
    )
    assert moved.status_code == 200, moved.text
    assert shown() == {**generated, "final_check_current": False}

    await record_complete_pass(uuid.UUID(tender_id))
    assert shown() == generated
    assert await rows() == stored


async def test_readiness_routes_return_a_document_not_parsed_blocker(
    client: TestClient, register_actor
):
    """Plan item 99, through both routes: a tender document whose parse
    failed reaches the response as a document_not_parsed blocker, and the
    response schema accepts its category and the new count (a category
    missing from the schema's Literal answered 500 on the fake stack in
    PR 7)."""
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Readiness Document Bid"}, headers=headers
    ).json()
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="pricing_workbook",
            filename="pricing.xlsx",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/vnd.ms-excel",
            file_size_bytes=10,
            tender_id=uuid.UUID(tender["id"]),
        )
        await uow.documents.update_parse_status(document.id, "failed")
        await uow.commit()

    generated = client.post(f"/tenders/{tender['id']}/readiness/generate", headers=headers)
    shown = client.get(f"/tenders/{tender['id']}/readiness", headers=headers)

    for response in (generated, shown):
        assert response.status_code == 200, response.text
        body = response.json()
        served = [b for b in body["blockers"] if b["category"] == "document_not_parsed"]
        assert [_core(b) for b in served] == [
            {
                "category": "document_not_parsed",
                "reason": "failed",
                "target_type": "document",
                "target_id": str(document.id),
                "title": "Document not read",
                # No ingestion run recorded a failure code for this row, so
                # the sentence gives the general next step.
                "message": "'pricing.xlsx' could not be read. Process the document again.",
                "facts": {"failure_code": None, "parse_status": "failed"},
                "labels": {"file_name": "pricing.xlsx"},
                "stored_wording": False,
            }
        ]
        # Nobody is recorded as having added this row (the test wrote it
        # directly), so the line gives the time alone and no name.
        assert served[0]["added_by"] is None and served[0]["added_by_name"] is None
        assert _ADDED_ON.fullmatch(served[0]["added_line"]), served[0]["added_line"]
        assert served[0]["decided_line"] is None
        assert body["counts"]["documents_not_parsed"] == 1


async def test_readiness_routes_return_a_document_not_extracted_blocker(
    client: TestClient, register_actor
):
    """Plan item 104, through both routes: a parsed amendment whose text no
    extraction has read reaches the response as a document_not_extracted
    blocker, and the response schema accepts its category and the new count
    (a category missing from the schema's Literal answers 500, as PR 7
    found)."""
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Readiness Extraction Bid"},
        headers=headers,
    ).json()
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="amendment",
            filename="amendment_2.pdf",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/pdf",
            file_size_bytes=10,
            tender_id=uuid.UUID(tender["id"]),
        )
        await uow.documents.update_parse_status(document.id, "parsed")
        await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text="Clause 5 is withdrawn.",
            normalized_text="clause 5 is withdrawn.",
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()

    generated = client.post(f"/tenders/{tender['id']}/readiness/generate", headers=headers)
    shown = client.get(f"/tenders/{tender['id']}/readiness", headers=headers)

    for response in (generated, shown):
        assert response.status_code == 200, response.text
        body = response.json()
        served = [b for b in body["blockers"] if b["category"] == "document_not_extracted"]
        assert [_core(b) for b in served] == [
            {
                "category": "document_not_extracted",
                "reason": "not_read",
                "target_type": "document",
                "target_id": str(document.id),
                "title": "Requirements not taken from a document",
                "message": "Requirements have not been taken from 'amendment_2.pdf'. Start a "
                "new run on the Upload page to take them. If a run is still open, first cancel "
                "it there or request changes at its review. Then review the requirements it "
                "changes.",
                "facts": {"amendment": True, "parts_total": None, "parts_unread": None},
                "labels": {"file_name": "amendment_2.pdf"},
                "stored_wording": False,
            }
        ]
        assert body["counts"]["documents_not_extracted"] == 1
