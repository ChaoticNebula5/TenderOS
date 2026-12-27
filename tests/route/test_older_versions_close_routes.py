"""The older versions of a file close with it, through the routes.

A version is opened by its own kind, so a file given a kind only some roles
can open (the price workbook, a CV, the employee list) would leave the
versions before it open to everyone. Here each role asks for each version:

- by a kind change and by a replace that brings the kind, for each of the
  three kinds, with three versions and a PDF among them;
- a replace may bring a kind its own sender cannot open: a proposal writer
  sends our prices, and can then open none of the versions;
- opened again, the current version opens and the older ones stay closed;
- removed again, the version that comes back is still closed, and a role
  that can open it can say what it is;
- a version that closed with its file follows it to the next closed kind, by
  a kind change and by a replace, but only for somebody who may open that
  version as it is now;
- a version that was given its closed kind itself, or guessed as one, keeps
  it, and one of a kind nobody can open is not opened by being given another;
- a replace that brings no kind closes what was left open before this rule;
- a kind everyone can open closes nothing.

What it does to requirements, the locks and a failure half way are
tests/integration/test_older_versions_close.py's. Every value is fake.
"""

import io
import uuid

import pytest
from fastapi.testclient import TestClient
from file_world import PDF, XLSX, FileWorld, build_file_world
from openpyxl import Workbook
from sqlalchemy import select, update
from tenderos_api.redaction import text_access
from tenderos_backend.core.enums import Role
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

# Written by hand: a role that can open the kind, and one that uploads and
# cannot.
OPENS = {
    "pricing_workbook": ("commercial_reviewer", "proposal_writer"),
    "resume": ("solution_architect", "proposal_writer"),
    "employee_master": ("solution_architect", "commercial_reviewer"),
}


def _pdf(tag: str) -> bytes:
    return f"%PDF-1.7\n{tag}\n%%EOF\n".encode()


def _xlsx(tag: str) -> bytes:
    workbook = Workbook()
    workbook.active.append(["Item", tag])
    buffer = io.BytesIO()
    workbook.save(buffer)
    return buffer.getvalue()


def _file(name: str, tag: str):
    is_sheet = name.endswith(".xlsx")
    content = _xlsx(tag) if is_sheet else _pdf(tag)
    return {"file": (name, io.BytesIO(content), XLSX if is_sheet else PDF)}


def _upload(client, world: FileWorld, name: str, kind: str | None, role: str = "admin") -> str:
    """`kind` None: nobody said, and the name decides."""
    response = client.post(
        f"/tenders/{world.tender_id}/documents",
        files=_file(name, uuid.uuid4().hex),
        data={} if kind is None else {"kind": kind},
        headers=world.headers[role],
    )
    assert response.status_code == 202, response.text
    return response.json()["id"]


def _replace(client, world: FileWorld, document_id: str, name: str, role: str = "admin", **form):
    return client.post(
        f"/documents/{document_id}/replacement",
        files=_file(name, uuid.uuid4().hex),
        data=form,
        headers=world.headers[role],
    )


def _set_kind(client, world: FileWorld, document_id: str, kind: str, role: str = "admin"):
    return client.patch(
        f"/documents/{document_id}", json={"doc_type": kind}, headers=world.headers[role]
    )


def _opened(client, world: FileWorld, role: str, *document_ids: str) -> list[int]:
    return [
        client.get(f"/documents/{one}/file", headers=world.headers[role]).status_code
        for one in document_ids
    ]


async def _stored(*document_ids: str) -> list[Document]:
    async with get_session() as session:
        rows = [await session.get(Document, uuid.UUID(one)) for one in document_ids]
    return [row for row in rows if row is not None]


async def _kinds(*document_ids: str) -> list[str]:
    return [row.doc_type for row in await _stored(*document_ids)]


async def _store_kind(document_id: str, kind: str) -> None:
    """The kind as an older release, or no release, could have left it."""
    async with UnitOfWork() as uow:
        await uow.session.execute(
            update(Document).where(Document.id == uuid.UUID(document_id)).values(doc_type=kind)
        )
        await uow.commit()


async def _each_older_closed(document_id: str, action: str) -> list[int]:
    """The count in each record of the action on the file, the oldest first."""
    async with get_session() as session:
        rows = (
            await session.execute(
                select(AuditEvent)
                .where(AuditEvent.action == action, AuditEvent.target_id == uuid.UUID(document_id))
                .order_by(AuditEvent.created_at)
            )
        ).scalars()
        return [row.event_metadata["older_versions_closed"] for row in rows]


