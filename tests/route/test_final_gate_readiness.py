"""Plan item 93 (W2) at the HTTP level: the final readiness gate's approval
recomputes readiness and refuses READINESS_CHANGED when the result is not
the report that was current before the request, or when the bid's state
version moves before the decision is recorded. A final gate decision with
target_updates is refused 422 before anything is applied (since PR 16, as on
every gate).

No route test covered the waiver check before this file. Gates are
hand-built rows (no graph run), as in test_gate_live_counts.py; the graph is
projected for real, since readiness checks its freshness.

Plan items 94, 96 and 99: a clean bid also has a parsed document and a
complete red-team pass recorded at its current version
(tests/readiness_facts.py), and the approval's recompute reads the same
recorded passes as the page's generate, never the gate payload's frozen
degraded stages. Since plan item 104 that document's text has also been
read by a completed extraction.
"""

import logging
import uuid

import pytest
import pytest_asyncio
from fastapi.testclient import TestClient
from readiness_facts import (
    add_parsed_document,
    mark_chunks_read,
    project_and_review,
    record_complete_pass,
)
from sqlalchemy import text
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import (
    gate_summary_service,
    graph_service,
    readiness_service,
    reanalysis_service,
)
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session
from tenderos_backend.orchestration.gates import build_gate_payload

pytestmark = pytest.mark.asyncio


@pytest_asyncio.fixture(autouse=True)
async def _clean_neo4j():
    yield
    async with get_neo4j_session() as session:
        await session.run("MATCH (n) DETACH DELETE n")


def _tender(client: TestClient, headers: dict, org_id: str) -> uuid.UUID:
    response = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Final gate bid"}, headers=headers
    )
    assert response.status_code == 201, response.text
    return uuid.UUID(response.json()["id"])


async def _final_gate(tender_id: uuid.UUID, degraded_stages: list[str] | None = None) -> uuid.UUID:
    """A run and a pending final readiness gate, its payload shaped as
    final_gate_node builds it (the degraded stages in its summary)."""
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
                "ready": True,
                "blockers": [],
                "counts": None,
                "degraded_stages": degraded_stages or [],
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
    return gate_id


