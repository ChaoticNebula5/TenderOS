"""PR 57: who may give a bid's document which kind (PATCH /documents/{id},
and the `kind` field on upload).

The rule, written out here by hand and never read from rbac.py or from
redaction.DOCUMENT_RULES, so a wrong change to either fails here:

- the route is for the roles that upload (upload_client_docs);
- anyone of those may set any settable kind, EXCEPT away from a kind not
  every member can open (the pricing workbook, a resume, the employee
  file): that change would open the file to everyone, so the caller must be
  able to open it now. The check is on the kind the document HAS, not the
  one asked for;
- the kind it already has writes nothing.

One document for each role, each kind it has and each kind asked for: 7
roles by 10 by 10. A second, small check holds the hand-written tables
against the two source tables, so a rule change has to be made twice.
"""

import hashlib
import io
import uuid
from itertools import product

import pytest
from botocore.exceptions import ClientError
from fastapi.testclient import TestClient
from file_world import ROLES, FileWorld, build_file_world
from sqlalchemy import select
from tenderos_api.redaction import DOCUMENT_RULES
from tenderos_backend.core.document_kinds import BID_SETTABLE_KINDS
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.session import get_session
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.policies.rbac import ACTION_ROLES
from tenderos_backend.domain.services import operation_service

pytestmark = pytest.mark.asyncio

KINDS = (
    "amendment",
    "annexure",
    "bidder_document",
    "certification_documents",
    "clarification",
    "employee_master",
    "pricing_workbook",
    "resume",
    "rfp",
    "unclassified",
)
UPLOADERS = frozenset(
    {"admin", "bid_manager", "commercial_reviewer", "proposal_writer", "solution_architect"}
)
PRICING = frozenset({"admin", "approver", "bid_manager", "commercial_reviewer"})
PERSONAL = frozenset({"admin", "bid_manager", "solution_architect", "talent_reviewer"})
# kind -> (the roles that can open it, the word a refusal carries)
NEED_TO_KNOW: dict[str, tuple[frozenset[str], str]] = {
    "employee_master": (PERSONAL, "personal_details"),
    "pricing_workbook": (PRICING, "pricing"),
    "resume": (PERSONAL, "personal_details"),
}

KIND_ACTION = "document_kind_change"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


async def test_the_hand_written_tables_are_the_code_s_own():
    """Written twice on purpose: a change to who uploads, who reads pricing
    or personal details, or which kinds are need-to-know or settable, has to
    be made here too."""
    assert set(KINDS) == set(BID_SETTABLE_KINDS)
    assert frozenset(role.value for role in ACTION_ROLES["upload_client_docs"]) == UPLOADERS
    assert frozenset(role.value for role in ACTION_ROLES["view_pricing"]) == PRICING
    assert frozenset(role.value for role in ACTION_ROLES["view_personal_details"]) == PERSONAL
    every_member = frozenset(role.value for role in Role)
    restricted = {
        kind
        for kind in KINDS
        if frozenset(r.value for r in ACTION_ROLES[DOCUMENT_RULES[kind][0]]) != every_member
    }
    assert restricted == set(NEED_TO_KNOW)


async def _bid_documents(world: FileWorld, kinds: list[str], filename: str) -> list[str]:
    """One document of each kind on the bid, in order. Written through the
    repository so the test chooses the kind; nobody has set it."""
    ids: list[str] = []
    async with UnitOfWork() as uow:
        for kind in kinds:
            document = await uow.documents.create(
                tender_id=uuid.UUID(world.tender_id),
                organization_id=None,
                side="client",
                doc_type=kind,
                filename=filename,
                mime_type=XLSX,
                file_size_bytes=10,
                storage_key=f"test/{uuid.uuid4().hex}/file",
                sha256=uuid.uuid4().hex,
            )
            ids.append(str(document.id))
        await uow.commit()
    return ids


async def _bid_document(world: FileWorld, kind: str, filename: str = "sheet.xlsx") -> str:
    return (await _bid_documents(world, [kind], filename))[0]


async def _stored(document_ids: list[str]) -> dict[str, Document]:
    async with get_session() as session:
        result = await session.execute(
            select(Document).where(Document.id.in_([uuid.UUID(d) for d in document_ids]))
        )
        return {str(document.id): document for document in result.scalars().all()}