async def _older_closed(document_id: str, action: str) -> int:
    (count,) = await _each_older_closed(document_id, action)
    return count


@pytest.mark.parametrize("kind", sorted(OPENS))
@pytest.mark.parametrize("by", ["kind change", "replace"])
async def test_the_older_versions_close_with_the_file(
    client: TestClient, register_actor, add_member_with_role, kind: str, by: str
):
    world = build_file_world(client, register_actor, add_member_with_role)
    opens, cannot = OPENS[kind]
    first = _upload(client, world, "form.pdf", "bidder_document")
    second = _replace(client, world, first, "sheet.xlsx").json()["id"]
    assert _opened(client, world, cannot, first, second) == [200, 200]

    # The one who closes it uploads, and cannot open the kind.
    if by == "replace":
        replaced = _replace(client, world, second, "sheet.xlsx", cannot, kind=kind)
        assert replaced.status_code == 202, replaced.text
        third, action = replaced.json()["id"], "document_replace"
    else:
        third = _replace(client, world, second, "sheet.xlsx").json()["id"]
        changed = _set_kind(client, world, third, kind, cannot)
        assert changed.status_code == 200, changed.text
        action = "document_kind_change"

    line = (first, second, third)
    assert await _kinds(*line) == [kind, kind, kind]
    assert _opened(client, world, cannot, *line) == [403, 403, 403]
    assert _opened(client, world, opens, *line) == [200, 200, 200]
    # Who closed them, and when, is on each; the record is one row.
    for row in await _stored(*line):
        assert str(row.kind_set_by) == world.user_ids[cannot]
        assert row.kind_set_at is not None
    assert await _older_closed(third, action) == 2


async def test_an_older_pdf_of_our_prices_gives_no_text_either(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "form.pdf", "bidder_document")
    async with UnitOfWork() as uow:
        chunk = await uow.documents.create_chunk(
            document_id=uuid.UUID(first),
            chunk_index=0,
            chunk_text="Supervision, 40 lakhs.",
            normalized_text="supervision, 40 lakhs.",
            content_hash=uuid.uuid4().hex,
        )
        await uow.commit()

    async def text(role: Role) -> str | None:
        async with UnitOfWork() as uow:
            rows = await uow.documents.cited_chunks(
                [chunk.id], access=text_access(role), with_text=True
            )
        return rows[chunk.id].text

    assert await text(Role.PROPOSAL_WRITER) == "Supervision, 40 lakhs."
    assert _replace(client, world, first, "rates.xlsx", kind="pricing_workbook").status_code == 202
    assert await text(Role.PROPOSAL_WRITER) is None
    assert await text(Role.COMMERCIAL_REVIEWER) == "Supervision, 40 lakhs."


async def test_opened_again_the_older_versions_stay_closed(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "form.pdf", "bidder_document")
    current = _replace(client, world, first, "rates.xlsx", kind="pricing_workbook").json()["id"]

    opened = _set_kind(client, world, current, "bidder_document")
    assert opened.status_code == 200, opened.text

    assert await _kinds(first, current) == ["pricing_workbook", "bidder_document"]
    assert _opened(client, world, "proposal_writer", first, current) == [403, 200]
    assert await _older_closed(current, "document_kind_change") == 0
    # Nobody opens an older version by itself.
    refused = _set_kind(client, world, first, "bidder_document")
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"]["code"] == "DOCUMENT_SUPERSEDED"
    # A new version of the opened file is open, and the first stays closed.
    newer = _replace(client, world, current, "rates.xlsx").json()["id"]
    assert _opened(client, world, "proposal_writer", first, current, newer) == [403, 200, 200]


async def test_the_version_a_remove_brings_back_is_still_closed(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "form.pdf", "bidder_document")
    current = _replace(client, world, first, "rates.xlsx", kind="pricing_workbook").json()["id"]

    removed = client.delete(f"/documents/{current}", headers=world.headers["admin"])
    assert removed.status_code == 204, removed.text

    (row,) = await _stored(first)
    assert (row.superseded_at, row.doc_type) == (None, "pricing_workbook")
    assert _opened(client, world, "proposal_writer", first) == [403]
    refused = _set_kind(client, world, first, "bidder_document", "proposal_writer")
    assert refused.status_code == 403, refused.text
    # Somebody who can open it says what it is, and it is open again.
    assert _set_kind(client, world, first, "bidder_document").status_code == 200
    assert _opened(client, world, "proposal_writer", first) == [200]


