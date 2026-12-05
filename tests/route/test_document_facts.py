"""PR 54 (decision 0150): what a document read says beside the row itself.

- extraction_state, parts_total and parts_unread: over the bid readiness is
  pinned on (tests/six_state_bid.py), every document reads the state the
  table below says, in the list and alone, and the documents readiness
  blocks sign-off on are exactly those whose state is a blocking one.
- being_read: true for the documents on the running extraction's list, and
  only while it runs. The state does not change meanwhile.
- A library document has no extraction state.
- uploaded_by and uploaded_by_name: the person whose request stored the
  file; a second upload of the same bytes keeps the first; a resume
  replaced names the replacer; an id with no user row names nobody.
- failure_code and failure_message: one of the fixed codes and its fixed
  sentence, only while the parse is failed. The exception's own text is
  stored nowhere and served nowhere.
"""

import io
import uuid

import docx
import pytest
from fastapi.testclient import TestClient
from six_state_bid import build_six_state_bid
from sqlalchemy import text
from tenderos_backend.core.document_kinds import EXTRACTION_STATES_BLOCKING
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain import ingestion_failures
from tenderos_backend.domain.services import document_service, readiness_service
from tenderos_worker.jobs import ingestion as ingestion_job
from tenderos_worker.jobs.ingestion import parse_and_embed_document

pytestmark = pytest.mark.asyncio

DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

# name in six_state_bid -> (extraction_state, parts_total, parts_unread)
STATES = {
    "read": ("read", 1, 0),
    "partly_read": ("partly_read", 2, 1),
    "partly_read_amendment": ("partly_read", 2, 1),
    "not_read": ("not_read", 1, 1),
    "not_read_amendment": ("not_read", 1, 1),
    "no_text": ("no_text", 0, 0),
    # A kind extraction never reads has no parts to count.
    "not_a_requirement_source": ("not_a_requirement_source", None, None),
    "failed": ("not_parsed", 0, 0),
    "queued": ("not_parsed", 0, 0),
}


def _bid(client: TestClient, register_actor, name: str = "Facts Bid"):
    headers, user_id, org_id = register_actor(display_name="Asha Rao")
    tender = client.post(f"/organizations/{org_id}/tenders", json={"name": name}, headers=headers)
    assert tender.status_code == 201, tender.text
    return headers, user_id, org_id, tender.json()["id"]


def _docx_bytes(words: str) -> bytes:
    document = docx.Document()
    document.add_paragraph(words)
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()


def _facts(document: dict) -> tuple:
    return (document["extraction_state"], document["parts_total"], document["parts_unread"])


async def test_every_document_reads_its_state_and_readiness_blocks_on_the_same_ones(
    client: TestClient, register_actor, monkeypatch
):
    headers, _user_id, org_id, tender_id = _bid(client, register_actor)
    _, _, ids = await build_six_state_bid(
        monkeypatch, bid=(uuid.UUID(org_id), uuid.UUID(tender_id))
    )
    assert set(ids) == set(STATES)
    names = {str(document_id): name for name, document_id in ids.items()}

    listed = client.get(f"/tenders/{tender_id}/documents", headers=headers)
    assert listed.status_code == 200, listed.text
    by_name = {names[document["id"]]: document for document in listed.json()}
    assert {name: _facts(document) for name, document in by_name.items()} == STATES
    assert all(document["being_read"] is False for document in by_name.values())

    # Alone, a document reads exactly as it does in the list.
    for name, document in by_name.items():
        single = client.get(f"/documents/{document['id']}", headers=headers)
        assert single.status_code == 200, single.text
        assert single.json() == document, name

    # Readiness and the document reads cannot disagree: it holds the bid on
    # exactly the documents whose state is a blocking one.
    result = await readiness_service.evaluate_readiness(uuid.UUID(tender_id))
    blocked = {
        names[blocker["target_id"]]
        for blocker in result.blockers
        if blocker["category"] == readiness_service.DOCUMENT_NOT_EXTRACTED
    }
    assert blocked == {
        name for name, (state, _, _) in STATES.items() if state in EXTRACTION_STATES_BLOCKING
    }
    assert blocked == {
        "no_text",
        "not_read",
        "not_read_amendment",
        "partly_read",
        "partly_read_amendment",
    }


