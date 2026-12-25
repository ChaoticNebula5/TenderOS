"""PR 54 (decision 0150): GET /pricing-documents/{id}/line-items serves a
pricing sheet's rows, built from its stored cells.

- A validated sheet's rows are the workbook's rows, in sheet order: each
  line's unit cost, quantity and line total as cells (reference, text,
  number, formula), its currency, and the Total row marked and holding only
  its total. A number is a decimal string, never a float.
- rows_checked is the number of line rows, the Total row not counted, on
  this read and on the pricing-documents list.
- A sheet whose cells were stored before PR 54 (a row number, no role)
  answers validate_again with no rows. Validating it again fills the same
  cells in place: no cell is added, none is lost, and the rows are served.
- Paged by row number: every row exactly once, to the end.
- The bid's own prices: the four pricing roles read them, nobody else.
"""

import io
import uuid

import pytest
from fastapi.testclient import TestClient
from file_world import ROLES, XLSX, FileWorld, build_file_world
from openpyxl import Workbook
from sqlalchemy import text
from tenderos_backend.db.session import get_session
from tenderos_backend.domain.services import commercial_service, document_service

pytestmark = pytest.mark.asyncio

PRICING = frozenset({"admin", "approver", "bid_manager", "commercial_reviewer"})

# The sheet, as typed into the workbook. Row 1 is the header.
LINES = [
    ("Site supervision ZXLINE", 0.1, 3, "=B2*C2", "INR"),
    ("Senior engineer", 1200, 5.0, 6000, "INR"),
    ("Travel", 250.5, 2, 501, "INR"),
]


def _workbook(lines, *, total: bool = True) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Schedule"
    sheet.append(["Item", "Unit Cost", "Quantity", "Line Total", "Currency"])
    for line in lines:
        sheet.append(list(line))
    if total:
        sheet.append(["Total", None, None, f"=SUM(D2:D{len(lines) + 1})", None])
    buf = io.BytesIO()
    workbook.save(buf)
    return buf.getvalue()


def _cell(cell_ref: str, raw_value: str, amount: str | None, formula: str | None = None) -> dict:
    return {"cell_ref": cell_ref, "raw_value": raw_value, "amount": amount, "formula": formula}


# What the read serves for LINES, written by hand. A formula the workbook
# holds no cached value for has its own text as raw_value and no amount.
EXPECTED_ROWS = [
    {
        "row_number": 2,
        "description": "Site supervision ZXLINE",
        "is_total": False,
        "unit_cost": _cell("B2", "0.1", "0.1"),
        "quantity": _cell("C2", "3", "3"),
        "line_total": _cell("D2", "=B2*C2", None, "=B2*C2"),
        "currency": "INR",
    },
    {
        "row_number": 3,
        "description": "Senior engineer",
        "is_total": False,
        "unit_cost": _cell("B3", "1200", "1200"),
        "quantity": _cell("C3", "5", "5"),
        "line_total": _cell("D3", "6000", "6000"),
        "currency": "INR",
    },
    {
        "row_number": 4,
        "description": "Travel",
        "is_total": False,
        "unit_cost": _cell("B4", "250.5", "250.5"),
        "quantity": _cell("C4", "2", "2"),
        "line_total": _cell("D4", "501", "501"),
        "currency": "INR",
    },
    {
        "row_number": 5,
        "description": "Total",
        "is_total": True,
        "unit_cost": None,
        "quantity": None,
        "line_total": _cell("D5", "=SUM(D2:D4)", None, "=SUM(D2:D4)"),
        "currency": None,
    },
]


@pytest.fixture
def world(client: TestClient, register_actor, add_member_with_role) -> FileWorld:
    return build_file_world(client, register_actor, add_member_with_role)


async def _validated_sheet(world: FileWorld, content: bytes) -> tuple[uuid.UUID, str]:
    """The workbook uploaded and validated, as G9's validation does it.
    Returns the document and its one sheet."""
    document, _ = await document_service.create_document(
        tender_id=uuid.UUID(world.tender_id),
        organization_id=uuid.UUID(world.org_id),
        actor_user_id=uuid.UUID(world.user_ids["admin"]),
        filename="pricing_schedule.xlsx",
        content=content,
        mime_type=XLSX,
    )
    (sheet,) = await commercial_service.ingest_pricing_workbook(
        document.id, uuid.UUID(world.tender_id)
    )
    return document.id, str(sheet.id)


