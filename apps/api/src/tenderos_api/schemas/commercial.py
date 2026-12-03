from datetime import datetime
from uuid import UUID

from pydantic import BaseModel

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
    # cannot carry it), so always null until a person sets it (B8). A screen
    # compares the total with the bid's estimate only when currency is INR
    # and amount_unit is rupees.
    amount_unit: str | None = None

    model_config = {"from_attributes": True}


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