async def test_being_read_names_the_running_extractions_documents_and_only_while_it_runs(
    client: TestClient, register_actor, monkeypatch
):
    headers, _user_id, org_id, tender_id = _bid(client, register_actor)
    _, _, ids = await build_six_state_bid(
        monkeypatch, bid=(uuid.UUID(org_id), uuid.UUID(tender_id))
    )
    on_the_list = {str(ids["not_read"]), str(ids["partly_read"])}

    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=uuid.UUID(tender_id), prompt_bundle_version="test", model_config={}
        )
        task = await uow.workflow.create_task(
            workflow_run_id=run.id,
            task_key="requirement_extraction:plan-0",
            task_type="requirement_extraction",
            assigned_agent="requirement_extraction",
            priority=1,
            input_refs={"document_ids": sorted(on_the_list)},
        )
        # Another task of the same run, running throughout, that names a
        # document of its own: only the extraction's list counts.
        other = await uow.workflow.create_task(
            workflow_run_id=run.id,
            task_key="compliance_analysis:plan-0",
            task_type="compliance_analysis",
            assigned_agent="compliance_analysis",
            priority=1,
            input_refs={"document_ids": [str(ids["read"])]},
        )
        assert await uow.workflow.mark_task_running(other.id) is True
        await uow.commit()

    def read() -> dict[str, dict]:
        response = client.get(f"/tenders/{tender_id}/documents", headers=headers)
        assert response.status_code == 200, response.text
        return {document["id"]: document for document in response.json()}

    # Queued, not running yet: nothing is being read.
    assert {d for d, document in read().items() if document["being_read"]} == set()

    async with UnitOfWork() as uow:
        assert await uow.workflow.mark_task_running(task.id) is True
        await uow.commit()
    running = read()
    assert {d for d, document in running.items() if document["being_read"]} == on_the_list
    # A fact about the run, beside the state and never instead of it:
    # nothing is marked read until the task completes.
    assert _facts(running[str(ids["not_read"])]) == STATES["not_read"]
    assert _facts(running[str(ids["partly_read"])]) == STATES["partly_read"]
    single = client.get(f"/documents/{ids['not_read']}", headers=headers)
    assert single.json()["being_read"] is True

    # The run ends, which marks its unfinished tasks skipped in the same
    # transaction: nothing is being read.
    async with UnitOfWork() as uow:
        await uow.workflow.update_run_status(run.id, "cancelled")
        await uow.commit()
    assert {d for d, document in read().items() if document["being_read"]} == set()

    # A task row that says running in a run that has ended. No write
    # produces this today (ending a run skips the task, and a task cannot
    # start in an ended run); a row from before that rule could hold it.
    # The run's status is checked as well as the task's, so it is still
    # not "being read".
    async with get_session() as session:
        await session.execute(
            text("UPDATE workflow_tasks SET status = 'running' WHERE id = :id"), {"id": task.id}
        )
        await session.commit()
        assert (
            await session.scalar(
                text("SELECT status FROM workflow_runs WHERE id = :id"), {"id": run.id}
            )
            == "cancelled"
        )
    assert {d for d, document in read().items() if document["being_read"]} == set()


async def test_a_library_document_has_no_extraction_state(client: TestClient, register_actor):
    headers, user_id, org_id, _tender_id = _bid(client, register_actor)
    document, _ = await document_service.create_document(
        tender_id=None,
        organization_id=uuid.UUID(org_id),
        actor_user_id=uuid.UUID(user_id),
        filename="capability.docx",
        content=_docx_bytes("We build tunnels."),
        mime_type=DOCX,
        side="company",
        doc_type="capability_statement",
    )
    await parse_and_embed_document(str(document.id))

    response = client.get(f"/documents/{document.id}", headers=headers)

    assert response.status_code == 200, response.text
    body = response.json()
    assert (body["parse_status"], body["tender_id"]) == ("parsed", None)
    assert _facts(body) == (None, None, None)
    assert body["being_read"] is False
    # A library upload names its uploader too.
    assert (body["uploaded_by"], body["uploaded_by_name"]) == (user_id, "Asha Rao")


