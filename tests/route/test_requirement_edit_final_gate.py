"""Plan item 127 at the HTTP level: after an edit changes a requirement's
words (PATCH /requirements/{id}), the final readiness gate's approval is
refused until a person approves the compliance decision again, or the
blocker is waived. Before this item the old approval stood and the gate
passed on it.

Built like test_final_gate_readiness.py: the gate is a hand-built row (no
graph run), the graph is projected for real (readiness checks its
freshness), and the bid is otherwise clean (tests/readiness_facts.py). The
requirement is not mandatory, so its non_compliant decision is the only
thing readiness reads from it.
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

TEXT = "The bidder shall have a turnover of at least 50% of the bid value."
CHANGED = "The bidder shall have a turnover of at least 40% of the bid value."


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


def _tender(client: TestClient, headers: dict, org_id: str) -> uuid.UUID:
    response = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Edited bid"}, headers=headers
    )
    assert response.status_code == 201, response.text
    return uuid.UUID(response.json()["id"])


async def _approved_decision(
    client: TestClient, headers: dict, tender_id: uuid.UUID
) -> tuple[uuid.UUID, uuid.UUID]:
    """A requirement on the bid's parsed document, the analysis's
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
            mandatory=False,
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
    _approve_entry(client, headers, entry.id)
    # PR 63: each compliance write below and here queues the bid's claim
    # check, and the sign-off waits while it is queued. No worker runs here,
    # so each is run as the operations worker would (no claims to change).
    await check_claims_again(tender_id)
    return requirement.id, entry.id


def _approve_entry(client: TestClient, headers: dict, entry_id: uuid.UUID) -> dict:
    response = client.post(
        f"/compliance/{entry_id}/approve", json=seen(client, headers, entry_id), headers=headers
    )
    assert response.status_code == 200, response.text
    return response.json()


def _edit_text(client: TestClient, headers: dict, requirement_id: uuid.UUID) -> None:
    response = client.patch(
        f"/requirements/{requirement_id}", json={"requirement_text": CHANGED}, headers=headers
    )
    assert response.status_code == 200, response.text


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


async def _gate_status(gate_id: uuid.UUID):
    async with UnitOfWork() as uow:
        gate = await uow.gates.get(gate_id)
    assert gate is not None
    return gate


async def test_the_final_gate_refuses_an_approval_given_for_the_old_text_until_it_is_given_again(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    requirement_id, entry_id = await _approved_decision(client, headers, tender_id)
    gate_id = await _final_gate(tender_id)

    _edit_text(client, headers, requirement_id)
    await check_claims_again(tender_id)

    entry = client.get(f"/compliance/{entry_id}", headers=headers).json()
    assert entry["human_approved"] is False
    assert entry["requirement_changed_at"] is not None
    await project_and_review(tender_id)
    shown = _generate(client, headers, tender_id)
    assert shown["ready"] is False
    assert [b["category"] for b in shown["blockers"]] == [
        readiness_service.COMPLIANCE_DECISION_PREDATES_EDIT
    ]
    assert shown["counts"]["compliance_decisions_predating_edit"] == 1

    refused = _decide(client, headers, gate_id)
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "READINESS_NOT_WAIVED"
    assert (await _gate_status(gate_id)).status == "pending"

    approved_entry = _approve_entry(client, headers, entry_id)
    assert approved_entry["requirement_changed_at"] is None
    await check_claims_again(tender_id)
    await project_and_review(tender_id)
    assert _generate(client, headers, tender_id)["ready"] is True

    response = _decide(client, headers, gate_id)

    assert response.status_code == 200, response.text
    gate = await _gate_status(gate_id)
    assert (gate.status, gate.decision_payload["waived"]) == ("approved", False)


async def test_the_final_gate_goes_ahead_on_a_waiver_that_records_the_blocker(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    requirement_id, _entry_id = await _approved_decision(client, headers, tender_id)
    gate_id = await _final_gate(tender_id)
    _edit_text(client, headers, requirement_id)
    await check_claims_again(tender_id)
    await project_and_review(tender_id)
    _generate(client, headers, tender_id)

    # PR 55: a waiver needs a reason.
    response = _decide(
        client, headers, gate_id, waive=True, notes="The answer still holds for the new wording."
    )

    assert response.status_code == 200, response.text
    gate = await _gate_status(gate_id)
    assert gate.decision_payload["waived"] is True
    assert [b["category"] for b in gate.decision_payload["waived_blockers"]] == [
        readiness_service.COMPLIANCE_DECISION_PREDATES_EDIT
    ]
