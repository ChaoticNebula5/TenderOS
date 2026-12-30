"""Plan item 131 at the HTTP level: a bid whose mandatory requirement is
decided non_compliant reaches the final gate not ready. The approval is
refused without the waiver; with it, the gate records the blocker it waived,
in the gate's decision and in the audit row. Before this item the bid read
ready and the gate approved with nothing recorded.

Built like test_requirement_edit_final_gate.py: the gate is a hand-built row
(no graph run), the graph is projected for real (readiness checks its
freshness), and the bid is otherwise clean (tests/readiness_facts.py). The
decision is approved through the route, as a reviewer confirming the gap
would (Q3 a: it still blocks).
"""

import uuid

import pytest
import pytest_asyncio
from compliance_acts import seen
from fastapi.testclient import TestClient
from readiness_facts import add_parsed_document, project_and_review
from regrounding_bid import check_claims_again
from sqlalchemy import select
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import DocumentChunk
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import readiness_service
from tenderos_backend.domain.services.compliance_service import (
    SufficiencyResult,
    persist_compliance_decision,
)
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session
from tenderos_backend.orchestration.gates import build_gate_payload

pytestmark = pytest.mark.asyncio

TEXT = "The bidder shall hold a valid ISO 27001 certificate."
NOT_MET = readiness_service.MANDATORY_REQUIREMENT_NOT_MET


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


def _tender(client: TestClient, headers: dict, org_id: str) -> uuid.UUID:
    response = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Gap bid"}, headers=headers
    )
    assert response.status_code == 201, response.text
    return uuid.UUID(response.json()["id"])


async def _approved_gap(client: TestClient, headers: dict, tender_id: uuid.UUID) -> uuid.UUID:
    """A mandatory requirement on the bid's parsed document, the analysis's
    non_compliant answer for it, approved through the route."""
    document_id = await add_parsed_document(tender_id)
    async with get_session() as session:
        chunk_id = (
            await session.execute(
                select(DocumentChunk.id).where(DocumentChunk.document_id == document_id)
            )
        ).scalar_one()
    async with UnitOfWork() as uow:
        requirement = await uow.requirements.create(
            tender_id=tender_id,
            display_code="ELIG-001",
            requirement_text=TEXT,
            normalized_text=TEXT,
            category="eligibility",
            mandatory=True,
            source_chunk_id=chunk_id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
    entry = await persist_compliance_decision(
        requirement.id,
        ComplianceProposal(
            status="non_compliant", evidence_refs=[], confidence=0.5, reasoning_summary="No."
        ),
        SufficiencyResult(status="non_compliant", downgraded=False, reason="test"),
        [],
    )
    response = client.post(
        f"/compliance/{entry.id}/approve", json=seen(client, headers, entry.id), headers=headers
    )
    assert response.status_code == 200, response.text
    # PR 63: the analysis and the approval queued the bid's claim check, and
    # the sign-off waits while it is queued. No worker runs here, so it is
    # run as the operations worker would (the bid has no claims to change).
    await check_claims_again(tender_id)
    return requirement.id


async def _final_gate(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=tender_id, prompt_bundle_version="test", model_config={}
        )
        gate_id = uuid.uuid4()
        payload = build_gate_payload(
            gate_id,
            "final_readiness",
            run.id,
            targets=[],
            summary={"ready": True, "blockers": [], "counts": None, "degraded_stages": []},
        )
        await uow.gates.create(
            gate_id=gate_id,
            tender_id=tender_id,
            workflow_run_id=run.id,
            gate_key="final_readiness:plan-0",
            gate_type="final_readiness",
            request_payload=payload,
        )
        await uow.commit()
    return gate_id


def _generate(client: TestClient, headers: dict, tender_id: uuid.UUID) -> dict:
    response = client.post(f"/tenders/{tender_id}/readiness/generate", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _decide(client: TestClient, headers: dict, gate_id: uuid.UUID, **body: object):
    return client.post(
        f"/gates/{gate_id}/decision",
        json={"decision": "approve", **body},
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )


async def _gate(gate_id: uuid.UUID):
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
    assert gate is not None
    return gate


async def _decision_audit(gate_id: uuid.UUID) -> AuditEvent:
    async with get_session() as session:
        return (
            await session.execute(
                select(AuditEvent).where(
                    AuditEvent.target_id == gate_id, AuditEvent.action == "record_gate_decision"
                )
            )
        ).scalar_one()


async def test_the_final_gate_goes_ahead_without_a_mandatory_requirement_only_on_a_waiver(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    requirement_id = await _approved_gap(client, headers, tender_id)
    gate_id = await _final_gate(tender_id)
    await project_and_review(tender_id)

    shown = _generate(client, headers, tender_id)
    assert shown["ready"] is False
    assert [(b["category"], b["target_id"]) for b in shown["blockers"]] == [
        (NOT_MET, str(requirement_id))
    ]
    assert shown["counts"]["mandatory_requirements_not_met"] == 1

    refused = _decide(client, headers, gate_id)
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "READINESS_NOT_WAIVED"
    assert (await _gate(gate_id)).status == "pending"

    # PR 55: a waiver needs a reason (blank notes are refused, covered in
    # test_final_gate_readiness.py).
    response = _decide(
        client, headers, gate_id, waive=True, notes="The client dropped this requirement."
    )

    assert response.status_code == 200, response.text
    gate = await _gate(gate_id)
    assert (gate.status, gate.decision_payload["waived"]) == ("approved", True)
    assert gate.decision_payload["notes"] == "The client dropped this requirement."
    waived = [(b["category"], b["target_id"]) for b in gate.decision_payload["waived_blockers"]]
    assert waived == [(NOT_MET, str(requirement_id))]
    audit = await _decision_audit(gate_id)
    assert audit.after is not None
    assert [(b["category"], b["target_id"]) for b in audit.after["waived_blockers"]] == waived


async def test_the_final_gate_approves_without_a_waiver_once_the_requirement_is_not_mandatory(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    requirement_id = await _approved_gap(client, headers, tender_id)
    gate_id = await _final_gate(tender_id)

    edited = client.patch(
        f"/requirements/{requirement_id}", json={"mandatory": False}, headers=headers
    )
    assert edited.status_code == 200, edited.text
    await project_and_review(tender_id)
    shown = _generate(client, headers, tender_id)
    assert shown["ready"] is True
    assert shown["counts"]["mandatory_requirements_not_met"] == 0

    response = _decide(client, headers, gate_id)

    assert response.status_code == 200, response.text
    gate = await _gate(gate_id)
    assert (gate.status, gate.decision_payload["waived"]) == ("approved", False)