async def _sql(statement: str, **params) -> list[dict]:
    async with get_session() as session:
        result = await session.execute(text(statement), params)
        rows = [dict(row) for row in result.mappings()] if result.returns_rows else []
        await session.commit()
        return rows


def _read(client: TestClient, world: FileWorld, sheet_id: str, role: str = "admin", **params):
    return client.get(
        f"/pricing-documents/{sheet_id}/line-items", params=params, headers=world.headers[role]
    )


async def test_a_validated_sheets_rows_are_the_workbooks_rows(client: TestClient, world: FileWorld):
    _document_id, sheet_id = await _validated_sheet(world, _workbook(LINES))

    response = _read(client, world, sheet_id)

    assert response.status_code == 200, response.text
    assert response.json() == {
        "pricing_document_id": sheet_id,
        "sheet_name": "Schedule",
        "currency": "INR",
        "rows_checked": 3,
        "state": "ready",
        "rows": EXPECTED_ROWS,
        "next_cursor": None,
    }
    # A number is a string of its digits in the JSON itself, never a float.
    assert '"amount":"0.1"' in response.text and '"amount":0.1' not in response.text

    listed = client.get(
        f"/tenders/{world.tender_id}/pricing-documents", headers=world.headers["admin"]
    )
    assert [(sheet["id"], sheet["rows_checked"]) for sheet in listed.json()] == [(sheet_id, 3)]


async def test_a_sheet_stored_before_this_answers_validate_again_then_fills_in_place(
    client: TestClient, world: FileWorld
):
    document_id, sheet_id = await _validated_sheet(world, _workbook(LINES))
    before = await _sql(
        "SELECT id, cell_ref FROM pricing_line_items WHERE pricing_document_id = :id",
        id=uuid.UUID(sheet_id),
    )
    assert len(before) == 13  # three lines of four cells, and the total

    # The state migration 057 leaves a sheet in: each cell has its row (from
    # its reference) and no role; one cell's reference gave no row; the
    # sheet has no count of rows checked.
    await _sql("UPDATE pricing_line_items SET role = NULL")
    await _sql("UPDATE pricing_line_items SET row_number = NULL WHERE cell_ref = 'B3'")
    await _sql("UPDATE pricing_documents SET rows_checked = NULL")

    waiting = _read(client, world, sheet_id)
    assert waiting.status_code == 200, waiting.text
    assert waiting.json() == {
        "pricing_document_id": sheet_id,
        "sheet_name": "Schedule",
        "currency": "INR",
        "rows_checked": None,
        "state": "validate_again",
        "rows": [],
        "next_cursor": None,
    }
    assert "ZXLINE" not in waiting.text

    # Validated again: the same cells, each now with its row and role.
    await commercial_service.ingest_pricing_workbook(document_id, uuid.UUID(world.tender_id))

    after = await _sql(
        "SELECT id, cell_ref, row_number, role FROM pricing_line_items "
        "WHERE pricing_document_id = :id",
        id=uuid.UUID(sheet_id),
    )
    assert {(row["id"], row["cell_ref"]) for row in after} == {
        (row["id"], row["cell_ref"]) for row in before
    }
    assert all(row["role"] is not None and row["row_number"] is not None for row in after)
    assert {row["cell_ref"]: (row["row_number"], row["role"]) for row in after}["B3"] == (
        3,
        "unit_cost",
    )
    ready = _read(client, world, sheet_id)
    assert (ready.json()["state"], ready.json()["rows_checked"]) == ("ready", 3)
    assert ready.json()["rows"] == EXPECTED_ROWS

    # A cell left over from an earlier parse, which this one did not find
    # again: it has a row and no role, and is not part of any row served.
    await _sql(
        "INSERT INTO pricing_line_items (id, pricing_document_id, cell_ref, description, "
        "raw_value, content_fingerprint, row_number) "
        "VALUES (:id, :sheet, 'B99', 'ZXLEFTOVER', '7', :fingerprint, 99)",
        id=uuid.uuid4(),
        sheet=uuid.UUID(sheet_id),
        fingerprint=uuid.uuid4().hex,
    )
    still = _read(client, world, sheet_id)
    assert still.json()["rows"] == EXPECTED_ROWS
    assert "ZXLEFTOVER" not in still.text


