"""PR 55 (decision 0151) at the HTTP level: a readiness blocker is served
with its code, the server's words, its facts, and the person behind it by
name.

- The person and the time come from the audit row of the real decision
  (an override, an approval, an edit), read when readiness is generated.
- The name is read when the API answers. It is stored in no report, so a
  renamed or deleted account changes no report: the line then leaves the
  person out, and never shows an id.
- Who added a file is served beside a document blocker and is not part of
  a report's identity (documents.uploaded_by is ON DELETE SET NULL).
- A label (a role's name here) is not part of a report's identity either;
  a generate that finds the same facts stores the labels as they are now.
- A report stored before PR 55 is served with its stored sentence, marked
  stored_wording; generating again replaces it.
- A final gate's summary serves the same model, from its stored payload.

Every write goes through its real route, so the audit rows are the ones the
product writes. Every value is fake.
"""

import io
import re
import uuid
from datetime import datetime

import docx
import pytest
import pytest_asyncio
from compliance_acts import seen
from fastapi.testclient import TestClient
from readiness_facts import add_parsed_document, project_and_review
from sqlalchemy import select, text
from tenderos_backend.agents.schemas.compliance import ComplianceProposal
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import DocumentChunk
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import readiness_blockers as rb
from tenderos_backend.domain.services import reanalysis_service
from tenderos_backend.domain.services.compliance_service import (
    SufficiencyResult,
    persist_compliance_decision,
)
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session
from tenderos_backend.orchestration.gates import build_gate_payload

pytestmark = pytest.mark.asyncio

DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
TEXT = "The bidder shall hold a valid ISO 27001 certificate."
CHANGED = "The bidder shall hold a valid ISO 9001 certificate."
_WHEN = r"\d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2} IST"
NOT_MET = rb.MANDATORY_REQUIREMENT_NOT_MET
PREDATES = rb.COMPLIANCE_DECISION_PREDATES_EDIT


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


def _line(verb: str, name: str | None) -> re.Pattern[str]:
    by = f" by {re.escape(name)}" if name else ""
    return re.compile(rf"{verb}{by} on {_WHEN}\.")


def _bid(client: TestClient, register_actor) -> tuple[dict, str, str, uuid.UUID]:
    """An admin named Asha Rao and her organization's bid."""
    headers, user_id, org_id = register_actor(display_name="Asha Rao")
    response = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Worded bid"}, headers=headers
    )
    assert response.status_code == 201, response.text
    return headers, user_id, org_id, uuid.UUID(response.json()["id"])


def _member(register_actor, add_member_with_role, admin: dict, org_id: str) -> tuple[dict, str]:
    """A bid manager named Bilal Khan in the admin's organization."""
    email = f"{uuid.uuid4()}@example.com"
    headers, user_id, _own_org = register_actor(email=email, display_name="Bilal Khan")
    add_member_with_role(admin, org_id, email, "bid_manager")
    return headers, user_id


async def _answered(
    tender_id: uuid.UUID, *, mandatory: bool, status: str = "non_compliant"
) -> tuple[uuid.UUID, uuid.UUID]:
    """A requirement on the bid's parsed document with the analysis's answer.
    Returns (requirement id, compliance entry id)."""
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
            mandatory=mandatory,
            source_chunk_id=chunk_id,
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
    entry = await persist_compliance_decision(
        requirement.id,
        ComplianceProposal(status=status, evidence_refs=[], confidence=0.5, reasoning_summary="x"),
        SufficiencyResult(status=status, downgraded=False, reason="test"),
        [],
    )
    return requirement.id, entry.id


