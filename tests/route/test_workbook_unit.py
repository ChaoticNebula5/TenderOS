"""PR 57: a pricing workbook's unit (PUT /documents/{id}/amount-unit), the
total in rupees it gives the pricing read, and the bid-level pricing check
(POST /tenders/{id}/pricing/validate).

A workbook's cells cannot say whether 448.2 is rupees, lakhs or crores, so a
person says it. The unit is pricing data:

- only the pricing roles set it, and only they read it (the pricing sheets'
  read; the document's own record, which every member reads, has no unit);
- the server multiplies, exactly, and serves grand_total_in_rupees as a
  decimal string. No screen multiplies money;
- it is the workbook's, so it goes when the document is given another kind.

The roles are written out by hand and held against rbac.py in one check.
Every value is fake.
"""

import uuid
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from file_world import ROLES, FileWorld, build_file_world
from sqlalchemy import select
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.document import Document
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.policies.rbac import ACTION_ROLES

pytestmark = pytest.mark.asyncio

# Who resolves a pricing finding sets the unit; the same four read pricing.
PRICING = frozenset({"admin", "approver", "bid_manager", "commercial_reviewer"})
UNIT_ACTION = "pricing_unit_set"
TOTAL = "448.25"
IN_RUPEES = {"rupees": "448.25", "lakhs": "44825000.00", "crores": "4482500000.00"}


async def test_the_roles_written_here_are_rbac_s():
    assert frozenset(r.value for r in ACTION_ROLES["resolve_commercial_finding"]) == PRICING
    assert frozenset(r.value for r in ACTION_ROLES["view_pricing"]) == PRICING


async def _document(world: FileWorld, kind: str, filename: str) -> str:
    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            tender_id=uuid.UUID(world.tender_id),
            organization_id=None,
            side="client",
            doc_type=kind,
            filename=filename,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            storage_key=f"test/{uuid.uuid4().hex}/file",
            sha256=uuid.uuid4().hex,
        )
        await uow.commit()
        return str(document.id)


async def _workbook(world: FileWorld, *, currency: str | None = "INR", total: str | None = TOTAL):
    """A pricing workbook with one validated sheet. Returns (document id,
    sheet id)."""
    document_id = await _document(world, "pricing_workbook", "prices.xlsx")
    async with UnitOfWork() as uow:
        sheet = await uow.commercial.create_pricing_document(
            uuid.UUID(world.tender_id), uuid.UUID(document_id), "Schedule"
        )
        await uow.commercial.set_pricing_document_summary(
            sheet,
            grand_total=None if total is None else Decimal(total),
            grand_total_source=None if total is None else "cell",
            currency=currency,
            rows_checked=3,
        )
        await uow.commit()
        return document_id, str(sheet.id)


async def _stored(document_id: str) -> Document:
    async with get_session() as session:
        document = await session.get(Document, uuid.UUID(document_id))
        assert document is not None
        return document


async def _unit_rows(document_id: str) -> list[AuditEvent]:
    async with get_session() as session:
        result = await session.execute(
            select(AuditEvent)
            .where(AuditEvent.action == UNIT_ACTION, AuditEvent.target_id == uuid.UUID(document_id))
            .order_by(AuditEvent.created_at, AuditEvent.id)
        )
        return list(result.scalars().all())


def _put(client: TestClient, world: FileWorld, role: str, document_id: str, unit: object):
    return client.put(
        f"/documents/{document_id}/amount-unit",
        json={"amount_unit": unit},
        headers=world.headers[role],
    )


def _sheet(client: TestClient, world: FileWorld, sheet_id: str, role: str = "admin") -> dict:
    response = client.get(
        f"/tenders/{world.tender_id}/pricing-documents", headers=world.headers[role]
    )
    assert response.status_code == 200, response.text
    (found,) = [sheet for sheet in response.json() if sheet["id"] == sheet_id]
    return found