async def _critical_finding(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        finding = await uow.redteam.create_finding(
            tender_id=tender_id,
            target_type="requirement",
            target_id=None,
            finding_category="missed_mandatory_requirement",
            severity="critical",
            finding_text="Test finding.",
            violated_condition="test",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()
        return finding.id


def _generate(client: TestClient, headers: dict, tender_id: uuid.UUID) -> dict:
    response = client.post(f"/tenders/{tender_id}/readiness/generate", headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


# PR 55: a waiver needs a reason. A test that waives and is not about the
# reason sends this one; a test about the reason sends its own notes.
WAIVER_REASON = "The client accepted the open item in writing."


def _with_reason(body: dict) -> dict:
    if body.get("waive") and "notes" not in body:
        return {**body, "notes": WAIVER_REASON}
    return body


def _decide(client: TestClient, headers: dict, gate_id: uuid.UUID, **body: object):
    return client.post(
        f"/gates/{gate_id}/decision",
        json={"decision": "approve", **_with_reason(body)},
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )


async def _gate(gate_id: uuid.UUID):
    async with UnitOfWork() as uow:
        return await uow.gates.get(gate_id)


async def _version(tender_id: uuid.UUID) -> int:
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        assert tender is not None
        return tender.state_version


async def test_a_ready_bid_is_approved_against_the_report_that_was_shown(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    shown = _generate(client, headers, tender_id)
    assert shown["ready"] is True

    response = _decide(client, headers, gate_id)

    assert response.status_code == 200, response.text
    gate = await _gate(gate_id)
    assert gate is not None and gate.status == "approved"
    assert gate.decision_payload["waived"] is False


async def test_an_older_report_stamped_later_by_a_clock_step_does_not_refuse_the_approval(
    client: TestClient, register_actor
):
    """Plan item 120 and item 117's failure: an older report at the same
    version, its last_generated_at stamped after the current one's (the
    database clock stepped back between them). The approval reads the latest
    report, recomputes, and lands on the current one: by generation those
    are the same report and the approval goes through. Ordered by the clock,
    the older report would read as latest and the approval would be refused
    READINESS_CHANGED with nothing changed."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get_for_update(tender_id)
        assert tender is not None
        older = await uow.readiness.upsert_report(
            tender_id, tender.state_version, "an-older-content", {}, [], True
        )
        await uow.commit()
    current = _generate(client, headers, tender_id)
    async with UnitOfWork() as uow:
        await uow.session.execute(
            text(
                "UPDATE readiness_reports SET last_generated_at = now() + interval '1 hour' "
                "WHERE id = :id"
            ),
            {"id": older.id},
        )
        by_the_clock = (
            await uow.session.execute(
                text(
                    "SELECT id FROM readiness_reports WHERE tender_id = :t "
                    "ORDER BY last_generated_at DESC, id DESC LIMIT 1"
                ),
                {"t": tender_id},
            )
        ).scalar_one()
        await uow.commit()
    assert by_the_clock == older.id, "the old order would read the older report as latest"
    assert current["ready"] is True

    response = _decide(client, headers, gate_id)

    assert response.status_code == 200, response.text
    gate = await _gate(gate_id)
    assert gate is not None and gate.status == "approved"


async def test_a_report_changed_since_it_was_shown_is_refused_then_approved(
    client: TestClient, register_actor
):
    """A red-team finding raised after the report was shown moves no
    version. The approval's recompute lands on a different report, so it is
    refused; that report is now the current one, so approving again (with a
    waiver, since it is not ready) goes through and records its blockers."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    shown = _generate(client, headers, tender_id)
    assert shown["ready"] is True
    await _critical_finding(tender_id)

    refused = _decide(client, headers, gate_id, waive=True)
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "READINESS_CHANGED"
    gate = await _gate(gate_id)
    assert gate is not None and gate.status == "pending"

    current = client.get(f"/tenders/{tender_id}/readiness", headers=headers).json()
    assert current["id"] != shown["id"]
    assert current["ready"] is False

    approved = _decide(client, headers, gate_id, waive=True)
    assert approved.status_code == 200, approved.text
    gate = await _gate(gate_id)
    assert gate is not None
    assert gate.decision_payload["waived"] is True
    assert [b["category"] for b in gate.decision_payload["waived_blockers"]] == [
        readiness_service.CRITICAL_REDTEAM_FINDING
    ]


def _decide_with_key(client: TestClient, headers: dict, gate_id: uuid.UUID, key: str, **body):
    return client.post(
        f"/gates/{gate_id}/decision",
        json={"decision": "approve", **_with_reason(body)},
        headers={**headers, "Idempotency-Key": key},
    )


async def test_after_readiness_changed_the_panels_next_click_goes_through(
    client: TestClient, register_actor
):
    """The web's real behaviour (GateDecisionPanel.handleDecide): a new
    Idempotency-Key per click, reused only across retryTransient's retries,
    which never retry a 409. So after READINESS_CHANGED the reviewer's next
    click sends a new key, and the recomputed report is now the current one,
    so it goes through."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    _generate(client, headers, tender_id)
    await _critical_finding(tender_id)

    first_click = _decide_with_key(client, headers, gate_id, str(uuid.uuid4()), waive=True)
    second_click = _decide_with_key(client, headers, gate_id, str(uuid.uuid4()), waive=True)

    assert first_click.status_code == 409, first_click.text
    assert first_click.json()["error"]["code"] == "READINESS_CHANGED"
    assert second_click.status_code == 200, second_click.text
    gate = await _gate(gate_id)
    assert gate is not None and gate.status == "approved"


async def test_after_readiness_changed_the_same_key_runs_again_not_replayed(
    client: TestClient, register_actor
):
    """A refused decision's key is released (the idempotency dependency
    deletes its record on any exception), not stored as the 409 or left in
    progress, so the same key sent again runs the decision again."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    _generate(client, headers, tender_id)
    await _critical_finding(tender_id)
    key = str(uuid.uuid4())

    first = _decide_with_key(client, headers, gate_id, key, waive=True)
    again = _decide_with_key(client, headers, gate_id, key, waive=True)

    assert first.json()["error"]["code"] == "READINESS_CHANGED"
    assert again.status_code == 200, again.text


async def test_not_ready_without_a_waiver_is_still_refused(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await _critical_finding(tender_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    _generate(client, headers, tender_id)

    response = _decide(client, headers, gate_id)

    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "READINESS_NOT_WAIVED"


async def test_with_no_report_ever_shown_the_first_approval_is_refused(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)

    first = _decide(client, headers, gate_id)
    second = _decide(client, headers, gate_id)

    assert first.status_code == 409, first.text
    assert first.json()["error"]["code"] == "READINESS_CHANGED"
    assert second.status_code == 200, second.text


async def test_the_page_and_the_approval_read_the_same_red_team_facts(
    client: TestClient, register_actor
):
    """Plan item 94. The gate's payload still says the run's red team
    failed, but a complete pass is recorded at the current version (a later
    successful pass). The page's generate and the approval's recompute read
    the same recorded passes, so they agree, and the approval goes through
    with no READINESS_CHANGED and no waiver."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id, degraded_stages=["red_team:LLMTimeoutError"])
    assert _generate(client, headers, tender_id)["ready"] is True

    response = _decide(client, headers, gate_id)

    assert response.status_code == 200, response.text
    gate = await _gate(gate_id)
    assert gate is not None and gate.decision_payload["waived"] is False


async def test_a_failed_pass_blocks_the_page_and_the_approval_alike_until_a_pass_completes(
    client: TestClient, register_actor
):
    """The run's pass failed and nothing has completed at this version: the
    page shows the red-team blocker, and the approval sees the same report
    (READINESS_NOT_WAIVED, not READINESS_CHANGED). A complete pass then
    clears both."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await graph_service.project_tender(tender_id)
    async with UnitOfWork() as uow:
        await uow.redteam.record_pass(tender_id, outcome="failed", error_code="LLMTimeoutError")
        await uow.commit()
    gate_id = await _final_gate(tender_id, degraded_stages=["red_team:LLMTimeoutError"])
    shown = _generate(client, headers, tender_id)
    assert [b["category"] for b in shown["blockers"]] == [
        readiness_service.RED_TEAM_REVIEW_INCOMPLETE
    ]

    refused = _decide(client, headers, gate_id)
    assert refused.json()["error"]["code"] == "READINESS_NOT_WAIVED"

    await record_complete_pass(tender_id)
    assert _generate(client, headers, tender_id)["ready"] is True
    approved = _decide(client, headers, gate_id)
    assert approved.status_code == 200, approved.text


async def test_a_pass_finishing_between_the_page_and_the_approval_is_readiness_changed(
    client: TestClient, register_actor
):
    """W2 with the new fact: a pass completing after the page's report moves
    no version but changes readiness, so the approval's recompute lands on a
    different report and is refused once; approving again goes through, and
    nothing is waived since the bid is now ready."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await graph_service.project_tender(tender_id)
    gate_id = await _final_gate(tender_id)
    shown = _generate(client, headers, tender_id)
    assert shown["ready"] is False
    await record_complete_pass(tender_id)

    changed = _decide(client, headers, gate_id, waive=True)
    approved = _decide(client, headers, gate_id, waive=True)

    assert changed.json()["error"]["code"] == "READINESS_CHANGED"
    assert approved.status_code == 200, approved.text
    gate = await _gate(gate_id)
    assert gate is not None and gate.decision_payload["waived"] is False


async def test_an_extraction_finishing_between_the_page_and_the_approval_is_readiness_changed(
    client: TestClient, register_actor
):
    """Plan item 104 with W2: an extraction completing after the page's report
    marks the chunks it read and moves no version (chunks are not projected),
    but changes readiness, so the approval's recompute lands on a different
    report and is refused once; approving again goes through, and nothing is
    waived since the bid is now ready. mark_chunks_read writes what the
    extraction node writes when its task completes."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    async with UnitOfWork() as uow:
        amendment = await uow.documents.create(
            side="client",
            doc_type="amendment",
            filename="amendment_2.pdf",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/pdf",
            file_size_bytes=10,
            tender_id=tender_id,
        )
        await uow.documents.update_parse_status(amendment.id, "parsed")
        await uow.documents.create_chunk(
            document_id=amendment.id,
            chunk_index=0,
            chunk_text="Clause 5 is withdrawn.",
            normalized_text="clause 5 is withdrawn.",
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    shown = _generate(client, headers, tender_id)
    assert [b["category"] for b in shown["blockers"]] == ["document_not_extracted"]
    version = await _version(tender_id)
    await mark_chunks_read(tender_id)
    assert await _version(tender_id) == version, "precondition: the marks move no version"

    changed = _decide(client, headers, gate_id, waive=True)
    approved = _decide(client, headers, gate_id, waive=True)

    assert changed.json()["error"]["code"] == "READINESS_CHANGED"
    assert approved.status_code == 200, approved.text
    gate = await _gate(gate_id)
    assert gate is not None and gate.decision_payload["waived"] is False


async def test_a_version_move_between_the_recompute_and_the_write_is_refused(
    client: TestClient, register_actor, monkeypatch: pytest.MonkeyPatch
):
    """The decision is recorded only if the bid is still at the recomputed
    report's version: the write is conditional, so a change landing after
    the recompute is refused too and nothing is recorded."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    _generate(client, headers, tender_id)

    real = readiness_service.evaluate_readiness

    async def _then_something_moves(tid):
        result = await real(tid)
        async with UnitOfWork() as uow:
            await uow.tenders.bump_state_version(tid)
            await uow.commit()
        return result

    monkeypatch.setattr(readiness_service, "evaluate_readiness", _then_something_moves)
    response = _decide(client, headers, gate_id)

    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "READINESS_CHANGED"
    gate = await _gate(gate_id)
    assert gate is not None and gate.status == "pending"


_GATE_LOGGER = "tenderos_api.routes.gates"
# Plan item 120 (Q4 a): each report's generation, the order that decides it.
_REPORT_FIELDS = {
    "report_id",
    "ready",
    "version",
    "generation",
    "last_generated_at",
    "blocker_codes",
    "counts",
}


def _refusal_lines(caplog: pytest.LogCaptureFixture) -> list:
    return [r for r in caplog.records if r.name == _GATE_LOGGER and "READINESS_CHANGED" in r.msg]


async def test_a_changed_report_refusal_writes_one_line_naming_both_reports(
    client: TestClient, register_actor, caplog: pytest.LogCaptureFixture
):
    """Observability PR 31 (item 117): W2's report-changed refusal explains
    itself in one INFO line: which check fired, and for the latest stored
    report and the recompute, ids, ready, version, last_generated_at,
    blocker codes and counts. No blocker message: those name documents and
    requirements."""
    caplog.set_level(logging.INFO, logger=_GATE_LOGGER)
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    latest = _generate(client, headers, tender_id)
    await _critical_finding(tender_id)

    refused = _decide(client, headers, gate_id, waive=True)

    assert refused.status_code == 409, refused.text
    (line,) = _refusal_lines(caplog)
    assert line.levelno == logging.INFO
    assert line.readiness_check == "report_changed"
    assert line.gate_id == str(gate_id)
    assert line.log_context["tender_id"] == str(tender_id)
    current = client.get(f"/tenders/{tender_id}/readiness", headers=headers).json()
    assert line.latest_report["report_id"] == latest["id"]
    assert line.recomputed_report["report_id"] == current["id"]
    for facts in (line.latest_report, line.recomputed_report):
        assert set(facts) == _REPORT_FIELDS
        assert facts["version"] == latest["tender_state_version"]
        assert facts["last_generated_at"] is not None
    # Plan item 120: the recompute's report came after the latest one.
    assert line.recomputed_report["generation"] > line.latest_report["generation"]
    assert line.latest_report["ready"] is True and line.latest_report["blocker_codes"] == []
    assert not hasattr(line, "shown_report")
    assert line.recomputed_report["ready"] is False
    assert line.recomputed_report["blocker_codes"] == [readiness_service.CRITICAL_REDTEAM_FINDING]
    assert line.recomputed_report["counts"] == current["counts"]
    assert "Test finding." not in repr(line.__dict__)


async def test_a_version_move_refusal_writes_one_line_naming_the_check(
    client: TestClient, register_actor, monkeypatch: pytest.MonkeyPatch, caplog
):
    """The second W2 check: the recompute matched the latest stored report,
    then the bid's version moved before the write. The line says so, with
    both reports (here the same one)."""
    caplog.set_level(logging.INFO, logger=_GATE_LOGGER)
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    latest = _generate(client, headers, tender_id)
    real = readiness_service.evaluate_readiness

    async def _then_something_moves(tid):
        result = await real(tid)
        async with UnitOfWork() as uow:
            await uow.tenders.bump_state_version(tid)
            await uow.commit()
        return result

    monkeypatch.setattr(readiness_service, "evaluate_readiness", _then_something_moves)

    response = _decide(client, headers, gate_id)

    assert response.status_code == 409, response.text
    (line,) = _refusal_lines(caplog)
    assert line.readiness_check == "version_moved"
    assert line.latest_report["report_id"] == latest["id"]
    assert line.recomputed_report["report_id"] == latest["id"]
    assert set(line.recomputed_report) == _REPORT_FIELDS


async def test_the_refusal_lines_printed_text_carries_both_reports_facts(
    client: TestClient, register_actor, caplog: pytest.LogCaptureFixture
):
    """PR 34 (item 117): the facts are in the message, so a text capture
    shows them, not only the JSON log. caplog.text is formatted by a plain
    text formatter that drops the extras, as pytest's printed log section
    is. The check, both ids, versions and generation times, the blocker
    codes added and removed, and the one count that moved."""
    caplog.set_level(logging.INFO, logger=_GATE_LOGGER)
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    latest = _generate(client, headers, tender_id)
    await _critical_finding(tender_id)

    refused = _decide(client, headers, gate_id, waive=True)

    assert refused.status_code == 409, refused.text
    (line,) = _refusal_lines(caplog)
    facts = {"latest": line.latest_report, "recomputed": line.recomputed_report}
    (text_line,) = [t for t in caplog.text.splitlines() if "READINESS_CHANGED" in t]
    assert "READINESS_CHANGED (report_changed): " in text_line
    for name, report in facts.items():
        assert (
            f"{name} report {report['report_id']} version {report['version']}"
            f" generation {report['generation']} generated {report['last_generated_at']}"
        ) in text_line
    assert facts["latest"]["report_id"] == latest["id"]
    assert facts["recomputed"]["report_id"] != latest["id"]
    assert (
        f"blockers added ['{readiness_service.CRITICAL_REDTEAM_FINDING}'] removed [];"
        " counts changed critical_major_redteam_findings 0->1"
    ) in text_line
    assert "Test finding." not in caplog.text


async def test_a_refusal_with_no_stored_report_says_so_in_its_text(
    client: TestClient, register_actor, caplog: pytest.LogCaptureFixture
):
    """No report was ever generated, so there is no latest one: the refusal
    is still a 409, not a failure building the line, and its text says
    "latest none", with every recomputed blocker as added and every count
    against None."""
    caplog.set_level(logging.INFO, logger=_GATE_LOGGER)
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)

    refused = _decide(client, headers, gate_id)

    assert refused.status_code == 409, refused.text
    (line,) = _refusal_lines(caplog)
    assert line.latest_report is None
    recomputed = line.recomputed_report
    (text_line,) = [t for t in caplog.text.splitlines() if "READINESS_CHANGED" in t]
    assert "latest none; recomputed report " + recomputed["report_id"] in text_line
    assert f"blockers added {sorted(set(recomputed['blocker_codes']))} removed [];" in text_line
    for name, value in recomputed["counts"].items():
        assert f"{name} None->{value}" in text_line


async def _unapproved_compliance_entry(tender_id: uuid.UUID) -> uuid.UUID:
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.txt",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="text/plain",
            file_size_bytes=10,
            tender_id=tender_id,
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text="Sample requirement text.",
            normalized_text="sample requirement text.",
            content_hash=uuid.uuid4().hex,
        )
        requirement = await uow.requirements.create(
            tender_id=tender_id,
            display_code=f"REQ-{uuid.uuid4().hex[:6]}",
            requirement_text="Sample requirement text.",
            normalized_text="sample requirement text.",
            category="experience",
            mandatory=True,
            source_chunk_id=chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement.id, status="non_compliant"
        )
        await uow.commit()
        return entry.id


async def test_final_gate_target_updates_are_refused_before_anything_applies(
    client: TestClient, register_actor
):
    """A real, unapproved compliance entry of this bid: without the refusal,
    the update would approve it and move the bid's version."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    entry_id = await _unapproved_compliance_entry(tender_id)
    gate_id = await _final_gate(tender_id)
    version = await _version(tender_id)

    response = _decide(
        client,
        headers,
        gate_id,
        target_updates=[
            {"target_type": "compliance_entry", "target_id": str(entry_id), "decision": "approve"}
        ],
    )

    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] == "GATE_TARGET_UPDATES"
    assert await _version(tender_id) == version
    async with UnitOfWork() as uow:
        entry = await uow.compliance.get_compliance_entry(entry_id)
    assert entry is not None and entry.human_approved is False
    gate = await _gate(gate_id)
    assert gate is not None and gate.status == "pending"


async def test_a_reanalysis_failing_after_the_page_reaches_the_final_gate(
    client: TestClient, register_actor
):
    """Plan item 124 with W2: a selection change's reanalysis that fails
    after the page's report moves no version (a claim ending moves none),
    but adds reanalysis_not_applied, so the approval's recompute lands on a
    different report and is refused once; approving again needs the waiver,
    and records this blocker among the waived ones."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    shown = _generate(client, headers, tender_id)
    assert shown["ready"] is True
    version = await _version(tender_id)
    knowledge_item_id = uuid.uuid4()
    token = await reanalysis_service.claim_reanalysis(tender_id, knowledge_item_id, version)
    assert token is not None
    assert await reanalysis_service.fail_reanalysis(token, "GRAPH_STALE")
    assert await _version(tender_id) == version, "precondition: a failed claim moves no version"

    changed = _decide(client, headers, gate_id)
    not_waived = _decide(client, headers, gate_id)
    pending = await _gate(gate_id)
    approved = _decide(client, headers, gate_id, waive=True)

    assert changed.json()["error"]["code"] == "READINESS_CHANGED"
    assert not_waived.status_code != 200, not_waived.text
    assert pending is not None and pending.status == "pending"
    assert approved.status_code == 200, approved.text
    gate = await _gate(gate_id)
    assert gate is not None and gate.decision_payload["waived"] is True
    assert [b["category"] for b in gate.decision_payload["waived_blockers"]] == [
        readiness_service.REANALYSIS_NOT_APPLIED
    ]
    # The Readiness page reads it through the API's category list.
    after = _generate(client, headers, tender_id)
    assert [b["category"] for b in after["blockers"]] == ["reanalysis_not_applied"]


# ----------------------------------------------------------------------
# PR 55 (decision 0151): a waiver needs a reason, the decision records which
# report was approved and the words that were waived, and a report hashed
# before PR 55 refuses the first approval once.
# ----------------------------------------------------------------------


async def _written(tender_id: uuid.UUID, gate_id: uuid.UUID) -> tuple[int, int]:
    """(readiness reports of the bid, audit rows of the gate's decision)."""
    async with UnitOfWork() as uow:
        reports = (
            await uow.session.execute(
                text("SELECT count(*) FROM readiness_reports WHERE tender_id = :t"),
                {"t": tender_id},
            )
        ).scalar_one()
        decisions = (
            await uow.session.execute(
                text(
                    "SELECT count(*) FROM audit_events "
                    "WHERE action = 'record_gate_decision' AND target_id = :g"
                ),
                {"g": gate_id},
            )
        ).scalar_one()
    return reports, decisions


_NO_NOTES = object()


@pytest.mark.parametrize(
    "notes",
    [_NO_NOTES, None, "", "   ", "\t\n "],
    ids=["no notes sent", "null", "empty", "spaces", "tab and newline"],
)
async def test_a_waiver_with_no_reason_is_refused_and_writes_nothing(
    client: TestClient, register_actor, notes
):
    """Refused 422 before readiness is read. The finding is raised after the
    page's report, so a recompute would store a new report (and answer
    READINESS_CHANGED): the report count staying put shows the refusal came
    first. The key is released, so the same key with a reason is a new
    request."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    _generate(client, headers, tender_id)
    await _critical_finding(tender_id)
    before = await _written(tender_id, gate_id)
    key = str(uuid.uuid4())
    body = {"waive": True} if notes is _NO_NOTES else {"waive": True, "notes": notes}

    refused = client.post(
        f"/gates/{gate_id}/decision",
        json={"decision": "approve", **body},
        headers={**headers, "Idempotency-Key": key},
    )

    assert refused.status_code == 422, refused.text
    error = refused.json()["error"]
    assert error["code"] == "WAIVER_REASON_REQUIRED"
    assert error["message"] == (
        "A waiver needs a reason. Say in the notes why this bid goes ahead with open blockers."
    )
    assert await _written(tender_id, gate_id) == before, "no report stored, no decision written"
    gate = await _gate(gate_id)
    assert gate is not None and (gate.status, gate.decision_payload) == ("pending", None)

    # The same key again, now with a reason: it runs (the first answer is
    # READINESS_CHANGED, since the finding is newer than the page's report).
    with_reason = _decide_with_key(client, headers, gate_id, key, waive=True)
    assert with_reason.status_code == 409, with_reason.text
    assert with_reason.json()["error"]["code"] == "READINESS_CHANGED"


async def test_a_waiver_with_a_reason_records_the_reason_the_report_and_the_words(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    finding_id = await _critical_finding(tender_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    shown = _generate(client, headers, tender_id)
    reason = "  The client accepted this in writing on 2 December.  "

    response = _decide(client, headers, gate_id, waive=True, notes=reason)

    assert response.status_code == 200, response.text
    gate = await _gate(gate_id)
    assert gate is not None
    payload = gate.decision_payload
    assert (payload["waived"], payload["notes"]) == (True, reason), "notes are stored as sent"
    # Which report was approved: the one the page showed.
    assert payload["readiness_report_id"] == shown["id"]
    assert isinstance(payload["readiness_generation"], int)
    # The waived blocker with the words the approver was shown. A report
    # stores no sentence, so this copy is the record of them.
    (waived,) = payload["waived_blockers"]
    assert (waived["category"], waived["target_id"]) == (
        readiness_service.CRITICAL_REDTEAM_FINDING,
        str(finding_id),
    )
    assert waived["title"] == "Critical problem open in the proposal"
    assert waived["message"] == (
        "Open problem: a mandatory requirement the proposal does not answer. Resolve it on "
        "the Final check page."
    )
    assert waived == shown["blockers"][0], "the same blocker the page served"
    async with UnitOfWork() as uow:
        after = (
            await uow.session.execute(
                text(
                    "SELECT after FROM audit_events "
                    "WHERE action = 'record_gate_decision' AND target_id = :g"
                ),
                {"g": gate_id},
            )
        ).scalar_one()
    assert after["readiness_report_id"] == shown["id"]
    assert after["readiness_generation"] == payload["readiness_generation"]
    assert after["waived_blockers"] == payload["waived_blockers"]
    # The answer serves the decision as it was recorded.
    assert response.json()["decision_payload"]["readiness_report_id"] == shown["id"]


async def test_an_approval_with_nothing_to_waive_records_the_report_too(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    shown = _generate(client, headers, tender_id)

    response = _decide(client, headers, gate_id)

    assert response.status_code == 200, response.text
    gate = await _gate(gate_id)
    assert gate is not None
    assert gate.decision_payload["readiness_report_id"] == shown["id"]
    assert gate.decision_payload["waived"] is False
    assert "waived_blockers" not in gate.decision_payload


async def test_sign_off_records_signed_version(client: TestClient, register_actor):
    """PR 59 (section 6): B11 builds the pack only when the bid has not
    changed since sign-off, so the sign-off must say which version it
    signed. It records the report, and the report is of the bid's version at
    the decision: a send-back after this point would move it."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    shown = _generate(client, headers, tender_id)

    response = _decide(client, headers, gate_id)

    assert response.status_code == 200, response.text
    gate = await _gate(gate_id)
    assert gate is not None
    assert gate.decision_payload["readiness_report_id"] == shown["id"]
    async with UnitOfWork() as uow:
        signed = (
            await uow.session.execute(
                text("SELECT tender_state_version FROM readiness_reports WHERE id = :r"),
                {"r": shown["id"]},
            )
        ).scalar_one()
    assert signed == shown["tender_state_version"] == await _version(tender_id)


async def test_a_waiver_with_no_reason_is_refused_on_a_ready_bid_too(
    client: TestClient, register_actor
):
    """The caller asked to waive. Whether there is anything to waive is only
    known after the recompute, and the rule does not depend on it."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    assert _generate(client, headers, tender_id)["ready"] is True

    refused = _decide(client, headers, gate_id, waive=True, notes=" ")

    assert refused.status_code == 422, refused.text
    assert refused.json()["error"]["code"] == "WAIVER_REASON_REQUIRED"
    gate = await _gate(gate_id)
    assert gate is not None and gate.status == "pending"


async def test_waive_is_ignored_where_there_is_no_waiver(client: TestClient, register_actor):
    """The rule is the final gate's approval's. A final gate's rejection and
    another gate's approval ignore `waive`, as they always have, with or
    without notes."""
    headers, _, org_id = register_actor()
    final_tender = _tender(client, headers, org_id)
    final_gate = await _final_gate(final_tender)
    other_tender = _tender(client, headers, org_id)
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=other_tender, prompt_bundle_version="test", model_config={}
        )
        review_gate = uuid.uuid4()
        await uow.gates.create(
            gate_id=review_gate,
            tender_id=other_tender,
            workflow_run_id=run.id,
            gate_key="requirement_review:plan-0",
            gate_type="requirement_review",
            request_payload=build_gate_payload(
                review_gate,
                "requirement_review",
                run.id,
                targets=[],
                summary=await gate_summary_service.requirement_review_summary(uow, other_tender),
            ),
        )
        await uow.commit()

    rejected = client.post(
        f"/gates/{final_gate}/decision",
        json={"decision": "reject", "waive": True},
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )
    approved = client.post(
        f"/gates/{review_gate}/decision",
        json={"decision": "approve", "waive": True},
        headers={**headers, "Idempotency-Key": str(uuid.uuid4())},
    )

    assert rejected.status_code == 200, rejected.text
    assert approved.status_code == 200, approved.text
    for gate_id in (final_gate, review_gate):
        gate = await _gate(gate_id)
        assert gate is not None and gate.decision_payload["waived"] is False
        assert "readiness_report_id" not in gate.decision_payload


async def test_a_report_hashed_before_this_change_refuses_the_first_approval_once(
    client: TestClient, register_actor
):
    """A final gate that was pending when the hash's definition changed. Its
    bid's latest report holds a hash with no "v2:" prefix, which no report
    computed now can equal, so the approval's recompute stores a new row and
    is refused READINESS_CHANGED; that row is then current and the next
    approval goes through. Nothing about the bid changed in between."""
    headers, _, org_id = register_actor()
    tender_id = _tender(client, headers, org_id)
    await add_parsed_document(tender_id)
    await project_and_review(tender_id)
    gate_id = await _final_gate(tender_id)
    today = _generate(client, headers, tender_id)
    assert today["ready"] is True
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get_for_update(tender_id)
        assert tender is not None
        # The same content under the old definition's hash (64 hex
        # characters), stored last so it is the current report.
        old = await uow.readiness.upsert_report(
            tender_id,
            tender.state_version,
            uuid.uuid4().hex + uuid.uuid4().hex,
            today["counts"],
            [],
            True,
        )
        await uow.commit()
    assert client.get(f"/tenders/{tender_id}/readiness", headers=headers).json()["id"] == str(
        old.id
    )

    first = _decide(client, headers, gate_id)
    second = _decide(client, headers, gate_id)

    assert first.status_code == 409, first.text
    assert first.json()["error"]["code"] == "READINESS_CHANGED"
    assert second.status_code == 200, second.text
    gate = await _gate(gate_id)
    assert gate is not None and gate.status == "approved"
    assert gate.decision_payload["readiness_report_id"] == today["id"]