def _generate(client: TestClient, headers: dict, tender_id: uuid.UUID) -> dict:
    response = client.post(f"/tenders/{tender_id}/readiness/generate", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _shown(client: TestClient, headers: dict, tender_id: uuid.UUID) -> dict:
    response = client.get(f"/tenders/{tender_id}/readiness", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def _of(report: dict, category: str) -> list[dict]:
    return [b for b in report["blockers"] if b["category"] == category]


async def _audit_time(action: str, target_id: uuid.UUID) -> datetime:
    async with get_session() as session:
        return (
            await session.execute(
                select(AuditEvent.created_at).where(
                    AuditEvent.action == action, AuditEvent.target_id == target_id
                )
            )
        ).scalar_one()


async def _delete_user(user_id: str) -> None:
    async with get_session() as session:
        await session.execute(text("DELETE FROM users WHERE id = :id"), {"id": uuid.UUID(user_id)})
        await session.commit()


# ------------------------------------------------- the decision behind a blocker


async def test_a_reviewers_own_answer_is_served_with_their_name_and_time(
    client: TestClient, register_actor
):
    headers, user_id, _org, tender_id = _bid(client, register_actor)
    requirement_id, entry_id = await _answered(tender_id, mandatory=True, status="fully_compliant")
    overridden = client.patch(
        f"/compliance/{entry_id}",
        json={
            **seen(client, headers, entry_id),
            "status": "non_compliant",
            "reasoning_summary": "It ran out last month.",
        },
        headers=headers,
    )
    assert overridden.status_code == 200, overridden.text

    generated = _generate(client, headers, tender_id)
    shown = _shown(client, headers, tender_id)

    (blocker,) = _of(generated, NOT_MET)
    assert (blocker["target_type"], blocker["target_id"]) == ("requirement", str(requirement_id))
    assert blocker["reason"] is None
    assert blocker["title"] == "Mandatory requirement marked Not met"
    assert blocker["message"] == (
        "ELIG-001 is mandatory and marked Not met. If that is wrong, change it on the "
        "Compliance page. To submit without meeting it, sign off with a waiver and give "
        "the reason."
    )
    assert blocker["facts"] == {"answered_by": "reviewer", "approved": True}
    assert blocker["labels"] == {"requirement_code": "ELIG-001"}
    assert (blocker["decision_kind"], blocker["decided_by"], blocker["decided_by_name"]) == (
        "decided",
        user_id,
        "Asha Rao",
    )
    # The time is the override's own audit row's, not when readiness ran.
    assert datetime.fromisoformat(blocker["decided_at"]) == await _audit_time(
        "compliance_override", entry_id
    )
    assert _line("Decided", "Asha Rao").fullmatch(blocker["decided_line"]), blocker["decided_line"]
    assert blocker["stored_wording"] is False
    # Both routes serve the same blockers, words and names included.
    assert shown["id"] == generated["id"]
    assert shown["blockers"] == generated["blockers"]
    # No id, code or status name in what a person reads.
    for words in (blocker["title"], blocker["message"], blocker["decided_line"]):
        assert user_id not in words and str(requirement_id) not in words
        assert "non_compliant" not in words


async def test_an_approved_analysis_answer_names_the_approver(client: TestClient, register_actor):
    headers, user_id, _org, tender_id = _bid(client, register_actor)
    _requirement_id, entry_id = await _answered(tender_id, mandatory=True)
    approved = client.post(
        f"/compliance/{entry_id}/approve", json=seen(client, headers, entry_id), headers=headers
    )
    assert approved.status_code == 200, approved.text

    (blocker,) = _of(_generate(client, headers, tender_id), NOT_MET)

    assert blocker["facts"] == {"answered_by": "analysis", "approved": True}
    assert (blocker["decision_kind"], blocker["decided_by"], blocker["decided_by_name"]) == (
        "approved",
        user_id,
        "Asha Rao",
    )
    assert datetime.fromisoformat(blocker["decided_at"]) == await _audit_time(
        "compliance_approve", entry_id
    )
    assert _line("Approved", "Asha Rao").fullmatch(blocker["decided_line"])


async def test_tenderos_own_answer_names_nobody(client: TestClient, register_actor):
    headers, _user_id, _org, tender_id = _bid(client, register_actor)
    await _answered(tender_id, mandatory=True)

    (blocker,) = _of(_generate(client, headers, tender_id), NOT_MET)

    assert blocker["facts"] == {"answered_by": "analysis", "approved": False}
    assert (blocker["decision_kind"], blocker["decided_by"], blocker["decided_by_name"]) == (
        "analysed",
        None,
        None,
    )
    assert blocker["decided_at"] is not None, "when TenderOS last answered"
    assert re.fullmatch(rf"Answered by TenderOS on {_WHEN}\.", blocker["decided_line"])


async def test_a_changed_wording_names_who_changed_it_and_survives_their_removal(
    client: TestClient, register_actor, add_member_with_role
):
    admin, admin_id, org_id, tender_id = _bid(client, register_actor)
    manager, manager_id = _member(register_actor, add_member_with_role, admin, org_id)
    requirement_id, entry_id = await _answered(tender_id, mandatory=False)
    approved = client.post(
        f"/compliance/{entry_id}/approve", json=seen(client, admin, entry_id), headers=admin
    )
    assert approved.status_code == 200, approved.text
    edited = client.patch(
        f"/requirements/{requirement_id}", json={"requirement_text": CHANGED}, headers=manager
    )
    assert edited.status_code == 200, edited.text

    first = _generate(client, admin, tender_id)

    (blocker,) = _of(first, PREDATES)
    assert blocker["title"] == "Wording changed after its answer"
    # PR 56: the requirement can be analysed again by itself, so the
    # sentence offers that first.
    assert blocker["message"] == (
        "The wording of ELIG-001 changed after its compliance answer was given. Analyse it "
        "again, or check the answer against the new wording, then approve it or change it on "
        "the Compliance page."
    )
    # The person who edited, not the admin who had approved, and not the
    # system row that cleared the approval.
    assert (blocker["decision_kind"], blocker["decided_by"], blocker["decided_by_name"]) == (
        "changed_wording",
        manager_id,
        "Bilal Khan",
    )
    assert blocker["decided_by"] != admin_id
    assert datetime.fromisoformat(blocker["decided_at"]) == await _audit_time(
        "requirement_edit", requirement_id
    )
    assert _line("Wording changed", "Bilal Khan").fullmatch(blocker["decided_line"])

    # The account goes. The report is the same report (an audit row keeps
    # its actor), and the line leaves the person out: no name, no id.
    await _delete_user(manager_id)
    shown = _shown(client, admin, tender_id)
    again = _generate(client, admin, tender_id)

    assert again["id"] == first["id"] == shown["id"], "a removed account changes no report"
    for report in (shown, again):
        (after,) = _of(report, PREDATES)
        assert (after["decided_by"], after["decided_by_name"]) == (manager_id, None)
        assert _line("Wording changed", None).fullmatch(after["decided_line"])
        assert manager_id not in after["decided_line"]
        assert after["message"] == blocker["message"]


def _keyed(headers: dict) -> dict:
    return {**headers, "Idempotency-Key": str(uuid.uuid4())}


async def test_a_selected_person_who_left_names_who_selected_them(
    client: TestClient, register_actor
):
    headers, user_id, org_id, tender_id = _bid(client, register_actor)
    async with UnitOfWork() as uow:
        item, _employee = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(org_id),
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
        )
        role = await uow.talent.create_role_requirement(
            tender_id=tender_id, role_name="Site Lead", content_fingerprint=uuid.uuid4().hex
        )
        match = await uow.talent.create_role_match(role.id, item.id)
        await uow.commit()
    selected = client.post(
        f"/roles/{role.id}/select-candidate",
        json={"employee_knowledge_item_id": str(item.id)},
        headers=_keyed(headers),
    )
    assert selected.status_code == 200, selected.text
    archived = client.patch(f"/knowledge/{item.id}", json={"status": "archived"}, headers=headers)
    assert archived.status_code == 200, archived.text

    (blocker,) = _of(_generate(client, headers, tender_id), rb.SELECTED_EMPLOYEE_REMOVED)

    assert blocker["message"] == (
        "Dana Whitfield, selected for 'Site Lead', has left the roster. Select someone else."
    )
    assert blocker["facts"] == {"employee_item_id": str(item.id)}
    assert (blocker["decision_kind"], blocker["decided_by"], blocker["decided_by_name"]) == (
        "selected",
        user_id,
        "Asha Rao",
    )
    assert datetime.fromisoformat(blocker["decided_at"]) == await _audit_time(
        "role_select", match.id
    )
    assert _line("Selected", "Asha Rao").fullmatch(blocker["decided_line"])


async def test_a_submission_document_names_a_person_only_when_one_marked_it_missing(
    client: TestClient, register_actor
):
    headers, user_id, _org, tender_id = _bid(client, register_actor)
    async with UnitOfWork() as uow:
        untouched = await uow.requirements.create_submission_item(
            tender_id, "Power of attorney", True, uuid.uuid4().hex
        )
        marked = await uow.requirements.create_submission_item(
            tender_id, "Bid security", True, uuid.uuid4().hex
        )
        await uow.commit()
    # Marked present, then missing: the decision behind the blocker is the
    # newest status change, and it says missing.
    for status in ("present", "missing"):
        response = client.patch(
            f"/submission-items/{marked.id}", json={"status": status}, headers=headers
        )
        assert response.status_code == 200, response.text

    served = {
        b["target_id"]: b
        for b in _of(_generate(client, headers, tender_id), rb.MISSING_MANDATORY_SUBMISSION_ITEM)
    }

    by_person = served[str(marked.id)]
    assert by_person["message"] == "'Bid security' is required and missing."
    assert (by_person["decision_kind"], by_person["decided_by"], by_person["decided_by_name"]) == (
        "marked_missing",
        user_id,
        "Asha Rao",
    )
    assert _line("Marked missing", "Asha Rao").fullmatch(by_person["decided_line"])
    # An item nobody touched is missing because it started that way: no
    # decision is behind it, so no person and no line.
    nobody = served[str(untouched.id)]
    assert nobody["message"] == "'Power of attorney' is required and missing."
    assert (nobody["decision_kind"], nobody["decided_by"], nobody["decided_line"]) == (
        None,
        None,
        None,
    )


async def test_a_knowledge_change_not_applied_names_who_made_the_change(
    client: TestClient, register_actor
):
    headers, user_id, org_id, tender_id = _bid(client, register_actor)
    async with UnitOfWork() as uow:
        item, _employee = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(org_id),
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
        )
        await uow.commit()
    for selected in (True, False):
        response = client.put(
            f"/tenders/{tender_id}/knowledge-selections/{item.id}",
            json={"selected": selected},
            headers=_keyed(headers),
        )
        assert response.status_code == 200, response.text
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        assert tender is not None
        version = tender.state_version
    # The change's reanalysis failed (the job is not run in this test; the
    # claim is written in the state the job leaves on a failure).
    token = await reanalysis_service.claim_reanalysis(tender_id, item.id, version)
    if token is None:
        # The route's own claim for this version exists: fail that one.
        async with get_session() as session:
            await session.execute(
                text(
                    "UPDATE reanalysis_claims SET status = 'failed', failed_at = now(), "
                    "error_code = 'GRAPH_STALE' WHERE tender_id = :t AND knowledge_item_id = :k"
                ),
                {"t": tender_id, "k": item.id},
            )
            await session.commit()
    else:
        assert await reanalysis_service.fail_reanalysis(token, "GRAPH_STALE")

    (blocker,) = _of(_generate(client, headers, tender_id), rb.REANALYSIS_NOT_APPLIED)

    assert blocker["reason"] == "item_deselected"
    assert blocker["labels"] == {"item_title": "Dana Whitfield"}
    assert blocker["message"].startswith(
        "The change to 'Dana Whitfield' was not applied to this bid,"
    )
    assert "It is not selected for this bid." in blocker["message"]
    assert (blocker["decision_kind"], blocker["decided_by"], blocker["decided_by_name"]) == (
        "deselected",
        user_id,
        "Asha Rao",
    )
    assert _line("Deselected", "Asha Rao").fullmatch(blocker["decided_line"])


