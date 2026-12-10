import uuid
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from tenderos_backend.core.document_kinds import DOC_TYPE_PRICING_WORKBOOK
from tenderos_backend.db.models.commercial import PricingDocument, PricingFinding, PricingLineItem
from tenderos_backend.db.models.document import Document

# The key a finding's item_a_ref and item_b_ref name their sheet under
# (pricing_checks.check_cross_doc_mismatch writes it).
_REF_SHEET_KEY = "pricing_document_id"


def finding_sheet_ids(finding: PricingFinding) -> set[uuid.UUID]:
    """Every pricing sheet a finding is about (PR 57): its own sheet, and for
    a cross-sheet finding (which has no sheet of its own) the two its
    references name. A reference whose sheet id cannot be read names none."""
    sheets: set[uuid.UUID] = set()
    if finding.pricing_document_id is not None:
        sheets.add(finding.pricing_document_id)
    for ref in (finding.item_a_ref, finding.item_b_ref):
        named = ref.get(_REF_SHEET_KEY) if isinstance(ref, dict) else None
        if not isinstance(named, str):
            continue
        try:
            sheets.add(uuid.UUID(named))
        except ValueError:
            continue
    return sheets


class CommercialRepository:
    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    # ------------------------------------------------------------------
    # pricing_documents
    # ------------------------------------------------------------------

    async def create_pricing_document(
        self,
        tender_id: uuid.UUID,
        document_id: uuid.UUID,
        sheet_name: str,
        currency: str | None = None,
    ) -> PricingDocument:
        pricing_document = PricingDocument(
            tender_id=tender_id, document_id=document_id, sheet_name=sheet_name, currency=currency
        )
        self._session.add(pricing_document)
        await self._session.flush()
        return pricing_document

    async def set_pricing_document_summary(
        self,
        pricing_document: PricingDocument,
        *,
        grand_total: Decimal | None,
        grand_total_source: str | None,
        currency: str | None,
        rows_checked: int,
    ) -> None:
        """PR 50: the sheet's total and currency, rewritten at every
        validation from the parsed cells (commercial_service), so a
        re-validation corrects what an earlier one stored. PR 54: and the
        number of line rows the checks ran over."""
        pricing_document.grand_total = grand_total
        pricing_document.grand_total_source = grand_total_source
        pricing_document.currency = currency
        pricing_document.rows_checked = rows_checked
        await self._session.flush()

    async def get_pricing_document(self, pricing_document_id: uuid.UUID) -> PricingDocument | None:
        return await self._session.get(PricingDocument, pricing_document_id)

    async def get_pricing_document_by_sheet(
        self, document_id: uuid.UUID, sheet_name: str
    ) -> PricingDocument | None:
        # uq_pricing_document_sheet (Part C) - the lookup that makes
        # re-ingesting the same uploaded workbook idempotent: reuse the
        # existing pricing_documents row for a sheet rather than creating a
        # second one.
        result = await self._session.execute(
            select(PricingDocument).where(
                PricingDocument.document_id == document_id,
                PricingDocument.sheet_name == sheet_name,
            )
        )
        return result.scalar_one_or_none()

    async def list_pricing_documents_for_tender(
        self, tender_id: uuid.UUID
    ) -> list[PricingDocument]:
        """The bid's pricing sheets that count: those whose document is a
        pricing workbook now (PR 57) and the current version of its file
        (PR 57b). A sheet row is kept when its document is given another
        kind or replaced, and counts again if the kind comes back or the
        replacement is removed; nothing is written to it either way."""
        result = await self._session.execute(
            select(PricingDocument)
            .join(Document, Document.id == PricingDocument.document_id)
            .where(
                PricingDocument.tender_id == tender_id,
                Document.doc_type == DOC_TYPE_PRICING_WORKBOOK,
                Document.superseded_at.is_(None),
            )
        )
        return list(result.scalars().all())

    async def superseded_sheet_ids(self, sheet_ids: set[uuid.UUID]) -> set[uuid.UUID]:
        """PR 57b: those of these sheets whose workbook has been replaced.
        A finding on one is history: it cannot be resolved."""
        if not sheet_ids:
            return set()
        result = await self._session.execute(
            select(PricingDocument.id)
            .join(Document, Document.id == PricingDocument.document_id)
            .where(PricingDocument.id.in_(sheet_ids), Document.superseded_at.is_not(None))
        )
        return set(result.scalars().all())

    async def workbook_units_for_tender(self, tender_id: uuid.UUID) -> dict[uuid.UUID, str | None]:
        """document id -> the unit a person set on it (rupees, lakhs, crores)
        or None, for every pricing workbook of the bid (PR 57), current
        versions only (PR 57b). The pricing sheets' read serves each sheet
        its workbook's unit from this, in one query for the whole list."""
        result = await self._session.execute(
            select(Document.id, Document.amount_unit).where(
                Document.tender_id == tender_id,
                Document.doc_type == DOC_TYPE_PRICING_WORKBOOK,
                Document.superseded_at.is_(None),
            )
        )
        return {document_id: amount_unit for document_id, amount_unit in result.all()}

    # ------------------------------------------------------------------
    # pricing_line_items
    # ------------------------------------------------------------------

    async def create_pricing_line_item(
        self,
        pricing_document_id: uuid.UUID,
        cell_ref: str,
        content_fingerprint: str,
        description: str | None = None,
        raw_value: str | None = None,
        numeric_value: float | None = None,
        formula: str | None = None,
        currency: str | None = None,
        row_number: int | None = None,
        role: str | None = None,
    ) -> PricingLineItem:
        item = PricingLineItem(
            pricing_document_id=pricing_document_id,
            cell_ref=cell_ref,
            description=description,
            raw_value=raw_value,
            numeric_value=numeric_value,
            formula=formula,
            currency=currency,
            content_fingerprint=content_fingerprint,
            row_number=row_number,
            role=role,
        )
        self._session.add(item)
        await self._session.flush()
        return item

    def set_line_item_position(self, item: PricingLineItem, row_number: int, role: str) -> None:
        """PR 54: a cell stored before migration 057 has no role (and a row
        number only where its reference could be read). The next validation
        finds it by its fingerprint and writes both here, from the parse.
        No flush of its own: the caller's commit writes it with the rest."""
        item.row_number = row_number
        item.role = role

    async def list_cells_for_row_page(
        self, pricing_document_id: uuid.UUID, *, after_row: int | None, row_limit: int
    ) -> list[PricingLineItem]:
        """PR 54, the line-items read: the cells of the next `row_limit`
        sheet rows after `after_row`, in row order, in ONE statement however
        many rows the page holds. The inner query picks the page's row
        numbers; the outer one fetches those rows' cells.

        Only a cell with a role is a served cell: one without it was stored
        before PR 54 and is not part of a row yet.

        Paged by row number (a keyset), never by OFFSET: a row is on exactly
        one page whatever is written between two requests."""
        placed = (
            PricingLineItem.pricing_document_id == pricing_document_id,
            PricingLineItem.role.is_not(None),
            PricingLineItem.row_number.is_not(None),
        )
        page_rows = select(PricingLineItem.row_number).where(*placed).distinct()
        if after_row is not None:
            page_rows = page_rows.where(PricingLineItem.row_number > after_row)
        page_rows = page_rows.order_by(PricingLineItem.row_number).limit(row_limit)
        result = await self._session.execute(
            select(PricingLineItem)
            .where(*placed, PricingLineItem.row_number.in_(page_rows))
            .order_by(PricingLineItem.row_number, PricingLineItem.cell_ref)
        )
        return list(result.scalars().all())

    async def get_pricing_line_item_by_fingerprint(
        self, pricing_document_id: uuid.UUID, content_fingerprint: str
    ) -> PricingLineItem | None:
        result = await self._session.execute(
            select(PricingLineItem).where(
                PricingLineItem.pricing_document_id == pricing_document_id,
                PricingLineItem.content_fingerprint == content_fingerprint,
            )
        )
        return result.scalar_one_or_none()

    async def list_line_items_for_pricing_document(
        self, pricing_document_id: uuid.UUID
    ) -> list[PricingLineItem]:
        result = await self._session.execute(
            select(PricingLineItem).where(
                PricingLineItem.pricing_document_id == pricing_document_id
            )
        )
        return list(result.scalars().all())

    async def list_line_items_for_tender(self, tender_id: uuid.UUID) -> list[PricingLineItem]:
        # Cross-doc checks (cross_doc_mismatch) need every line item across
        # every pricing_document for the tender at once, not one document at
        # a time - joined through PricingDocument since PricingLineItem
        # carries no tender_id column of its own (Part C), same shape as
        # ComplianceRepository.list_compliance_entries_for_tender's join
        # through Requirement.
        result = await self._session.execute(
            select(PricingLineItem)
            .join(PricingDocument, PricingDocument.id == PricingLineItem.pricing_document_id)
            .where(PricingDocument.tender_id == tender_id)
        )
        return list(result.scalars().all())

    # ------------------------------------------------------------------
    # pricing_findings
    # ------------------------------------------------------------------

    async def create_pricing_finding(
        self,
        tender_id: uuid.UUID,
        finding_type: str,
        note: str,
        content_fingerprint: str,
        pricing_document_id: uuid.UUID | None = None,
        item_a_ref: dict | None = None,
        item_b_ref: dict | None = None,
        delta: float | None = None,
        severity: str = "major",
    ) -> PricingFinding:
        finding = PricingFinding(
            tender_id=tender_id,
            finding_type=finding_type,
            pricing_document_id=pricing_document_id,
            item_a_ref=item_a_ref,
            item_b_ref=item_b_ref,
            delta=delta,
            severity=severity,
            note=note,
            content_fingerprint=content_fingerprint,
        )
        self._session.add(finding)
        await self._session.flush()
        return finding

    async def get_pricing_finding(self, pricing_finding_id: uuid.UUID) -> PricingFinding | None:
        return await self._session.get(PricingFinding, pricing_finding_id)

    async def get_pricing_finding_by_fingerprint(
        self, tender_id: uuid.UUID, content_fingerprint: str
    ) -> PricingFinding | None:
        result = await self._session.execute(
            select(PricingFinding).where(
                PricingFinding.tender_id == tender_id,
                PricingFinding.content_fingerprint == content_fingerprint,
            )
        )
        return result.scalar_one_or_none()

    async def list_every_pricing_finding_id_for_tender(
        self, tender_id: uuid.UUID
    ) -> list[uuid.UUID]:
        """PR 58 (D15): the id of every pricing finding on the bid, counting
        or not (on a replaced workbook too). Not a reader of what counts, so
        it does not go through list_pricing_findings_for_tender: drafting
        uses it to leave out every evidence link a finding ever made, and a
        link outlives its workbook being replaced. One query."""
        result = await self._session.execute(
            select(PricingFinding.id).where(PricingFinding.tender_id == tender_id)
        )
        return list(result.scalars().all())

    async def list_pricing_findings_for_tender(self, tender_id: uuid.UUID) -> list[PricingFinding]:
        """The bid's pricing findings that count (PR 57): those whose every
        sheet is on a document that is a pricing workbook now and, since
        PR 57b, the current version of its file. Every reader
        of a bid's findings comes through here (the pricing read, readiness,
        the review's counts, the final check, drafting), so a workbook given
        another kind stops counting for all of them at once, and counts
        again if the kind comes back. A finding that names no sheet at all
        is kept: nothing says its workbook is gone.

        Two queries: the findings, then the ids of the sheets that count. A
        cross-sheet finding names its two sheets inside two JSON columns,
        so the test is made here in Python and not in the WHERE clause."""
        result = await self._session.execute(
            select(PricingFinding).where(PricingFinding.tender_id == tender_id)
        )
        findings = list(result.scalars().all())
        if not findings:
            return findings
        current = {sheet.id for sheet in await self.list_pricing_documents_for_tender(tender_id)}
        return [finding for finding in findings if finding_sheet_ids(finding) <= current]

    async def update_pricing_finding(
        self, pricing_finding_id: uuid.UUID, **fields: object
    ) -> PricingFinding:
        finding = await self._session.get(PricingFinding, pricing_finding_id)
        if finding is None:
            raise ValueError(f"PricingFinding {pricing_finding_id} not found")
        for key, value in fields.items():
            setattr(finding, key, value)
        await self._session.flush()
        return finding