async def _kind_rows(document_ids: list[str] | None = None) -> list[AuditEvent]:
    async with get_session() as session:
        query = select(AuditEvent).where(AuditEvent.action == KIND_ACTION)
        if document_ids is not None:
            query = query.where(AuditEvent.target_id.in_([uuid.UUID(d) for d in document_ids]))
        result = await session.execute(query.order_by(AuditEvent.created_at, AuditEvent.id))
        return list(result.scalars().all())


def _patch(client: TestClient, world: FileWorld, role: str, document_id: str, kind: str):
    return client.patch(
        f"/documents/{document_id}", json={"doc_type": kind}, headers=world.headers[role]
    )


async def test_every_role_against_every_kind_it_has_and_every_kind_asked_for(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    cases = list(product(ROLES, KINDS, KINDS))
    assert len(cases) == 700
    # A .xlsx name, so the pricing workbook is a kind this file can be given
    # and the only thing that can refuse a change is who is asking.
    documents = await _bid_documents(world, [old for _role, old, _new in cases], "sheet.xlsx")

    problems: list[str] = []
    changed: dict[str, tuple[str, str, str]] = {}
    untouched: dict[str, str] = {}
    for (role, old, new), document_id in zip(cases, documents, strict=True):
        response = _patch(client, world, role, document_id, new)
        label = f"{role}: {old} -> {new}"
        if role not in UPLOADERS:
            untouched[document_id] = old
            if response.status_code != 403:
                problems.append(f"{label}: a role that cannot upload got {response.status_code}")
            elif "restricted_to" in response.text or "DOCUMENT_RESTRICTED" in response.text:
                problems.append(f"{label}: the refusal says who can open the file")
            continue
        if old == new:
            untouched[document_id] = old
            if response.status_code != 200 or response.json()["doc_type"] != old:
                problems.append(f"{label}: the same kind should answer 200, unchanged")
            elif response.json()["kind_set_by"] is not None:
                problems.append(f"{label}: the same kind recorded a setter")
            continue
        opens, word = NEED_TO_KNOW.get(old, (frozenset(ROLES), None))
        if role not in opens:
            untouched[document_id] = old
            if response.status_code != 403:
                problems.append(f"{label}: expected 403, got {response.status_code}")
                continue
            error = response.json()["error"]
            if error["code"] != "DOCUMENT_RESTRICTED":
                problems.append(f"{label}: code {error['code']}")
            if error.get("details") != {"restricted_to": word}:
                problems.append(f"{label}: details {error.get('details')}, expected {word}")
            continue
        changed[document_id] = (role, old, new)
        if response.status_code != 200:
            problems.append(f"{label}: expected 200, got {response.status_code} {response.text}")
            continue
        body = response.json()
        if body["doc_type"] != new:
            problems.append(f"{label}: answered kind {body['doc_type']}")
        if body["kind_set_by"] != world.user_ids[role] or body["kind_set_at"] is None:
            problems.append(f"{label}: who set the kind is {body['kind_set_by']}")
        if body["kind_set_by_name"] != "Route Test User":
            problems.append(f"{label}: the setter's name is {body['kind_set_by_name']}")
    assert problems == [], f"{len(problems)} problems:\n" + "\n".join(problems[:40])

    # What is stored, read back in one query: a refused or same-kind request
    # changed nothing and recorded nobody; an allowed one stored the kind
    # and who set it.
    stored = await _stored(documents)
    for document_id, old in untouched.items():
        row = stored[document_id]
        assert (row.doc_type, row.kind_set_by, row.kind_set_at) == (old, None, None), document_id
    for document_id, (role, _old, new) in changed.items():
        row = stored[document_id]
        assert row.doc_type == new
        assert str(row.kind_set_by) == world.user_ids[role]
        assert row.kind_set_at is not None

    # The record: exactly one row per change, by the person who made it,
    # with the two kinds; none for a refusal or for the same kind.
    rows = await _kind_rows()
    assert len(rows) == len(changed)
    by_document = {str(row.target_id): row for row in rows}
    assert set(by_document) == set(changed)
    for document_id, (role, old, new) in changed.items():
        row = by_document[document_id]
        assert (row.actor_type, row.actor_id) == ("user", world.user_ids[role])
        assert (row.before, row.after) == ({"doc_type": old}, {"doc_type": new})
        assert str(row.tender_id) == world.tender_id
        assert row.event_metadata == {
            "requirements_marked": 0,
            "requirements_cleared": 0,
            "amount_unit_cleared": False,
            "older_versions_closed": 0,
        }

    # The counts the table implies, so the loop above cannot pass by taking
    # one branch for everything: 5 uploaders by 90 changes, less the
    # changes away from a kind the role cannot open.
    refused = sum(
        1
        for role, old, new in cases
        if role in UPLOADERS and old != new and role not in NEED_TO_KNOW.get(old, (ROLES, ""))[0]
    )
    assert refused == 54
    assert len(changed) == 5 * 90 - refused


async def test_the_same_kind_twice_is_recorded_once(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id = await _bid_document(world, "annexure")

    first = _patch(client, world, "bid_manager", document_id, "bidder_document")
    assert first.status_code == 200, first.text
    second = _patch(client, world, "proposal_writer", document_id, "bidder_document")
    assert second.status_code == 200, second.text

    # The second click changed nothing: the first person is still who set
    # it, at the same time, and there is one row.
    assert second.json()["kind_set_by"] == world.user_ids["bid_manager"]
    assert second.json()["kind_set_at"] == first.json()["kind_set_at"]
    assert len(await _kind_rows([document_id])) == 1


async def test_a_kind_that_cannot_be_given_is_refused_and_nothing_changes(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    pdf = await _bid_document(world, "rfp", "tender.pdf")
    sheet = await _bid_document(world, "annexure", "sheet.xlsx")

    refused = [
        (pdf, "capability_statement"),  # the library's import, not a bid's kind
        (pdf, "site_photographs"),  # not a kind the code knows
        (pdf, ""),
        (pdf, "RFP"),  # kinds are exact
        (pdf, "pricing_workbook"),  # the pricing reader opens only .xlsx
    ]
    for document_id, kind in refused:
        response = _patch(client, world, "admin", document_id, kind)
        assert response.status_code == 422, (kind, response.text)
        assert response.json()["error"]["code"] == "DOCUMENT_KIND_INVALID", kind
    # The same kind on a file the reader opens is given.
    assert _patch(client, world, "admin", sheet, "pricing_workbook").status_code == 200

    assert (await _stored([pdf]))[pdf].doc_type == "rfp"
    assert await _kind_rows([pdf]) == []


async def test_a_kind_no_rule_names_can_be_left_by_nobody(
    client: TestClient, register_actor, add_member_with_role
):
    """A stored kind is free text. A document whose kind the code does not
    know is opened by nobody (PR 54), so nobody may change it either: the
    change would open a file nobody was allowed to see."""
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id = await _bid_document(world, "site_photographs")
    for role in sorted(UPLOADERS):
        response = _patch(client, world, role, document_id, "annexure")
        assert response.status_code == 403, role
        error = response.json()["error"]
        assert (error["code"], error["details"]) == (
            "DOCUMENT_RESTRICTED",
            {"restricted_to": "nobody"},
        )
    assert (await _stored([document_id]))[document_id].doc_type == "site_photographs"


async def test_a_library_document_and_a_missing_one_are_not_found(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    async with UnitOfWork() as uow:
        library = await uow.documents.create(
            tender_id=None,
            organization_id=uuid.UUID(world.org_id),
            side="company",
            doc_type="resume",
            filename="resume.pdf",
            mime_type="application/pdf",
            file_size_bytes=10,
            storage_key=f"test/{uuid.uuid4().hex}/file",
            sha256=uuid.uuid4().hex,
        )
        await uow.commit()
    # A library document's kind is the route it was imported by.
    response = _patch(client, world, "admin", str(library.id), "bidder_document")
    assert response.status_code == 404, response.text
    assert (await _stored([str(library.id)]))[str(library.id)].doc_type == "resume"
    assert _patch(client, world, "admin", str(uuid.uuid4()), "rfp").status_code == 404


async def test_someone_outside_the_organization_changes_nothing(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    outsider, _, _ = register_actor(email=f"{uuid.uuid4()}@example.com", org_name="Another Org")
    document_id = await _bid_document(world, "pricing_workbook")
    response = client.patch(
        f"/documents/{document_id}", json={"doc_type": "annexure"}, headers=outsider
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "ORG_ACCESS_DENIED"
    assert "restricted_to" not in response.text
    assert (await _stored([document_id]))[document_id].doc_type == "pricing_workbook"


async def _running_task(world: FileWorld, task_type: str, input_refs: dict) -> uuid.UUID:
    async with UnitOfWork() as uow:
        run = await uow.workflow.create_run(
            tender_id=uuid.UUID(world.tender_id), prompt_bundle_version="test", model_config={}
        )
        task = await uow.workflow.create_task(
            workflow_run_id=run.id,
            task_key=f"{task_type}:plan-0",
            task_type=task_type,
            assigned_agent=task_type,
            priority=1,
            input_refs=input_refs,
        )
        assert await uow.workflow.mark_task_running(task.id) is True
        await uow.commit()
        return run.id


async def test_a_document_an_extraction_is_reading_keeps_its_kind_until_it_finishes(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    on_the_list = await _bid_document(world, "rfp", "tender.pdf")
    beside_it = await _bid_document(world, "annexure", "annex.docx")
    run_id = await _running_task(world, "requirement_extraction", {"document_ids": [on_the_list]})

    response = _patch(client, world, "admin", on_the_list, "bidder_document")
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "DOCUMENT_BEING_READ"
    assert (await _stored([on_the_list]))[on_the_list].doc_type == "rfp"
    # A document the extraction did not list is not being read.
    assert _patch(client, world, "admin", beside_it, "bidder_document").status_code == 200

    async with UnitOfWork() as uow:
        await uow.workflow.update_run_status(run_id, "cancelled")
        await uow.commit()
    assert _patch(client, world, "admin", on_the_list, "bidder_document").status_code == 200


async def test_a_running_pricing_check_holds_changes_to_and_from_a_workbook(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    workbook = await _bid_document(world, "pricing_workbook")
    sheet = await _bid_document(world, "annexure")
    other = await _bid_document(world, "annexure", "annex.docx")

    # The operation a person starts: queued or running, it has listed, or
    # will list, the bid's workbooks.
    requested = await operation_service.request_operation(
        uuid.UUID(world.org_id),
        uuid.UUID(world.tender_id),
        "commercial_validation",
        uuid.UUID(world.user_ids["admin"]),
    )
    for document_id, kind in ((workbook, "annexure"), (sheet, "pricing_workbook")):
        response = _patch(client, world, "admin", document_id, kind)
        assert response.status_code == 409, response.text
        assert response.json()["error"]["code"] == "PRICING_CHECK_RUNNING"
    # A change that neither starts nor ends at a workbook is not held.
    assert _patch(client, world, "admin", other, "bidder_document").status_code == 200

    # The operation ends (here as one never dispatched does): nothing holds
    # the workbook any more.
    async with UnitOfWork() as uow:
        assert await uow.operations.fail_undispatched(requested.operation.id) is True
        await uow.commit()
    assert _patch(client, world, "admin", workbook, "annexure").status_code == 200


async def test_the_runs_own_pricing_step_holds_them_too(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    workbook = await _bid_document(world, "pricing_workbook")
    run_id = await _running_task(world, "commercial_validation", {})

    response = _patch(client, world, "admin", workbook, "annexure")
    assert response.status_code == 409, response.text
    assert response.json()["error"]["code"] == "PRICING_CHECK_RUNNING"

    async with UnitOfWork() as uow:
        await uow.workflow.update_run_status(run_id, "cancelled")
        await uow.commit()
    assert _patch(client, world, "admin", workbook, "annexure").status_code == 200


async def test_the_bids_history_shows_the_change_to_every_member_without_the_kinds(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id = await _bid_document(world, "pricing_workbook", "prices.xlsx")
    assert _patch(client, world, "commercial_reviewer", document_id, "annexure").status_code == 200

    for role in ROLES:
        response = client.get(f"/tenders/{world.tender_id}/history", headers=world.headers[role])
        assert response.status_code == 200, response.text
        text = response.text
        assert "document_kind_changed" in text, role
        assert "prices.xlsx" in text, role
        # The key, the actor, the time and the file name. Never the values.
        assert "pricing_workbook" not in text and "annexure" not in text, role


async def test_processing_a_document_again_is_its_own_line_and_never_a_second_added(
    client: TestClient, register_actor, add_member_with_role
):
    """Until PR 57 a reprocess wrote the upload's action, so the bid's
    history said the document was added once more each time."""
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id = await _bid_document(world, "rfp", "tender.pdf")

    for _ in range(2):
        response = client.post(
            f"/documents/{document_id}/reprocess", headers=world.headers["bid_manager"]
        )
        assert response.status_code == 202, response.text

    async with get_session() as session:
        result = await session.execute(
            select(AuditEvent.action).where(AuditEvent.target_id == uuid.UUID(document_id))
        )
        actions = list(result.scalars().all())
    # The document was written through the repository, so it has no upload
    # row of its own: every row here is a reprocess's.
    assert actions == ["document_reprocess", "document_reprocess"]

    for role in ROLES:
        response = client.get(f"/tenders/{world.tender_id}/history", headers=world.headers[role])
        assert response.status_code == 200, response.text
        counts: dict[str, int] = {}
        for entry in response.json()["entries"]:
            for key, count in entry["counts"].items():
                counts[key] = counts.get(key, 0) + count
        assert counts.get("document_processed_again") == 2, role
        assert "document_added" not in counts, role


# --- the upload's `kind` field ----------------------------------------------

_PDF = b"%PDF-1.7\nkind test\n%%EOF\n"


def _upload(client: TestClient, world: FileWorld, role: str, name: str, content: bytes, **form):
    return client.post(
        f"/tenders/{world.tender_id}/documents",
        files={"file": (name, io.BytesIO(content), "application/pdf")},
        data=form,
        headers=world.headers[role],
    )


async def test_an_upload_with_a_kind_stores_it_and_who_chose_it(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)

    chosen = _upload(
        client, world, "proposal_writer", "brochure.pdf", _PDF + b"a", kind="bidder_document"
    )
    assert chosen.status_code == 202, chosen.text
    body = chosen.json()
    assert body["doc_type"] == "bidder_document"
    assert body["kind_set_by"] == world.user_ids["proposal_writer"]
    assert body["kind_set_at"] is not None
    # Not read for requirements: the kind decides, from the first moment.
    assert body["extraction_state"] in ("not_parsed", "not_a_requirement_source")

    # Without the field, and with it empty, TenderOS guesses and records
    # nobody.
    for extra, content in (({}, _PDF + b"b"), ({"kind": ""}, _PDF + b"c")):
        guessed = _upload(client, world, "proposal_writer", "tender.pdf", content, **extra)
        assert guessed.status_code == 202, guessed.text
        assert guessed.json()["doc_type"] == "rfp"
        assert (guessed.json()["kind_set_by"], guessed.json()["kind_set_at"]) == (None, None)

    # A need-to-know kind may be chosen by anyone who uploads: choosing it
    # closes the file, it does not open one.
    resume = _upload(client, world, "proposal_writer", "cv.pdf", _PDF + b"d", kind="resume")
    assert resume.status_code == 202, resume.text
    assert resume.json()["doc_type"] == "resume"
    blocked = client.get(
        f"/documents/{resume.json()['id']}/file", headers=world.headers["proposal_writer"]
    )
    assert blocked.status_code == 403


async def test_an_upload_with_a_kind_that_cannot_be_given_stores_nothing(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    for index, kind in enumerate(("capability_statement", "site_photographs", "pricing_workbook")):
        content = _PDF + bytes([65 + index])
        response = _upload(client, world, "admin", "tender.pdf", content, kind=kind)
        assert response.status_code == 422, (kind, response.text)
        assert response.json()["error"]["code"] == "DOCUMENT_KIND_INVALID", kind
        # Refused before the file is stored: no object under the key the
        # upload would have written.
        key = f"tenders/{world.tender_id}/{hashlib.sha256(content).hexdigest()}/tender.pdf"
        with pytest.raises(ClientError):
            await storage.get(key)

    listed = client.get(f"/tenders/{world.tender_id}/documents", headers=world.headers["admin"])
    assert listed.json() == []

    # The control: the same upload with a kind it can be given is stored
    # under that key, so the check above reads the right place.
    content = _PDF + b"Z"
    stored = _upload(client, world, "admin", "tender.pdf", content, kind="annexure")
    assert stored.status_code == 202, stored.text
    key = f"tenders/{world.tender_id}/{hashlib.sha256(content).hexdigest()}/tender.pdf"
    assert await storage.get(key) == content