# ------------------------------------------------------- who added a file


def _docx_bytes(words: str) -> bytes:
    document = docx.Document()
    document.add_paragraph(words)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


async def test_the_person_who_added_a_blocking_file_is_named_and_is_not_the_reports_identity(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _admin_id, org_id, tender_id = _bid(client, register_actor)
    manager, manager_id = _member(register_actor, add_member_with_role, admin, org_id)
    uploaded = client.post(
        f"/tenders/{tender_id}/documents",
        files={"file": ("rfp.docx", _docx_bytes("The bidder must be registered."), DOCX)},
        headers=manager,
    )
    assert uploaded.status_code == 202, uploaded.text
    document_id = uploaded.json()["id"]

    first = _generate(client, admin, tender_id)

    (blocker,) = _of(first, rb.DOCUMENT_NOT_PARSED)
    assert (blocker["target_id"], blocker["reason"]) == (document_id, "not_finished")
    assert blocker["message"] == (
        "'rfp.docx' has not been read yet. If this does not change, process the document again."
    )
    assert (blocker["added_by"], blocker["added_by_name"]) == (manager_id, "Bilal Khan")
    assert _line("Added", "Bilal Khan").fullmatch(blocker["added_line"]), blocker["added_line"]
    # Adding a file is not a decision.
    assert (blocker["decision_kind"], blocker["decided_by"], blocker["decided_line"]) == (
        None,
        None,
        None,
    )

    # documents.uploaded_by goes null with the account. Readiness computes
    # the same facts, so it is the same report: a final gate waiting on it
    # is not refused for an account's removal.
    await _delete_user(manager_id)
    again = _generate(client, admin, tender_id)

    assert again["id"] == first["id"]
    (after,) = _of(again, rb.DOCUMENT_NOT_PARSED)
    assert (after["added_by"], after["added_by_name"]) == (None, None)
    assert _line("Added", None).fullmatch(after["added_line"])
    assert after["added_at"] == blocker["added_at"]


async def test_a_renamed_label_is_served_new_on_the_same_report(client: TestClient, register_actor):
    headers, _user_id, _org, tender_id = _bid(client, register_actor)
    async with UnitOfWork() as uow:
        role = await uow.talent.create_role_requirement(
            tender_id=tender_id, role_name="Site Lead", content_fingerprint=uuid.uuid4().hex
        )
        await uow.commit()
    first = _generate(client, headers, tender_id)
    (blocker,) = _of(first, rb.ROLE_WITH_NO_SELECTED_CANDIDATE)
    assert blocker["message"] == "'Site Lead' has nobody selected."

    # A name changed with nothing else: no fact moved, so the report is the
    # same one, and it now holds the new name.
    async with get_session() as session:
        await session.execute(
            text("UPDATE role_requirements SET role_name = 'Site Manager' WHERE id = :id"),
            {"id": role.id},
        )
        await session.commit()
    again = _generate(client, headers, tender_id)
    shown = _shown(client, headers, tender_id)

    assert again["id"] == first["id"] == shown["id"]
    for report in (again, shown):
        (after,) = _of(report, rb.ROLE_WITH_NO_SELECTED_CANDIDATE)
        assert after["labels"] == {"role_name": "Site Manager"}
        assert after["message"] == "'Site Manager' has nobody selected."


# ----------------------------------------- a report stored before this change

_OLD_SENTENCE = "Compliance entry 0b1f is marked fully_compliant with no verified evidence."


async def test_a_report_stored_before_this_change_keeps_its_sentence_until_generated_again(
    client: TestClient, register_actor
):
    headers, _user_id, _org, tender_id = _bid(client, register_actor)
    current = _generate(client, headers, tender_id)
    old_blockers = [
        {
            "category": "compliant_decision_without_valid_evidence",
            "target_type": "compliance_entry",
            "target_id": str(uuid.uuid4()),
            "message": _OLD_SENTENCE,
        },
        {
            "category": "stale_graph_projection",
            "target_type": "tender",
            "target_id": str(tender_id),
            "message": "Graph projection is stale.",
        },
    ]
    async with UnitOfWork() as uow:
        # As a row written before PR 55: its sentences stored, and a hash
        # with no "v2:" prefix. Stored last, so it is the current report.
        old = await uow.readiness.upsert_report(
            tender_id,
            current["tender_state_version"],
            uuid.uuid4().hex + uuid.uuid4().hex,
            current["counts"],
            old_blockers,
            False,
        )
        await uow.commit()

    shown = _shown(client, headers, tender_id)

    assert shown["id"] == str(old.id)
    assert [
        (b["title"], b["message"], b["stored_wording"], b["reason"], b["facts"], b["labels"])
        for b in shown["blockers"]
    ] == [
        # The stored sentence as it was, raw values included, under the
        # category's title of today. Never rendered through today's table:
        # it has no facts to render from.
        ("Answer without valid evidence", _OLD_SENTENCE, True, None, {}, {}),
        ("Links out of date", "Graph projection is stale.", True, None, {}, {}),
    ]
    assert all(b["decided_line"] is None and b["added_line"] is None for b in shown["blockers"])

    # Generating again computes today's blockers: one more report row at
    # this version, in today's words.
    again = _generate(client, headers, tender_id)
    assert again["id"] != str(old.id)
    assert again["blockers"] and not any(b["stored_wording"] for b in again["blockers"])


# ------------------------------------------------------- the final gate's summary


async def test_a_final_gates_summary_serves_the_same_blockers(client: TestClient, register_actor):
    headers, user_id, _org, tender_id = _bid(client, register_actor)
    decided_at = datetime.fromisoformat("2026-12-03T08:35:00+00:00")
    stored = rb.blocker(
        NOT_MET,
        "requirement",
        uuid.uuid4(),
        facts={"answered_by": "reviewer", "approved": True},
        labels={"requirement_code": "ELIG-007"},
        decision_kind="decided",
        decided_by=uuid.UUID(user_id),
        decided_at=decided_at,
    )
    old = {
        "category": "red_team_review_incomplete",
        "target_type": "tender",
        "target_id": str(tender_id),
        "message": "No red-team pass has been recorded for this bid. Run the red team.",
    }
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
            summary={
                "ready": False,
                "blockers": [stored, old],
                "counts": None,
                "degraded_stages": [],
            },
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

    one = client.get(f"/gates/{gate_id}", headers=headers)
    listed = client.get(f"/workflow-runs/{run.id}/gates", headers=headers)

    assert one.status_code == 200, one.text
    assert listed.status_code == 200, listed.text
    for gate in (one.json(), listed.json()[0]):
        new, legacy = gate["summary"]["blockers"]
        assert new["title"] == "Mandatory requirement marked Not met"
        assert new["message"].startswith("ELIG-007 is mandatory and marked Not met.")
        assert (new["decided_by"], new["decided_by_name"]) == (user_id, "Asha Rao")
        # 08:35 UTC is 14:05 in India.
        assert new["decided_line"] == "Decided by Asha Rao on 3 Dec 2026, 14:05 IST."
        assert new["stored_wording"] is False
        assert (legacy["title"], legacy["message"], legacy["stored_wording"]) == (
            "Final check not complete",
            old["message"],
            True,
        )


async def test_a_clean_bid_is_ready_and_serves_no_blockers(client: TestClient, register_actor):
    """The served shape changes nothing about a ready bid."""
    headers, _user_id, _org, tender_id = _bid(client, register_actor)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)

    report = _generate(client, headers, tender_id)

    assert (report["ready"], report["blockers"]) == (True, [])
    assert report["counts"]["requirements_not_checked"] == 0