async def test_only_the_pricing_roles_set_the_unit(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    assert len(ROLES) == 7
    for role in ROLES:
        document_id, _sheet_id = await _workbook(world)
        response = _put(client, world, role, document_id, "lakhs")
        stored = await _stored(document_id)
        if role in PRICING:
            assert response.status_code == 200, (role, response.text)
            assert response.json() == {
                "document_id": document_id,
                "amount_unit": "lakhs",
                "amount_unit_set_by": world.user_ids[role],
                "amount_unit_set_by_name": "Route Test User",
                "amount_unit_set_at": response.json()["amount_unit_set_at"],
            }
            assert (stored.amount_unit, str(stored.amount_unit_set_by)) == (
                "lakhs",
                world.user_ids[role],
            )
            assert stored.amount_unit_set_at is not None
            assert len(await _unit_rows(document_id)) == 1
        else:
            assert response.status_code == 403, (role, response.text)
            assert "lakhs" not in response.text
            assert (stored.amount_unit, stored.amount_unit_set_by, stored.amount_unit_set_at) == (
                None,
                None,
                None,
            )
            assert await _unit_rows(document_id) == []


async def test_the_total_in_rupees_follows_the_unit_and_is_null_without_one(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id, sheet_id = await _workbook(world)

    # Nobody has said: the total is served as the workbook holds it and no
    # figure in rupees is given.
    sheet = _sheet(client, world, sheet_id)
    assert (sheet["grand_total"], sheet["amount_unit"], sheet["grand_total_in_rupees"]) == (
        TOTAL,
        None,
        None,
    )

    for unit, rupees in IN_RUPEES.items():
        assert _put(client, world, "commercial_reviewer", document_id, unit).status_code == 200
        sheet = _sheet(client, world, sheet_id)
        # Strings, exact: a JSON number would be a float in the browser.
        assert (sheet["grand_total"], sheet["amount_unit"], sheet["grand_total_in_rupees"]) == (
            TOTAL,
            unit,
            rupees,
        )

    # Cleared with null: the unit, who set it and when all go.
    cleared = _put(client, world, "commercial_reviewer", document_id, None)
    assert cleared.status_code == 200, cleared.text
    assert cleared.json() == {
        "document_id": document_id,
        "amount_unit": None,
        "amount_unit_set_by": None,
        "amount_unit_set_by_name": None,
        "amount_unit_set_at": None,
    }
    sheet = _sheet(client, world, sheet_id)
    assert (sheet["amount_unit"], sheet["grand_total_in_rupees"]) == (None, None)

    # One row for each change, with the unit before and after.
    rows = await _unit_rows(document_id)
    assert [(row.before, row.after) for row in rows] == [
        ({"amount_unit": None}, {"amount_unit": "rupees"}),
        ({"amount_unit": "rupees"}, {"amount_unit": "lakhs"}),
        ({"amount_unit": "lakhs"}, {"amount_unit": "crores"}),
        ({"amount_unit": "crores"}, {"amount_unit": None}),
    ]
    assert {row.actor_id for row in rows} == {world.user_ids["commercial_reviewer"]}


@pytest.mark.parametrize(("currency", "total"), [("USD", TOTAL), (None, TOTAL), ("INR", None)])
async def test_no_figure_in_rupees_for_another_currency_or_a_sheet_with_no_total(
    client: TestClient, register_actor, add_member_with_role, currency, total
):
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id, sheet_id = await _workbook(world, currency=currency, total=total)
    assert _put(client, world, "admin", document_id, "crores").status_code == 200

    sheet = _sheet(client, world, sheet_id)

    assert sheet["amount_unit"] == "crores"
    assert sheet["grand_total_in_rupees"] is None


async def test_the_same_unit_again_writes_nothing(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id, _sheet_id = await _workbook(world)
    first = _put(client, world, "bid_manager", document_id, "crores")
    assert first.status_code == 200, first.text

    # Somebody else sends the unit it already has.
    second = _put(client, world, "admin", document_id, "crores")

    assert second.status_code == 200, second.text
    assert second.json() == first.json(), "still the first person's, at the first time"
    assert len(await _unit_rows(document_id)) == 1
    # And a clear of a unit that is not set.
    other, _ = await _workbook(world)
    assert _put(client, world, "admin", other, None).status_code == 200
    assert await _unit_rows(other) == []


@pytest.mark.parametrize(
    "body", [{}, {"amount_unit": "thousands"}, {"amount_unit": ""}, {"amount_unit": 5}]
)
async def test_a_unit_that_is_not_one_of_the_three_is_refused(
    client: TestClient, register_actor, add_member_with_role, body
):
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id, _sheet_id = await _workbook(world)

    response = client.put(
        f"/documents/{document_id}/amount-unit", json=body, headers=world.headers["admin"]
    )

    assert response.status_code == 422, response.text
    assert (await _stored(document_id)).amount_unit is None
    assert await _unit_rows(document_id) == []


async def test_only_a_pricing_workbook_has_a_unit(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    not_workbooks = [
        await _document(world, "annexure", "annex.xlsx"),
        await _document(world, "rfp", "tender.pdf"),
        # Called a workbook by its name, but not a file the pricing reader
        # opens: nothing prices it, so it has no unit either.
        await _document(world, "pricing_workbook", "BOQ-final.pdf"),
    ]
    for document_id in not_workbooks:
        response = _put(client, world, "admin", document_id, "lakhs")
        assert response.status_code == 409, response.text
        assert response.json()["error"]["code"] == "NOT_A_PRICING_WORKBOOK"
        assert (await _stored(document_id)).amount_unit is None
        assert await _unit_rows(document_id) == []

    # A document that does not exist, and one of another organisation.
    assert _put(client, world, "admin", str(uuid.uuid4()), "lakhs").status_code == 404
    outsider, _, _ = register_actor()
    mine, _ = await _workbook(world)
    refused = client.put(
        f"/documents/{mine}/amount-unit", json={"amount_unit": "lakhs"}, headers=outsider
    )
    assert refused.status_code == 403, refused.text
    assert refused.json()["error"]["code"] == "ORG_ACCESS_DENIED"
    assert (await _stored(mine)).amount_unit is None


async def test_the_unit_goes_when_the_document_is_given_another_kind(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id, sheet_id = await _workbook(world)
    assert _put(client, world, "admin", document_id, "crores").status_code == 200

    changed = client.patch(
        f"/documents/{document_id}", json={"doc_type": "annexure"}, headers=world.headers["admin"]
    )

    assert changed.status_code == 200, changed.text
    stored = await _stored(document_id)
    assert (stored.amount_unit, stored.amount_unit_set_by, stored.amount_unit_set_at) == (
        None,
        None,
        None,
    )
    # The document's own record never carried the unit, before or after.
    assert "amount_unit" not in changed.json()
    assert "crores" not in changed.text

    # Back to a workbook: the sheet counts again, and nobody has said the
    # unit. An old unit must not come back by itself.
    back = client.patch(
        f"/documents/{document_id}",
        json={"doc_type": "pricing_workbook"},
        headers=world.headers["admin"],
    )
    assert back.status_code == 200, back.text
    sheet = _sheet(client, world, sheet_id)
    assert (sheet["amount_unit"], sheet["grand_total_in_rupees"]) == (None, None)


async def test_the_history_shows_the_unit_to_the_pricing_roles_only(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    document_id, _sheet_id = await _workbook(world)
    assert _put(client, world, "admin", document_id, "crores").status_code == 200

    for role in ROLES:
        response = client.get(f"/tenders/{world.tender_id}/history", headers=world.headers[role])
        assert response.status_code == 200, (role, response.text)
        shown = "pricing_unit_set" in response.text
        assert shown is (role in PRICING), role
        # The key, the person, the time and the file's name. Never the unit.
        assert "crores" not in response.text, role


async def test_the_bid_s_pricing_check_starts_without_a_sheet(
    client: TestClient, register_actor, add_member_with_role
):
    """A document just called a pricing workbook has no sheet row until its
    first check, and the older route needs a sheet's id."""
    world = build_file_world(client, register_actor, add_member_with_role)
    await _document(world, "pricing_workbook", "prices.xlsx")
    url = f"/tenders/{world.tender_id}/pricing/validate"

    for role in sorted(set(ROLES) - PRICING):
        assert client.post(url, headers=world.headers[role]).status_code == 403, role

    first = client.post(url, headers=world.headers["commercial_reviewer"])
    assert first.status_code == 202, first.text
    assert first.json()["kind"] == "commercial_validation"
    assert first.json()["tender_id"] == world.tender_id
    # One check for a bid: a second request while it is queued is the same one.
    second = client.post(url, headers=world.headers["admin"])
    assert second.status_code == 202, second.text
    assert second.json()["operation_id"] == first.json()["operation_id"]

    missing = client.post(
        f"/tenders/{uuid.uuid4()}/pricing/validate", headers=world.headers["admin"]
    )
    assert missing.status_code == 404, missing.text
