"""Route-level coverage for compliance.py (G7) - 5 routes, zero HTTP-level
coverage anywhere before this file. The two writes (PATCH and approve)
share approve_compliance, a 4-role set (bid_manager/architect/approver/
admin) that is a domain-specific reviewer judgment. The three reads are
every member's: the list and the single entry on view_bid since PR 47
(item 66, decision 0142; they were on approve_compliance until then), and
`GET /compliance/{id}/trace` on view_compliance_trace - see
test_trace_compliance_is_accessible_to_a_role_outside_approve_compliance
below. Who reads every route is pinned in one place,
test_read_access_matrix.py.

Fixture setup goes through real service/repository calls, not a live
extraction pipeline - a requirement needs a real document_chunk (a real
FK, not nullable), built directly the same way test_readiness_service.py's
own _chunk/_requirement helpers already do.
"""

import io
import uuid

import docx
import pytest
from fastapi.testclient import TestClient
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio


async def _chunk(document_id: str) -> str:
    async with UnitOfWork() as uow:
        chunk = await uow.documents.create_chunk(
            document_id=uuid.UUID(document_id),
            chunk_index=0,
            chunk_text="Bidders must hold a valid tax clearance certificate.",
            normalized_text="bidders must hold a valid tax clearance certificate.",
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()
        return str(chunk.id)


async def _requirement_and_compliance_entry(
    tender_id: str, document_id: str, status: str = "not_reviewed"
) -> tuple[str, str]:
    chunk_id = await _chunk(document_id)
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=uuid.UUID(tender_id),
            display_code=f"REQ-{uuid.uuid4().hex[:6]}",
            requirement_text="Bidders must hold a valid tax clearance certificate.",
            normalized_text="bidders must hold a valid tax clearance certificate.",
            category="eligibility",
            mandatory=True,
            source_chunk_id=uuid.UUID(chunk_id),
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement.id, status=status
        )
        await uow.commit()
        return str(requirement.id), str(entry.id)


async def _make_tender_with_document(
    client: TestClient, headers: dict, org_id: str
) -> tuple[str, str]:
    """A tender plus a real Document row (via the real upload route) -
    requirements need a real source_chunk_id, which needs a real document
    to attach to. No parsing/worker involved - the chunk itself is built
    directly by the test helpers above."""
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Compliance Route Test Bid"},
        headers=headers,
    ).json()
    document = docx.Document()
    document.add_paragraph("Placeholder RFP content.")
    buf = io.BytesIO()
    document.save(buf)
    upload = client.post(
        f"/tenders/{tender['id']}/documents",
        files={
            "file": (
                "rfp.docx",
                buf.getvalue(),
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            )
        },
        headers=headers,
    )
    return tender["id"], upload.json()["id"]