async def test_the_rows_are_paged_by_row_number_each_exactly_once(
    client: TestClient, world: FileWorld
):
    lines = [(f"Item {n}", n, 1, n, "INR") for n in range(1, 8)]  # rows 2 to 8, total on 9
    _document_id, sheet_id = await _validated_sheet(world, _workbook(lines))

    def page(**params) -> tuple[list[int], int | None]:
        response = _read(client, world, sheet_id, **params)
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["state"] == "ready" and body["rows_checked"] == 7
        return [row["row_number"] for row in body["rows"]], body["next_cursor"]

    assert page(limit=3) == ([2, 3, 4], 4)
    assert page(limit=3, cursor=4) == ([5, 6, 7], 7)
    assert page(limit=3, cursor=7) == ([8, 9], None)
    # A page that ends exactly on the last row has no next page.
    assert page(limit=4) == ([2, 3, 4, 5], 5)
    assert page(limit=4, cursor=5) == ([6, 7, 8, 9], None)
    assert page(limit=8) == ([2, 3, 4, 5, 6, 7, 8, 9], None)
    assert page() == ([2, 3, 4, 5, 6, 7, 8, 9], None)
    assert page(cursor=9) == ([], None)
    assert page(limit=1, cursor=8) == ([9], None)

    # Walked to the end one row at a time: every row once, in order.
    seen: list[int] = []
    cursor = None
    for _ in range(20):
        rows, cursor = page(limit=1, **({"cursor": cursor} if cursor is not None else {}))
        seen += rows
        if cursor is None:
            break
    assert seen == [2, 3, 4, 5, 6, 7, 8, 9]

    # The Total row is the last row and is not a line.
    last = _read(client, world, sheet_id, limit=1, cursor=8).json()["rows"][0]
    assert (last["is_total"], last["description"]) == (True, "Total")

    for bad in ({"limit": 0}, {"limit": 501}, {"cursor": -1}, {"limit": "many"}):
        assert _read(client, world, sheet_id, **bad).status_code == 422, bad
    assert _read(client, world, sheet_id, limit=500).status_code == 200


async def test_a_sheet_with_no_total_row_and_no_currency_column(
    client: TestClient, world: FileWorld
):
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "Rates"
    sheet.append(["Item", "Unit Cost", "Quantity", "Line Total"])
    sheet.append(["Crane hire", 15000, 2, 30000])
    buf = io.BytesIO()
    workbook.save(buf)
    _document_id, sheet_id = await _validated_sheet(world, buf.getvalue())

    body = _read(client, world, sheet_id).json()

    assert (body["state"], body["rows_checked"], body["currency"]) == ("ready", 1, None)
    assert body["rows"] == [
        {
            "row_number": 2,
            "description": "Crane hire",
            "is_total": False,
            "unit_cost": _cell("B2", "15000", "15000"),
            "quantity": _cell("C2", "2", "2"),
            "line_total": _cell("D2", "30000", "30000"),
            "currency": None,
        }
    ]


async def test_only_the_pricing_roles_read_a_sheets_rows(
    client: TestClient, world: FileWorld, register_actor
):
    _document_id, sheet_id = await _validated_sheet(world, _workbook(LINES))
    assert frozenset(ROLES) > PRICING

    for role in ROLES:
        response = _read(client, world, sheet_id, role)
        if role in PRICING:
            assert response.status_code == 200, role
            assert "ZXLINE" in response.text
            continue
        assert response.status_code == 403, role
        assert response.json()["error"]["code"] == "ROLE_NOT_PERMITTED"
        assert "ZXLINE" not in response.text and "1200" not in response.text

    outsider, _, _ = register_actor(email=f"{uuid.uuid4()}@example.com", org_name="Another Org")
    response = client.get(f"/pricing-documents/{sheet_id}/line-items", headers=outsider)
    assert response.status_code == 403
    assert "ZXLINE" not in response.text

    assert _read(client, world, str(uuid.uuid4())).status_code == 404
    assert client.get(f"/pricing-documents/{sheet_id}/line-items").status_code == 401