@pytest.mark.parametrize("by", ["kind change", "replace"])
async def test_a_version_not_everyone_could_open_keeps_its_kind(
    client: TestClient, register_actor, add_member_with_role, by: str
):
    """An old price workbook given a CV's kind would open to the people who
    read CVs and not prices; a kind nobody can open would open to some."""
    world = build_file_world(client, register_actor, add_member_with_role)
    unknown = _upload(client, world, "first.pdf", "bidder_document")
    prices = _replace(client, world, unknown, "rates.xlsx").json()["id"]
    cv = _replace(client, world, prices, "cv.pdf").json()["id"]
    await _store_kind(unknown, "site_photographs")
    await _store_kind(prices, "pricing_workbook")

    if by == "replace":
        cv = _replace(client, world, cv, "cv.pdf", kind="resume").json()["id"]
        closed = await _older_closed(cv, "document_replace")
        # The third version only: the CV before this one.
        assert closed == 1
    else:
        assert _set_kind(client, world, cv, "resume").status_code == 200
        assert await _older_closed(cv, "document_kind_change") == 0

    assert await _kinds(unknown, prices, cv) == ["site_photographs", "pricing_workbook", "resume"]
    # The solution architect reads CVs and not prices.
    assert _opened(client, world, "solution_architect", unknown, prices, cv) == [403, 403, 200]


def _three_versions(client, world: FileWorld) -> list[str]:
    """One file of ours with two older versions, open to everyone."""
    line = [_upload(client, world, "form.pdf", "bidder_document")]
    for _ in range(2):
        line.append(_replace(client, world, line[-1], "rates.xlsx").json()["id"])
    return line


@pytest.mark.parametrize("way", [[], ["bidder_document"]], ids=["straight", "opened between"])
async def test_versions_closed_as_a_cv_by_mistake_follow_to_the_price_workbook(
    client: TestClient, register_actor, add_member_with_role, way: list[str]
):
    world = build_file_world(client, register_actor, add_member_with_role)
    line = _three_versions(client, world)
    assert _set_kind(client, world, line[-1], "resume").status_code == 200
    assert _opened(client, world, "solution_architect", *line) == [200, 200, 200]

    for kind in way:
        assert _set_kind(client, world, line[-1], kind).status_code == 200
        # Opening the file leaves the older versions closed.
        assert _opened(client, world, "proposal_writer", *line) == [403, 403, 200]
    assert _set_kind(client, world, line[-1], "pricing_workbook").status_code == 200

    assert await _kinds(*line) == ["pricing_workbook"] * 3
    # The record counts the two that closed, and the two that followed.
    counted = await _each_older_closed(line[-1], "document_kind_change")
    assert counted == [2, *(0 for _ in way), 2]
    assert _opened(client, world, "solution_architect", *line) == [403, 403, 403]
    assert _opened(client, world, "commercial_reviewer", *line) == [200, 200, 200]