async def test_the_uploader_is_the_person_whose_request_stored_the_file(
    client: TestClient, register_actor, add_member_with_role
):
    admin, admin_id, org_id, tender_id = _bid(client, register_actor)
    email = f"{uuid.uuid4()}@example.com"
    manager, manager_id, _ = register_actor(email=email, display_name="Bilal Khan")
    add_member_with_role(admin, org_id, email, "bid_manager")
    content = _docx_bytes("The bidder must be registered.")
    files = {"file": ("rfp.docx", content, DOCX)}

    uploaded = client.post(f"/tenders/{tender_id}/documents", files=files, headers=manager)
    assert uploaded.status_code == 202, uploaded.text
    document_id = uploaded.json()["id"]
    assert (uploaded.json()["uploaded_by"], uploaded.json()["uploaded_by_name"]) == (
        manager_id,
        "Bilal Khan",
    )

    # The same bytes again, by someone else: the document that exists is
    # returned, and its uploader is still the first person.
    again = client.post(f"/tenders/{tender_id}/documents", files=files, headers=admin)
    assert again.status_code == 200, again.text
    assert again.json()["id"] == document_id
    assert again.json()["uploaded_by"] == manager_id

    # Processing it again does not change who uploaded it.
    reprocessed = client.post(f"/documents/{document_id}/reprocess", headers=admin)
    assert reprocessed.status_code in (200, 202), reprocessed.text
    for path in (f"/documents/{document_id}", f"/tenders/{tender_id}/documents"):
        body = client.get(path, headers=admin).json()
        document = body[0] if isinstance(body, list) else body
        assert (document["uploaded_by"], document["uploaded_by_name"]) == (
            manager_id,
            "Bilal Khan",
        )
    assert admin_id != manager_id

    # The uploader's account is removed: the document stays, with nobody.
    async with get_session() as session:
        await session.execute(
            text("DELETE FROM users WHERE id = :id"), {"id": uuid.UUID(manager_id)}
        )
        await session.commit()
    body = client.get(f"/documents/{document_id}", headers=admin).json()
    assert (body["uploaded_by"], body["uploaded_by_name"]) == (None, None)


async def test_a_replaced_resume_names_the_person_who_replaced_it(
    client: TestClient, register_actor
):
    headers, user_id, org_id, _tender_id = _bid(client, register_actor)
    async with UnitOfWork() as uow:
        item, _employee = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(org_id),
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
        )
        await uow.commit()

    response = client.post(
        f"/employees/{item.id}/resume",
        files={"file": ("resume.docx", _docx_bytes("Dana Whitfield, site lead."), DOCX)},
        headers=headers,
    )
    assert response.status_code == 202, response.text

    resume = client.get(f"/documents/{response.json()['resume_document_id']}", headers=headers)
    assert resume.status_code == 200, resume.text
    assert (resume.json()["uploaded_by"], resume.json()["uploaded_by_name"]) == (
        user_id,
        "Asha Rao",
    )
    assert resume.json()["mime_type"] == DOCX


async def test_an_id_with_no_user_names_nobody(client: TestClient, register_actor):
    headers, _user_id, org_id, tender_id = _bid(client, register_actor)
    document, is_new = await document_service.create_document(
        tender_id=uuid.UUID(tender_id),
        organization_id=uuid.UUID(org_id),
        actor_user_id=uuid.uuid4(),
        filename="rfp.docx",
        content=_docx_bytes("The bidder must be registered."),
        mime_type=DOCX,
    )
    assert is_new is True

    body = client.get(f"/documents/{document.id}", headers=headers).json()

    assert (body["uploaded_by"], body["uploaded_by_name"]) == (None, None)


MARKER = "ZXSTATEMENT INSERT INTO document_chunks [parameters: ('secret-rate-48,75,000',)]"


async def _run_row(document_id: uuid.UUID) -> dict:
    async with get_session() as session:
        result = await session.execute(
            text("SELECT * FROM document_ingestion_runs WHERE document_id = :id"),
            {"id": document_id},
        )
        (row,) = result.mappings().all()
        return dict(row)


