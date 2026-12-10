"""Route-level coverage for redteam.py (G11's 2 documented findings routes,
plus the undocumented-in-Part-G but real POST .../redteam/run - see
KNOWN_LIMITATIONS.md's own entry on that doc gap) - 3 routes, zero
HTTP-level coverage anywhere before this file. All three are open to all
7 roles: the two writes on resolve_redteam_finding, and the findings list
on view_bid since PR 47 (item 66, decision 0142), a read action with the
same 7 roles. Since every organization member role has access, there's no narrower-role
rejection test to write here (unlike compliance.py/talent.py/commercial.py);
the real-member-vs-non-member distinction is tested instead, matching
test_graph_routes.py's own pattern for the other all-7-role actions.

Phase 4: trigger_red_team no longer runs the red team (or calls the LLM)
inside the request. It records a redteam_run async operation and returns
202; the worker runs it. So no LLM client is patched here any more; the
run itself is covered by tests/integration/test_async_operations.py and
the operation routes by tests/integration/test_operations_api.py.
"""

import uuid

import pytest
from drafting_answers import narrative_draft
from fastapi.testclient import TestClient
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import proposal_service

pytestmark = pytest.mark.asyncio


async def _seed_finding(tender_id: str) -> str:
    async with UnitOfWork() as uow:
        finding = await uow.redteam.create_finding(
            tender_id=uuid.UUID(tender_id),
            target_type="proposal_claim",
            target_id=None,
            finding_category="unsupported_claim",
            severity="major",
            finding_text="Claim asserts a certification with no cited evidence.",
            violated_condition="claim.grounding_status == 'unsupported'",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return str(finding.id)


async def test_trigger_red_team_queues_an_operation_and_returns_202(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Redteam Route Test Bid"}, headers=headers
    ).json()

    response = client.post(f"/tenders/{tender['id']}/redteam/run", headers=headers)

    assert response.status_code == 202, response.text
    body = response.json()
    assert body["status"] == "queued"
    assert body["kind"] == "redteam_run"
    assert body["tender_id"] == tender["id"]
    uuid.UUID(body["operation_id"])


async def test_list_redteam_findings_returns_the_real_finding(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Redteam Route Test Bid 2"},
        headers=headers,
    ).json()
    finding_id = await _seed_finding(tender["id"])

    response = client.get(f"/tenders/{tender['id']}/redteam-findings", headers=headers)

    assert response.status_code == 200, response.text
    assert finding_id in [f["id"] for f in response.json()]


async def test_resolve_redteam_finding_sets_resolved_and_note(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Redteam Route Test Bid 3"},
        headers=headers,
    ).json()
    finding_id = await _seed_finding(tender["id"])

    response = client.post(
        f"/redteam-findings/{finding_id}/resolve",
        json={"resolution_note": "Evidence added and re-verified."},
        headers=headers,
    )

    assert response.status_code == 200, response.text
    assert response.json()["resolved"] is True
    assert response.json()["resolution_note"] == "Evidence added and re-verified."


_SECTION = "Technical Approach"
_ONE = "We run the platform on the buyer's cloud."
_TWO = "Failover is active-active across two regions."


async def _drafted(tender_id: str, *texts: str) -> dict[str, uuid.UUID]:
    """Persists the section as drafted (in place while it is a draft) and
    returns the section row's claim ids by text."""
    section = await proposal_service.persist_section_and_claims(
        uuid.UUID(tender_id), _SECTION, narrative_draft(*texts), [], {}
    )
    async with UnitOfWork() as uow:
        claims = await uow.proposal.list_proposal_claims_for_section(section.id)
    return {c.claim_text: c.id for c in claims}


async def _finding_on(tender_id: str, claim_id: uuid.UUID) -> str:
    async with UnitOfWork() as uow:
        finding = await uow.redteam.create_finding(
            content_fingerprint=uuid.uuid4().hex,
            finding_category="unsupported_claim",
            finding_text="Factual claim has grounding_status='unsupported'.",
            severity="critical",
            target_id=claim_id,
            target_type="proposal_claim",
            tender_id=uuid.UUID(tender_id),
            violated_condition=f"proposal_claim_id={claim_id}; grounding_status=unsupported",
        )
        await uow.commit()
        return str(finding.id)


def _claim_of(client: TestClient, headers: dict, tender_id: str, finding_id: str) -> dict | None:
    listed = client.get(f"/tenders/{tender_id}/redteam-findings", headers=headers)
    assert listed.status_code == 200, listed.text
    return next(f for f in listed.json() if f["id"] == finding_id)["claim"]


async def test_a_claim_finding_carries_its_claim_place(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Redteam Claim Place"}, headers=headers
    ).json()
    claims = await _drafted(tender["id"], _ONE, _TWO)
    finding_id = await _finding_on(tender["id"], claims[_TWO])
    unplaced_id = await _seed_finding(tender["id"])

    claim = _claim_of(client, headers, tender["id"], finding_id)
    assert claim is not None
    section_id = claim.pop("section_id")
    assert claim == {
        "claim_id": str(claims[_TWO]),
        "section_name": _SECTION,
        "section_version": 1,
        "span_start": len(_ONE) + 1,
        "span_end": len(_ONE) + 1 + len(_TWO),
        "position_status": "located",
        "retired": False,
        "current": True,
    }
    uuid.UUID(section_id)
    # A finding on no claim row carries none.
    assert _claim_of(client, headers, tender["id"], unplaced_id) is None

    # The resolve route answers with the same place.
    resolved = client.post(
        f"/redteam-findings/{finding_id}/resolve",
        json={"resolution_note": "Rewritten."},
        headers=headers,
    )
    assert resolved.status_code == 200, resolved.text
    assert resolved.json()["claim"]["claim_id"] == str(claims[_TWO])


async def test_a_finding_on_an_old_version_claim_says_not_current(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Redteam Old Version"}, headers=headers
    ).json()
    old = await _drafted(tender["id"], _ONE)
    finding_id = await _finding_on(tender["id"], old[_ONE])
    sections = client.get(f"/tenders/{tender['id']}/proposal/sections", headers=headers).json()
    edited = client.patch(
        f"/proposal/sections/{sections[0]['id']}", json={"content": _ONE}, headers=headers
    )
    assert edited.status_code == 200, edited.text
    await _drafted(tender["id"], _TWO)  # after the edit: version 2

    claim = _claim_of(client, headers, tender["id"], finding_id)
    assert claim is not None
    assert (claim["section_version"], claim["retired"], claim["current"]) == (1, False, False)
    assert (claim["span_start"], claim["position_status"]) == (0, "located")


async def test_a_finding_on_a_retired_claim_says_retired_with_no_span(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Redteam Retired"}, headers=headers
    ).json()
    claims = await _drafted(tender["id"], _ONE, _TWO)
    finding_id = await _finding_on(tender["id"], claims[_TWO])
    await _drafted(tender["id"], _ONE)  # in place: _TWO retired

    claim = _claim_of(client, headers, tender["id"], finding_id)
    assert claim is not None
    assert (claim["retired"], claim["current"]) == (True, False)
    assert (claim["span_start"], claim["span_end"]) == (None, None)
    assert claim["position_status"] == "located", "what it was when it was retired"


async def test_resolve_redteam_finding_404s_for_an_unknown_id(client: TestClient, register_actor):
    headers, _, _org_id = register_actor()

    response = client.post(f"/redteam-findings/{uuid.uuid4()}/resolve", json={}, headers=headers)

    assert response.status_code == 404, response.text


async def test_redteam_routes_reject_a_non_member(client: TestClient, register_actor):
    # resolve_redteam_finding and view_bid are granted to all 7
    # organizational roles - every real member has access, so the real
    # distinction to test is member vs. non-member, not a narrower role.
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Redteam Route Test Bid 4"},
        headers=headers,
    ).json()
    await _seed_finding(tender["id"])

    outsider_headers, _, _ = register_actor()

    response = client.get(f"/tenders/{tender['id']}/redteam-findings", headers=outsider_headers)
    assert response.status_code == 403, response.text


async def test_trigger_red_team_rejects_a_caller_outside_the_organization(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Redteam Route Test Bid 5"},
        headers=headers,
    ).json()

    outsider_headers, _, _ = register_actor()

    response = client.post(f"/tenders/{tender['id']}/redteam/run", headers=outsider_headers)

    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED"


async def test_resolve_redteam_finding_rejects_a_caller_outside_the_organization(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender = client.post(
        f"/organizations/{org_id}/tenders",
        json={"name": "Redteam Route Test Bid 6"},
        headers=headers,
    ).json()
    finding_id = await _seed_finding(tender["id"])

    outsider_headers, _, _ = register_actor()

    response = client.post(
        f"/redteam-findings/{finding_id}/resolve",
        json={"resolution_note": "Should not be allowed."},
        headers=outsider_headers,
    )

    assert response.status_code == 403, response.text
    assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED"

    response = client.post(
        f"/redteam-findings/{finding_id}/resolve", json={}, headers=outsider_headers
    )
    assert response.status_code == 403, response.text
