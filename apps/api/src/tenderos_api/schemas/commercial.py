from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel
from tenderos_backend.db.models.commercial import PricingLineItem
from tenderos_backend.domain.amount_units import total_in_rupees
from tenderos_backend.domain.services.commercial_service import (
    LINE_ITEMS_READY,
    LineItemsPage,
    PricedSheet,
)
from tenderos_backend.domain.services.pricing_checks import cell_decimal

from tenderos_api.schemas.money import Money


class PricingDocumentResponse(BaseModel):
    id: UUID
    tender_id: UUID
    document_id: UUID
    sheet_name: str
    # PR 50 (decision 0146): the currency every priced line carries, else
    # null; written at validation.
    currency: str | None
    # The sheet's total as the workbook holds it, as a decimal string, never
    # rounded; null until the workbook is validated, or when no total can be
    # read. grand_total_source: "cell" (the Total row's own number) or
    # "sum_of_lines" (the supported =SUM formula, summed from the lines).
    grand_total: Money | None = None
    grand_total_source: str | None = None
    # Rupees, lakhs or crores: never read from a workbook (its header row
    # cannot carry it), so null until a person sets it on the workbook
    # (PR 57, PUT /documents/{id}/amount-unit). Every sheet of one workbook
    # carries the same unit: it is stored on the document.
    amount_unit: str | None = None
    # PR 57: the total multiplied out to rupees (by 1, 100,000 or
    # 10,000,000), exactly, as a decimal string. Present only when the
    # currency is INR, the unit is set and the sheet has a total. A screen
    # compares THIS with the bid's estimated value and never multiplies
    # money itself.
    grand_total_in_rupees: Money | None = None
    # PR 54 (decision 0150): the line rows the last validation's checks ran
    # over, the Total row not counted. Null until the sheet is validated.
    rows_checked: int | None = None

    model_config = {"from_attributes": True}


AmountUnit = Literal["rupees", "lakhs", "crores"]


class AmountUnitRequest(BaseModel):
    """PUT /documents/{id}/amount-unit (PR 57). Null clears the unit. The
    field is required: a body without it is a mistake, not a clear."""

    amount_unit: AmountUnit | None


class AmountUnitResponse(BaseModel):
    """A pricing workbook's unit, who set it and when (PR 57). All null when
    no unit is set. Pricing data, so here with the pricing responses and
    served to the pricing roles only; the document's own record does not
    carry it."""

    document_id: UUID
    amount_unit: AmountUnit | None
    amount_unit_set_by: UUID | None = None
    amount_unit_set_by_name: str | None = None
    amount_unit_set_at: datetime | None = None


def pricing_document_response(sheet: PricedSheet) -> PricingDocumentResponse:
    """A pricing sheet and its workbook's unit as one response. The rupee
    total is worked out here from the two, by the one function that
    multiplies money (domain.amount_units.total_in_rupees)."""
    row = sheet.pricing_document
    return PricingDocumentResponse.model_validate(row, from_attributes=True).model_copy(
        update={
            "amount_unit": sheet.amount_unit,
            "grand_total_in_rupees": total_in_rupees(
                row.grand_total, row.currency, sheet.amount_unit
            ),
        }
    )


class PricingCellResponse(BaseModel):
    """One cell of a pricing sheet, as the workbook holds it."""

    cell_ref: str
    # The cell's text as read: its cached value, or the formula's own text
    # when the workbook holds no cached value behind it.
    raw_value: str | None
    # The cell's number as a decimal string (Money: never a float, never
    # rounded), null when the cell holds no number.
    amount: Money | None
    formula: str | None


class PricingRowResponse(BaseModel):
    """One sheet row. The Total row has is_total true and only line_total."""

    row_number: int
    description: str | None
    is_total: bool
    unit_cost: PricingCellResponse | None
    quantity: PricingCellResponse | None
    line_total: PricingCellResponse | None
    currency: str | None


class PricingLineItemsResponse(BaseModel):
    """GET /pricing-documents/{id}/line-items (PR 54): a page of a sheet's
    rows, in sheet order.

    state "ready": `rows` are the sheet's rows. state "validate_again": the
    sheet was last validated before its cells kept their column, so no row
    can be shown until it is validated again; `rows` is empty.

    next_cursor: the value to send as `cursor` for the next page, null on
    the last one."""

    pricing_document_id: UUID
    sheet_name: str
    currency: str | None
    rows_checked: int | None
    state: Literal["ready", "validate_again"]
    rows: list[PricingRowResponse]
    next_cursor: int | None


def _cell_response(cell: PricingLineItem | None) -> PricingCellResponse | None:
    if cell is None:
        return None
    return PricingCellResponse(
        cell_ref=cell.cell_ref,
        raw_value=cell.raw_value,
        # The same reading of a cell's number as the sheet's total uses
        # (pricing_checks.cell_decimal): 0.1 is "0.1" and 5.0 is "5".
        amount=None if cell.numeric_value is None else cell_decimal(float(cell.numeric_value)),
        formula=cell.formula,
    )


def line_items_response(page: LineItemsPage) -> PricingLineItemsResponse:
    sheet = page.pricing_document
    return PricingLineItemsResponse(
        pricing_document_id=sheet.id,
        sheet_name=sheet.sheet_name,
        currency=sheet.currency,
        rows_checked=sheet.rows_checked,
        state="ready" if page.state == LINE_ITEMS_READY else "validate_again",
        rows=[
            PricingRowResponse(
                row_number=row.row_number,
                description=row.description,
                is_total=row.is_total,
                unit_cost=_cell_response(row.cells.get("unit_cost")),
                quantity=_cell_response(row.cells.get("quantity")),
                line_total=_cell_response(row.cells.get("line_total")),
                currency=row.currency,
            )
            for row in page.rows
        ],
        next_cursor=page.next_row,
    )


class PricingFindingResponse(BaseModel):
    id: UUID
    tender_id: UUID
    # PR 50: the sheet the finding came from (a bid often has two). Null for
    # cross_doc_mismatch, whose two sheets are item_a_ref and item_b_ref.
    pricing_document_id: UUID | None
    finding_type: str
    item_a_ref: dict | None
    item_b_ref: dict | None
    delta: float | None
    severity: str
    note: str
    resolved: bool
    created_at: datetime

    model_config = {"from_attributes": True}
