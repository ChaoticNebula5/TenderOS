"""Which file types each upload route takes.

Only the employee master import can read a .csv. Every other upload used to
accept one, and it then failed to parse and blocked the bid's run. Each
route says which types it takes, and the others answer 415 at the upload,
in the sentence they already had. Every value is fake.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from tenderos_api.main import app
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.unit_of_work import UnitOfWork

CSV = ("rates.csv", b"Name\r\nDana\r\n", "text/csv")
REFUSAL = "Unsupported file type '.csv'. Allowed: .pdf, .docx, .xlsx"
LIBRARY = "/organizations/{org_id}/knowledge"
IMPORTS = LIBRARY + "/import-batches"
MASTER = IMPORTS + "/employee-master"
# Every other upload route, written by hand, with the form field its file is
# in. test_every_upload_route_is_here holds the list to the app's routes.
OTHERS = {
    "/tenders/{tender_id}/documents": "file",
    "/documents/{document_id}/replacement": "file",
    IMPORTS + "/certifications": "file",
    IMPORTS + "/resumes": "files",
    LIBRARY + "/documents": "file",
    "/employees/{knowledge_item_id}/resume": "file",
}


def _multipart_routes() -> set[str]:
    return {
        path
        for path, methods in app.openapi()["paths"].items()
        for operation in methods.values()
        if "multipart/form-data" in operation.get("requestBody", {}).get("content", {})
    }


def test_every_upload_route_is_here():
    assert _multipart_routes() == {MASTER, *OTHERS}


async def _documents() -> int:
    async with UnitOfWork() as uow:
        return (await uow.session.execute(select(func.count()).select_from(Document))).scalar_one()


async def _ids(client: TestClient, headers: dict, org_id: str) -> dict[str, str]:
    """A bid with one document, and an employee, for the routes that name one."""
    tender = client.post(
        f"/organizations/{org_id}/tenders", json={"name": "Upload bid"}, headers=headers
    )
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="rfp",
            filename="rfp.pdf",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/pdf",
            file_size_bytes=10,
            tender_id=uuid.UUID(tender.json()["id"]),
        )
        item, _ = await uow.knowledge.create_employee(
            organization_id=uuid.UUID(org_id),
            name="Dana Whitfield",
            content_fingerprint=uuid.uuid4().hex,
            title="Dana Whitfield",
        )
        await uow.commit()
    return {
        "org_id": org_id,
        "tender_id": tender.json()["id"],
        "document_id": str(document.id),
        "knowledge_item_id": str(item.id),
    }


@pytest.mark.asyncio
async def test_a_csv_is_taken_for_the_employee_master_and_refused_everywhere_else(
    client: TestClient, register_actor
):
    headers, _, org_id = register_actor()
    ids = await _ids(client, headers, org_id)
    before = await _documents()

    for path, field in OTHERS.items():
        refused = client.post(path.format(**ids), files=[(field, CSV)], headers=headers)
        assert refused.status_code == 415, f"{path}: {refused.text}"
        assert refused.json() == {"detail": REFUSAL}, path
    assert await _documents() == before, "a refused file must leave nothing"

    taken = client.post(MASTER.format(**ids), files={"file": CSV}, headers=headers)
    assert taken.status_code == 202, taken.text
    assert taken.json()["import_type"] == "employee_master_csv"