async def test_they_follow_a_correction_that_comes_with_a_replacement(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    line = _three_versions(client, world)
    assert _set_kind(client, world, line[-1], "resume").status_code == 200

    replaced = _replace(client, world, line[-1], "rates.xlsx", kind="pricing_workbook")
    assert replaced.status_code == 202, replaced.text
    new = replaced.json()["id"]

    assert await _older_closed(new, "document_replace") == 2
    corrected = (*line[:2], new)
    assert _opened(client, world, "solution_architect", *corrected) == [403, 403, 403]
    assert _opened(client, world, "commercial_reviewer", *corrected) == [200, 200, 200]
    # The one it replaced was itself called a CV: it stays one.
    assert await _kinds(line[-1]) == ["resume"]
    assert _opened(client, world, "commercial_reviewer", line[-1]) == [403]


async def test_a_version_called_a_cv_itself_stays_one(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "form.pdf", "bidder_document")
    cv = _replace(client, world, first, "cv.pdf").json()["id"]
    assert _set_kind(client, world, cv, "resume").status_code == 200
    current = _replace(client, world, cv, "rates.xlsx").json()["id"]
    assert await _kinds(first, cv, current) == ["resume"] * 3

    assert _set_kind(client, world, current, "pricing_workbook").status_code == 200

    # The first closed with the file, and follows it.
    assert await _kinds(first, cv, current) == ["pricing_workbook", "resume", "pricing_workbook"]
    assert _opened(client, world, "commercial_reviewer", first, cv, current) == [200, 403, 200]
    assert _opened(client, world, "solution_architect", first, cv, current) == [403, 200, 403]


async def test_a_version_uploaded_as_a_cv_stays_one(
    client: TestClient, register_actor, add_member_with_role
):
    """Its kind came with the file itself, at the upload."""
    world = build_file_world(client, register_actor, add_member_with_role)
    cv = _upload(client, world, "cv.pdf", "resume")
    current = _replace(client, world, cv, "rates.xlsx", kind="pricing_workbook").json()["id"]

    assert await _kinds(cv, current) == ["resume", "pricing_workbook"]
    assert await _older_closed(current, "document_replace") == 0
    assert _opened(client, world, "commercial_reviewer", cv, current) == [403, 200]


async def test_a_version_guessed_as_the_price_workbook_stays_one(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    guessed = _upload(client, world, "rates.xlsx", None)
    current = _replace(client, world, guessed, "rates.xlsx").json()["id"]
    assert await _kinds(guessed, current) == ["pricing_workbook"] * 2

    assert _set_kind(client, world, current, "resume").status_code == 200

    assert await _kinds(guessed, current) == ["pricing_workbook", "resume"]
    assert await _older_closed(current, "document_kind_change") == 0
    assert _opened(client, world, "solution_architect", guessed, current) == [403, 200]


@pytest.mark.parametrize("by", ["kind change", "replace"])
@pytest.mark.parametrize(
    ("was", "then", "who"),
    [
        ("pricing_workbook", "resume", "solution_architect"),
        ("pricing_workbook", "resume", "proposal_writer"),
        ("resume", "pricing_workbook", "commercial_reviewer"),
        ("resume", "pricing_workbook", "proposal_writer"),
    ],
)
async def test_nobody_moves_an_older_version_they_cannot_open(
    client: TestClient,
    register_actor,
    add_member_with_role,
    was: str,
    then: str,
    who: str,
    by: str,
):
    """The file was closed and opened again, so anybody who uploads may say
    what it is. Its older versions are still closed to them, and would open to
    others: those who read CVs, or prices."""
    world = build_file_world(client, register_actor, add_member_with_role)
    line = _three_versions(client, world)
    assert _set_kind(client, world, line[-1], was).status_code == 200
    assert _set_kind(client, world, line[-1], "bidder_document").status_code == 200

    if by == "replace":
        changed = _replace(client, world, line[-1], "rates.xlsx", who, kind=then)
        assert changed.status_code == 202, changed.text
        # The one replaced was open, and closes.
        counted = [1]
    else:
        changed = _set_kind(client, world, line[-1], then, who)
        assert changed.status_code == 200, changed.text
        # Closed, opened, and this one.
        counted = [2, 0, 0]

    current = changed.json()["id"]
    assert await _kinds(*line, current) == [was, was, then, then]
    action = "document_replace" if by == "replace" else "document_kind_change"
    assert await _each_older_closed(current, action) == counted
    for role in ("solution_architect", "proposal_writer", "commercial_reviewer"):
        may = 200 if role == OPENS[was][0] else 403
        assert _opened(client, world, role, *line[:2]) == [may, may], role

    # Nor does a replacement that says no kind move them, whoever sends it:
    # the file has the kind it had.
    newer = _replace(client, world, current, "rates.xlsx").json()["id"]
    assert await _kinds(*line[:2], newer) == [was, was, then]


async def test_a_version_of_an_unknown_kind_never_follows(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    line = _three_versions(client, world)
    assert _set_kind(client, world, line[-1], "resume").status_code == 200
    # The times say that it closed with the file; its kind says nothing.
    await _store_kind(line[0], "site_photographs")

    assert _set_kind(client, world, line[-1], "pricing_workbook").status_code == 200

    assert await _kinds(*line) == ["site_photographs", "pricing_workbook", "pricing_workbook"]


async def test_a_replace_that_brings_no_kind_closes_what_was_left_open(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "form.pdf", "bidder_document")
    second = _replace(client, world, first, "rates.xlsx", kind="pricing_workbook").json()["id"]
    await _store_kind(first, "bidder_document")
    assert _opened(client, world, "proposal_writer", first, second) == [200, 403]

    third = _replace(client, world, second, "rates.xlsx", "commercial_reviewer").json()["id"]

    assert await _kinds(first, second, third) == ["pricing_workbook"] * 3
    assert await _older_closed(third, "document_replace") == 1


async def test_a_kind_everyone_can_open_closes_nothing(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    first = _upload(client, world, "rfp.pdf", "rfp")
    second = _replace(client, world, first, "rfp.pdf", kind="annexure").json()["id"]
    assert _set_kind(client, world, second, "bidder_document").status_code == 200

    assert await _kinds(first, second) == ["rfp", "bidder_document"]
    assert await _older_closed(second, "document_replace") == 0
    assert await _older_closed(second, "document_kind_change") == 0