async def test_list_compliance_returns_the_real_entry(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(tender_id, document_id)

    response = client.get(f"/tenders/{tender_id}/compliance", headers=headers)

    assert response.status_code == 200, response.text
    assert entry_id in [e["id"] for e in response.json()]


async def test_get_compliance_returns_the_real_entry(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(tender_id, document_id)

    response = client.get(f"/compliance/{entry_id}", headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["id"] == entry_id
    assert response.json()["human_approved"] is False


async def test_get_compliance_404s_for_an_unknown_id(client: TestClient, register_actor):
    headers, _, _org_id = register_actor()

    response = client.get(f"/compliance/{uuid.uuid4()}", headers=headers)

    assert response.status_code == 404, response.text


async def test_patch_compliance_overrides_status_and_sets_human_approved(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(
        tender_id, document_id, status="evidence_unavailable"
    )

    response = client.patch(
        f"/compliance/{entry_id}",
        json={"status": "fully_compliant", "reasoning_summary": "Confirmed via phone call."},
        headers=headers,
    )

    assert response.status_code == 200, response.text
    assert response.json()["status"] == "fully_compliant"
    assert response.json()["human_approved"] is True


async def test_an_overridden_entry_says_whose_decision_it_is_and_what_the_analysis_said(
    client: TestClient, register_actor
):
    # Plan item 121: the screen reads decided_by and automated_status to
    # mark a reviewer's decision and the analysis's own answer.
    headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(
        tender_id, document_id, status="evidence_unavailable"
    )
    before = client.get(f"/compliance/{entry_id}", headers=headers).json()
    assert (before["decided_by"], before["automated_status"]) == (
        "analysis",
        "evidence_unavailable",
    )

    client.patch(
        f"/compliance/{entry_id}",
        json={"status": "fully_compliant", "reasoning_summary": "Confirmed via phone call."},
        headers=headers,
    )

    for path in (f"/compliance/{entry_id}", f"/compliance/{entry_id}/trace"):
        body = client.get(path, headers=headers).json()
        assert (body["status"], body["decided_by"], body["automated_status"]) == (
            "fully_compliant",
            "reviewer",
            "evidence_unavailable",
        ), path
        assert body["automated_reasoning_summary"] is None, path
    listed = client.get(f"/tenders/{tender_id}/compliance", headers=headers).json()
    assert [(e["decided_by"], e["automated_status"]) for e in listed if e["id"] == entry_id] == [
        ("reviewer", "evidence_unavailable")
    ]


async def test_approve_compliance_sets_human_approved(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(
        tender_id, document_id, status="fully_compliant"
    )

    response = client.post(
        f"/compliance/{entry_id}/approve", json={"status": "fully_compliant"}, headers=headers
    )

    assert response.status_code == 200, response.text
    assert response.json()["human_approved"] is True


async def test_approve_compliance_refuses_a_status_the_screen_no_longer_shows(
    client: TestClient, register_actor
):
    # Plan item 59, PR 19 (Q4): the request names the status the screen
    # showed; the entry has moved on since, so nothing is approved.
    headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(
        tender_id, document_id, status="non_compliant"
    )

    response = client.post(
        f"/compliance/{entry_id}/approve", json={"status": "fully_compliant"}, headers=headers
    )

    assert response.status_code == 409, response.text
    error = response.json()["error"]
    assert error["code"] == "COMPLIANCE_ENTRY_CHANGED"
    assert error["details"] == {"current_status": "non_compliant"}
    entry = client.get(f"/compliance/{entry_id}", headers=headers).json()
    assert entry["human_approved"] is False


async def test_approve_compliance_requires_the_shown_status(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(
        tender_id, document_id, status="fully_compliant"
    )

    response = client.post(f"/compliance/{entry_id}/approve", headers=headers)
    assert response.status_code == 422, response.text
    # A body without the status is refused the same way.
    response = client.post(f"/compliance/{entry_id}/approve", json={}, headers=headers)
    assert response.status_code == 422, response.text

    entry = client.get(f"/compliance/{entry_id}", headers=headers).json()
    assert entry["human_approved"] is False


async def test_trace_compliance_walks_requirement_to_entry(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, headers, org_id)
    req_id, entry_id = await _requirement_and_compliance_entry(tender_id, document_id)

    response = client.get(f"/compliance/{entry_id}/trace", headers=headers)

    assert response.status_code == 200, response.text
    assert response.json()["compliance_entry_id"] == entry_id
    assert response.json()["requirement_id"] == req_id
    assert response.json()["evidence"] == []


async def test_compliance_routes_reject_a_role_outside_approve_compliance(
    client: TestClient, register_actor, add_member_with_role
):
    # approve_compliance's own ACTION_ROLES row is {bid_manager,
    # solution_architect, approver, admin} - commercial_reviewer is a
    # real member but not in that set. PR 47: the commercial reviewer now
    # reads the entry (view_bid), so the refusal is asserted on approving
    # it, the write that stays on approve_compliance; the read is asserted
    # to succeed, so the test still covers both sides of the line.
    admin_headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, admin_headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(tender_id, document_id)

    member_email = f"{uuid.uuid4()}@example.com"
    member_headers, _, _ = register_actor(email=member_email)
    add_member_with_role(admin_headers, org_id, member_email, "commercial_reviewer")

    read = client.get(f"/compliance/{entry_id}", headers=member_headers)
    assert read.status_code == 200, read.text

    response = client.post(
        f"/compliance/{entry_id}/approve",
        json={"status": "not_reviewed"},
        headers=member_headers,
    )

    assert response.status_code == 403, response.text


async def test_trace_compliance_is_accessible_to_a_role_outside_approve_compliance(
    client: TestClient, register_actor, add_member_with_role
):
    # §7 step 10 (B13 plan item e): view_compliance_trace is the new,
    # deliberately wider (7-role) action /trace moved onto - the RBAC
    # target state, not a re-assertion of approve_compliance's old 4-role
    # gate. commercial_reviewer is a real member outside approve_
    # compliance's 4 roles but inside view_compliance_trace's 7 - this
    # is the specific case that shape change exists to unblock (any of
    # the seven roles may be resolving a red-team finding that targets
    # this compliance entry and needs to inspect it).
    admin_headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, admin_headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(tender_id, document_id)

    member_email = f"{uuid.uuid4()}@example.com"
    member_headers, _, _ = register_actor(email=member_email)
    add_member_with_role(admin_headers, org_id, member_email, "commercial_reviewer")

    response = client.get(f"/compliance/{entry_id}/trace", headers=member_headers)

    assert response.status_code == 200, response.text
    assert response.json()["compliance_entry_id"] == entry_id


async def test_trace_compliance_rejects_an_entry_from_another_organization(
    client: TestClient, register_actor
):
    # CodeRabbit review of this block (2 reviews, 27 comments) flagged
    # the four view_* actions (view_workflow/view_gates/
    # view_proposal_trace/view_compliance_trace) as having "no
    # target-organization authorization." True of the route bodies, but
    # incomplete: require_permission("view_compliance_trace")'s own
    # _resolve_organization_id (dependencies.py) resolves
    # compliance_id's REAL owning org and checks membership there before
    # this route ever runs - traced by reading dependencies.py, not
    # previously proven by a real request. The test right above this one
    # proves role BREADTH within one org; this proves org isolation: an
    # Admin of org B (a real, permitted view_compliance_trace role - just
    # in the wrong org) must not reach org A's compliance entry.
    admin_headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, admin_headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(tender_id, document_id)

    other_admin_headers, _, _other_org_id = register_actor()

    response = client.get(f"/compliance/{entry_id}/trace", headers=other_admin_headers)

    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED"


async def test_compliance_list_get_patch_and_approve_reject_a_caller_outside_the_organization(
    client: TestClient, register_actor
):
    # B16 item 3: the other 4 compliance.py routes had zero cross-org
    # coverage - only trace_compliance (above) did. Same shape: a real
    # Admin of a DIFFERENT organization, not a narrower-role-same-org case.
    admin_headers, _, org_id = register_actor()
    tender_id, document_id = await _make_tender_with_document(client, admin_headers, org_id)
    _req_id, entry_id = await _requirement_and_compliance_entry(tender_id, document_id)

    outsider_headers, _, _outsider_org_id = register_actor()

    list_resp = client.get(f"/tenders/{tender_id}/compliance", headers=outsider_headers)
    assert list_resp.status_code == 403, list_resp.text
    assert list_resp.json()["error"]["code"] == "ORG_ACCESS_DENIED"

    get_resp = client.get(f"/compliance/{entry_id}", headers=outsider_headers)
    assert get_resp.status_code == 403, get_resp.text
    assert get_resp.json()["error"]["code"] == "ORG_ACCESS_DENIED"

    patch_resp = client.patch(
        f"/compliance/{entry_id}",
        json={"status": "fully_compliant", "reasoning_summary": "Hijacked"},
        headers=outsider_headers,
    )
    assert patch_resp.status_code == 403, patch_resp.text
    assert patch_resp.json()["error"]["code"] == "ORG_ACCESS_DENIED"

    approve_resp = client.post(f"/compliance/{entry_id}/approve", headers=outsider_headers)
    assert approve_resp.status_code == 403, approve_resp.text
    assert approve_resp.json()["error"]["code"] == "ORG_ACCESS_DENIED"