async def test_a_failed_parse_serves_a_fixed_reason_and_never_the_exceptions_text(
    client: TestClient, register_actor, monkeypatch
):
    headers, user_id, org_id, tender_id = _bid(client, register_actor)
    document, _ = await document_service.create_document(
        tender_id=uuid.UUID(tender_id),
        organization_id=uuid.UUID(org_id),
        actor_user_id=uuid.UUID(user_id),
        filename="rfp.docx",
        content=_docx_bytes("The bidder must be registered."),
        mime_type=DOCX,
    )
    real_persist = ingestion_job._persist_chunks

    async def persist_fails(*args, **kwargs):
        raise RuntimeError(MARKER)

    # The file is read; storing its chunks fails with a message that quotes
    # a statement, as a database error's does.
    monkeypatch.setattr(ingestion_job, "_persist_chunks", persist_fails)
    with pytest.raises(RuntimeError):
        await parse_and_embed_document(str(document.id))

    run = await _run_row(document.id)
    assert (run["status"], run["error_code"]) == ("failed", "INTERNAL_ERROR")
    assert "error_message" not in run
    assert "ZXSTATEMENT" not in str(run) and "secret-rate" not in str(run)

    for path in (f"/documents/{document.id}", f"/tenders/{tender_id}/documents"):
        response = client.get(path, headers=headers)
        assert response.status_code == 200, response.text
        assert "ZXSTATEMENT" not in response.text and "secret-rate" not in response.text
        assert "RuntimeError" not in response.text
        body = response.json()
        served = body[0] if isinstance(body, list) else body
        assert served["parse_status"] == "failed"
        assert served["failure_code"] == "INTERNAL_ERROR"
        assert served["failure_message"] == ingestion_failures.MESSAGES["INTERNAL_ERROR"]
        assert served["extraction_state"] == "not_parsed"

    # Processed again, and it works: the run keeps no code and the document
    # serves no reason.
    monkeypatch.setattr(ingestion_job, "_persist_chunks", real_persist)
    await document_service.reprocess_document(document.id, uuid.UUID(org_id), uuid.UUID(user_id))
    # Queued again and not parsed yet: the old run row still says failed,
    # and the document, which is no longer failed, serves no reason.
    queued = client.get(f"/documents/{document.id}", headers=headers).json()
    assert queued["parse_status"] != "failed"
    assert (await _run_row(document.id))["status"] == "failed"
    assert (queued["failure_code"], queued["failure_message"]) == (None, None)
    await parse_and_embed_document(str(document.id))
    run = await _run_row(document.id)
    assert (run["status"], run["error_code"]) == ("completed", None)
    served = client.get(f"/documents/{document.id}", headers=headers).json()
    assert (served["parse_status"], served["failure_code"], served["failure_message"]) == (
        "parsed",
        None,
        None,
    )


async def test_each_stage_of_the_parse_gives_its_own_reason(
    client: TestClient, register_actor, monkeypatch
):
    headers, user_id, org_id, tender_id = _bid(client, register_actor)

    async def upload(filename: str, content: bytes) -> uuid.UUID:
        document, _ = await document_service.create_document(
            tender_id=uuid.UUID(tender_id),
            organization_id=uuid.UUID(org_id),
            actor_user_id=uuid.UUID(user_id),
            filename=filename,
            content=content,
            mime_type=None,
        )
        return document.id

    def served(document_id: uuid.UUID) -> tuple:
        body = client.get(f"/documents/{document_id}", headers=headers).json()
        return (body["failure_code"], body["failure_message"])

    # The third stage, processing, is the test above: storing the chunks
    # fails after the file was read, and the code is INTERNAL_ERROR.

    # Reading: the bytes are not the file their name says.
    damaged = await upload("damaged.docx", b"this is not a real docx file at all")
    with pytest.raises(Exception):  # noqa: B017 - whatever the reader raises
        await parse_and_embed_document(str(damaged))
    assert served(damaged) == ("FILE_UNREADABLE", ingestion_failures.MESSAGES["FILE_UNREADABLE"])

    # Reading: a type the parse job has no reader for.
    sheet = await upload("rates.csv", b"item,rate\nsupervision,48\n")
    with pytest.raises(ValueError):
        await parse_and_embed_document(str(sheet))
    assert served(sheet) == ("UNSUPPORTED_TYPE", ingestion_failures.MESSAGES["UNSUPPORTED_TYPE"])

    # Fetching: storage fails before the file is seen.
    lost = await upload("lost.docx", _docx_bytes("Clause 9."))

    async def storage_down(key):
        raise ConnectionError(MARKER)

    monkeypatch.setattr(ingestion_job.storage, "get", storage_down)
    with pytest.raises(ConnectionError):
        await parse_and_embed_document(str(lost))
    assert served(lost) == (
        "STORAGE_UNAVAILABLE",
        ingestion_failures.MESSAGES["STORAGE_UNAVAILABLE"],
    )
