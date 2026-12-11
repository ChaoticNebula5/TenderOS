import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace

from tenderos_backend.agents.commercial.explain_findings import explain_finding
from tenderos_backend.agents.commercial.parse_pricing_workbook import (
    ParsedPricingCell,
    parse_pricing_workbook,
)
from tenderos_backend.agents.llm.client import LLMClient
from tenderos_backend.core.document_kinds import is_priced
from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.db.models.commercial import (
    PricingDocument,
    PricingFinding,
    PricingLineItem,
)
from tenderos_backend.db.models.compliance import DOCUMENT_EXCERPT
from tenderos_backend.db.repositories.commercial import finding_sheet_ids
from tenderos_backend.db.storage import storage
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.document_service import create_synthetic_chunk
from tenderos_backend.domain.services.pricing_checks import (
    LogicalRow,
    PricingFindingDraft,
    check_cross_doc_mismatch,
    check_currency_mismatch,
    check_grand_total,
    check_missing_cells,
    evaluate_row_arithmetic,
    find_duplicate_costs,
    finding_fingerprint,
    group_rows,
    sheet_currency,
    workbook_total,
)


class DocumentNotFoundError(Exception):
    pass


class PricingDocumentNotFoundError(Exception):
    pass


class PricingFindingNotFoundError(Exception):
    pass


class PricingFindingSupersededError(Exception):
    """PR 57b: the finding is on a workbook that has been replaced. It is
    the record of the old file, not something to act on: the replacement's
    own check finds what is still wrong."""


def _fingerprint(*parts: str) -> str:
    return sha256_hex("|".join(parts).encode("utf-8"))


# ----------------------------------------------------------------------
# Workbook ingestion
# ----------------------------------------------------------------------


async def _persist_pricing_cells(
    document_id: uuid.UUID, tender_id: uuid.UUID, cells: list
) -> list[PricingDocument]:
    """The actual persistence step, taking already-parsed cells - split out
    from ingest_pricing_workbook so evaluate_commercial_for_tender can parse
    each workbook exactly once and reuse the same parsed cells for both
    persistence and in-memory checking, instead of fetching+parsing the
    same bytes from object storage twice per document.

    Idempotent on retry: B4's own upload dedup means the same document_id
    always has the same immutable bytes, so re-parsing always produces the
    same cell content and therefore the same content_fingerprint - the
    fingerprint lookup below reuses existing rows rather than re-creating
    them, the same "retry does not duplicate" shape every other block's
    ingestion step already follows.
    """
    cells_by_sheet: dict[str, list] = {}
    for cell in cells:
        cells_by_sheet.setdefault(cell.sheet_name, []).append(cell)

    persisted: list[PricingDocument] = []
    async with UnitOfWork() as uow:
        for sheet_name, sheet_cells in cells_by_sheet.items():
            pricing_document = await uow.commercial.get_pricing_document_by_sheet(
                document_id, sheet_name
            )
            if pricing_document is None:
                pricing_document = await uow.commercial.create_pricing_document(
                    tender_id=tender_id, document_id=document_id, sheet_name=sheet_name
                )

            for cell in sheet_cells:
                item_fingerprint = _fingerprint(
                    str(pricing_document.id),
                    cell.cell_ref,
                    cell.raw_value or "",
                    cell.formula or "",
                )
                existing_item = await uow.commercial.get_pricing_line_item_by_fingerprint(
                    pricing_document.id, item_fingerprint
                )
                if existing_item is None:
                    await uow.commercial.create_pricing_line_item(
                        pricing_document_id=pricing_document.id,
                        cell_ref=cell.cell_ref,
                        content_fingerprint=item_fingerprint,
                        description=cell.description,
                        raw_value=cell.raw_value,
                        numeric_value=cell.numeric_value,
                        formula=cell.formula,
                        currency=cell.currency,
                        row_number=cell.row_number,
                        role=cell.role,
                    )
                elif existing_item.role is None or existing_item.row_number is None:
                    # PR 54: a cell stored before migration 057. Its role
                    # was never stored and cannot be worked out from the
                    # row alone, so this validation, which has just parsed
                    # the header row, writes it.
                    uow.commercial.set_line_item_position(existing_item, cell.row_number, cell.role)
            # PR 50 (decision 0146): the sheet's total and currency, from the
            # same parsed cells, here where both the workflow's commercial
            # step and G9's manual re-validation pass. pricing_line_items
            # keeps no cell roles, so this is the one point that can tell
            # the Total row from a line.
            rows, grand_total = group_rows(sheet_cells)
            total = workbook_total(rows, grand_total)
            await uow.commercial.set_pricing_document_summary(
                pricing_document,
                grand_total=total.value,
                grand_total_source=total.source,
                currency=sheet_currency(rows),
                # PR 54: the line rows the checks run over; the Total row is
                # group_rows' second value and is not one of them.
                rows_checked=len(rows),
            )
            persisted.append(pricing_document)
        await uow.commit()
    return persisted


async def ingest_pricing_workbook(
    document_id: uuid.UUID, tender_id: uuid.UUID
) -> list[PricingDocument]:
    """Standalone entrypoint: fetch the raw .xlsx bytes from object
    storage, parse every sheet, persist. G9's own manual re-validation
    route uses this directly; evaluate_commercial_for_tender below fetches
    and parses itself instead, so it can reuse the same parsed cells for
    checking without a second round-trip to storage.
    """
    async with UnitOfWork() as uow:
        document = await uow.documents.get(document_id)
    if document is None:
        raise DocumentNotFoundError()

    content = await storage.get(document.storage_key)
    cells = parse_pricing_workbook(content)
    return await _persist_pricing_cells(document_id, tender_id, cells)


# ----------------------------------------------------------------------
# Deterministic checks + LLM explanation + persistence
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class _DocumentRows:
    pricing_document_id: uuid.UUID
    rows: list[LogicalRow]
    grand_total: ParsedPricingCell | None  # group_rows' own second return value


async def _draft_findings_for_tender(
    document_rows: list[_DocumentRows],
) -> list[PricingFindingDraft]:
    drafts: list[PricingFindingDraft] = []
    for doc in document_rows:
        single_doc_drafts: list[PricingFindingDraft] = []
        for row in doc.rows:
            arithmetic_finding = evaluate_row_arithmetic(row)
            if arithmetic_finding is not None:
                single_doc_drafts.append(arithmetic_finding)
        single_doc_drafts.extend(find_duplicate_costs(doc.rows))
        single_doc_drafts.extend(check_missing_cells(doc.rows))
        single_doc_drafts.extend(check_currency_mismatch(doc.rows))
        grand_total_finding = check_grand_total(doc.rows, doc.grand_total)
        if grand_total_finding is not None:
            single_doc_drafts.append(grand_total_finding)

        # B16 Group 6: tag every single-document draft with the document
        # it came from - the check functions above are pure (rows in,
        # drafts out) and have no document identity to set this
        # themselves, so it's stamped on here, at the one place that
        # still knows which pricing_document these rows belong to.
        drafts.extend(
            replace(draft, pricing_document_id=doc.pricing_document_id)
            for draft in single_doc_drafts
        )

    cross_doc_input = [(str(doc.pricing_document_id), doc.rows) for doc in document_rows]
    drafts.extend(check_cross_doc_mismatch(cross_doc_input))
    return drafts


async def evaluate_commercial_for_tender(
    client: LLMClient,
    model: str,
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None = None,
    task_id: uuid.UUID | None = None,
    operation_id: uuid.UUID | None = None,
    reviewer_note: str | None = None,
    before_each_call: Callable[[], Awaitable[None]] | None = None,
) -> list[PricingFinding]:
    """The full pipeline: ingest every pricing workbook of this tender, run
    every deterministic check across all of them together
    (cross_doc_mismatch needs every sheet at once, not one at a time), then
    explain and persist each finding.

    PR 57: which documents are priced is decided by kind
    (core.document_kinds.is_priced: the kind pricing_workbook on a file the
    reader opens), not by the file's name. Before, every .xlsx on the bid
    was priced, so a spreadsheet annexure was read as prices. A person now
    gives a document its kind (document_service.set_document_kind), and a
    document given another kind is not priced by the next check; its stored
    sheets and findings stop counting through the repository's two list
    methods, and nothing is deleted.

    PR 57b: list_for_tender answers current versions only, so a replaced
    workbook is not priced. A finding on a later version's sheet has its
    workbook in its identity (pricing_checks.finding_fingerprint).

    PR 59 (B10, D12): on a Pricing send-back the node passes the reviewer's
    `reviewer_note`. The deterministic checks run again in full; a finding
    already stored is reused by fingerprint exactly as on any re-check, so
    its explanation, severity and any person's resolution are kept, and
    only a finding that is new is explained, with the note.

    PR 59 (D15): `before_each_call` is awaited before each new finding's
    explanation (a stored finding costs nothing and is not checked). The
    commercial node passes its run check; whatever it raises passes through.
    """
    async with UnitOfWork() as uow:
        documents = await uow.documents.list_for_tender(tender_id)
    workbooks = [d for d in documents if is_priced(d.doc_type, d.filename)]

    document_rows: list[_DocumentRows] = []
    # sheet id -> (its workbook's document id, that document's version).
    sheet_documents: dict[str, tuple[str, int]] = {}
    for document in workbooks:
        content = await storage.get(document.storage_key)
        cells = parse_pricing_workbook(content)
        pricing_documents = await _persist_pricing_cells(document.id, tender_id, cells)

        cells_by_sheet: dict[str, list] = {}
        for cell in cells:
            cells_by_sheet.setdefault(cell.sheet_name, []).append(cell)

        for pricing_document in pricing_documents:
            sheet_documents[str(pricing_document.id)] = (str(document.id), document.version)
            sheet_cells = cells_by_sheet.get(pricing_document.sheet_name, [])
            rows, grand_total = group_rows(sheet_cells)
            document_rows.append(_DocumentRows(pricing_document.id, rows, grand_total))

    drafts = await _draft_findings_for_tender(document_rows)

    persisted: list[PricingFinding] = []
    for draft in drafts:
        # Phase 4 Stage 2: look the finding up before explaining it. The
        # fingerprint depends only on the draft, never on the explanation, so
        # a finding already stored needs no LLM call: a re-validation (or a
        # duplicate delivery of one) pays only for findings that are new.
        # The lookup runs in its own short transaction so no transaction is
        # held open across the LLM call below.
        fingerprint = finding_fingerprint(str(tender_id), draft, sheet_documents)
        async with UnitOfWork() as uow:
            stored = await uow.commercial.get_pricing_finding_by_fingerprint(tender_id, fingerprint)
        if stored is not None:
            persisted.append(stored)
            continue

        if before_each_call is not None:
            await before_each_call()
        explanation = await explain_finding(
            client,
            model,
            draft,
            tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
            operation_id=operation_id,
            reviewer_note=reviewer_note,
        )
        async with UnitOfWork() as uow:
            # Checked again: a concurrent run (the workflow's commercial step
            # and a manual re-validation) may have stored it during the call.
            existing = await uow.commercial.get_pricing_finding_by_fingerprint(
                tender_id, fingerprint
            )
            if existing is None:
                finding = await uow.commercial.create_pricing_finding(
                    tender_id=tender_id,
                    finding_type=draft.finding_type,
                    note=f"{draft.note} {explanation.explanation}",
                    content_fingerprint=fingerprint,
                    pricing_document_id=draft.pricing_document_id,
                    item_a_ref=draft.item_a_ref,
                    item_b_ref=draft.item_b_ref,
                    delta=draft.delta,
                    severity=explanation.severity,
                )
            else:
                finding = existing
            await uow.commit()
        persisted.append(finding)
    return persisted


# ----------------------------------------------------------------------
# Human review (G9)
# ----------------------------------------------------------------------


def pricing_finding_evidence_fingerprint(finding_id: uuid.UUID, suffix: str | None = None) -> str:
    """Shared with proposal_service.py's _pricing_finding_fingerprints,
    which needs the same fingerprints to keep these links out of
    drafting's context (PR 58, D15) - one formula, not two
    independently-maintained copies that could drift (this project's own
    recurring "duplicated path" lesson).
    suffix distinguishes cross_doc_mismatch's two links ("a"/"b") from
    every other finding type's single one (None).
    """
    return sha256_hex(
        "|".join(["pricing_finding_evidence", str(finding_id), suffix or ""]).encode("utf-8")
    )


async def _materialize_one_pricing_evidence_link(
    uow: UnitOfWork, finding: PricingFinding, pricing_document_id: uuid.UUID, suffix: str | None
) -> None:
    fingerprint = pricing_finding_evidence_fingerprint(finding.id, suffix)
    existing = await uow.compliance.get_evidence_link_by_fingerprint(finding.tender_id, fingerprint)
    if existing is not None:
        return
    pricing_document = await uow.commercial.get_pricing_document(pricing_document_id)
    if pricing_document is None:
        return
    # No vector, on purpose (plan item 82, KNOWN_LIMITATIONS.md). A pricing
    # document is a tender document (organization_id NULL), and the only
    # vector search, search_chunks_vector_for_org, filters on
    # Document.organization_id; retrieval then keeps only chunks a knowledge
    # item cites, which this one never is. So no code reads this vector, and
    # embedding it made the api's first resolve load torch and the model
    # (8.6 to 9.7 s cold, measured, against the E2E's 10 s wait). Any future
    # tender-scoped vector search must embed or backfill these chunks first.
    chunk = await create_synthetic_chunk(
        uow, pricing_document.document_id, finding.note, embed=False
    )
    await uow.compliance.create_evidence_link(
        tender_id=finding.tender_id,
        source_kind=DOCUMENT_EXCERPT,
        content_fingerprint=fingerprint,
        source_chunk_id=chunk.id,
        excerpt=finding.note,
        verified=True,
        validity_status="valid",
    )
    # An evidence link is a graph node, so the bid's graph is stale until
    # re-projected, even though no check reads an unlinked one yet (plan
    # item 95, user decision Q3: no exception). Once per transaction, so a
    # cross-document finding's two links bump once.
    await uow.tenders.bump_state_version(finding.tender_id)


async def _ground_pricing_finding(uow: UnitOfWork, finding: PricingFinding) -> None:
    """B16 Group 6: resolved pricing findings become real, citable
    evidence - Option C from the citation-correctness follow-up
    (KNOWN_LIMITATIONS.md's [B9] entry). A resolved finding is a
    statement about a specific, real, already-uploaded pricing document,
    so representing it as a document_excerpt EvidenceLink (a synthetic
    chunk quoting the finding's own note, the same pattern
    import_certification_row already established for certifications) is
    accurate, not a workaround - and needs zero change to evidence_links'
    own schema or any of its existing readers (compliance coverage,
    red-team contradiction detection, the trace UI all already handle an
    ordinary document_excerpt link).

    cross_doc_mismatch is the one finding type genuinely about two
    documents at once - checked directly against pricing_checks.py, not
    assumed: item_a_ref/item_b_ref are already symmetric, equally-weighted
    references, and the finding's own note quotes both sides ("X is
    priced at V1 in document A, but V2 in document B") with neither
    privileged as the one being challenged. So it gets two evidence
    links, one per document, not one arbitrarily chosen side. Every
    other finding type has exactly one pricing_document_id (migration
    015) and gets one link.

    Idempotent by construction: resolve_pricing_finding_in_uow has no
    guard against being called again on an already-resolved finding, so
    this checks get_evidence_link_by_fingerprint first rather than
    crashing or duplicating evidence on a repeat resolve action.
    """
    if finding.finding_type == "cross_doc_mismatch":
        for suffix, ref in (("a", finding.item_a_ref), ("b", finding.item_b_ref)):
            if ref is None:
                continue
            await _materialize_one_pricing_evidence_link(
                uow, finding, uuid.UUID(ref["pricing_document_id"]), suffix
            )
        return
    if finding.pricing_document_id is not None:
        await _materialize_one_pricing_evidence_link(
            uow, finding, finding.pricing_document_id, None
        )
    # else: neither item_a_ref/item_b_ref nor pricing_document_id is set -
    # shouldn't happen for any of the 8 known finding types (migration
    # 015, PricingFindingDraft's own field docstrings), but a resolve
    # action must not crash over a data gap it can't help - the finding
    # just stays ungrounded, same as before this fix existed.


async def resolve_pricing_finding_in_uow(
    uow: UnitOfWork, pricing_finding_id: uuid.UUID, actor_user_id: uuid.UUID
) -> PricingFinding:
    """The transaction-open, no-commit core of resolve_pricing_finding,
    which opens its own UnitOfWork, calls this and commits once - see
    compliance_service.approve_compliance_entry_in_uow's own docstring.

    PR 52 (decision 0148): resolving a finding already resolved writes no
    audit row (pricing_finding_resolve is in the bid's history, where a
    second click showed a second resolve). Only a person resolves a pricing
    finding, so already resolved is that person's act, recorded once. The
    grounding still runs: it is idempotent (its fingerprint check), so a
    repeat adds no link and no bump."""
    finding = await uow.commercial.get_pricing_finding(pricing_finding_id)
    if finding is None:
        raise PricingFindingNotFoundError()
    # Plan item 59: the tender first, before the finding's row and any
    # document's synthetic-chunk lock (_ground_pricing_finding). A
    # cross-sheet finding grounds two documents; two such findings over the
    # same sheets in opposite orders, each holding one document and wanting
    # the other, or the tender its bump takes, could deadlock. Holding the
    # tender first, resolves on one bid take their turn here instead.
    tender = await uow.tenders.get_for_update(finding.tender_id)
    if tender is None:
        raise DocumentNotFoundError()
    # Read again under the tender's lock: a resolve of the same finding that
    # committed while this one waited is seen (its evidence link too).
    await uow.session.refresh(finding)
    # PR 57b: a finding on a replaced workbook is not resolved. Read under
    # the tender's lock, which a replace takes, after its other writes,
    # before it sets links on the old version invalid. A replace that has
    # not committed is not seen here, so this resolve goes on: its note's
    # chunk is inserted on the workbook (the replace's lock on the document
    # row lets a row naming the document through), it commits, and the
    # replace, which was waiting for the tender, then sets this resolve's
    # new link invalid with the others. Only a resolve that starts after
    # the replace has committed sees the workbook replaced. A finding whose
    # workbook was only given another kind is resolved as before (PR 57):
    # the kind can come back.
    if await uow.commercial.superseded_sheet_ids(finding_sheet_ids(finding)):
        raise PricingFindingSupersededError()

    before = {"resolved": finding.resolved}
    updated = await uow.commercial.update_pricing_finding(pricing_finding_id, resolved=True)
    await _ground_pricing_finding(uow, updated)
    if not before["resolved"]:
        await uow.audit.create(
            organization_id=tender.organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action="pricing_finding_resolve",
            tender_id=tender.id,
            target_type="pricing_finding",
            target_id=pricing_finding_id,
            before=before,
            after={"resolved": True},
        )
    return updated


async def resolve_pricing_finding(
    pricing_finding_id: uuid.UUID, actor_user_id: uuid.UUID
) -> PricingFinding:
    async with UnitOfWork() as uow:
        updated = await resolve_pricing_finding_in_uow(uow, pricing_finding_id, actor_user_id)
        await uow.commit()
        return updated


async def list_pricing_documents_for_tender(tender_id: uuid.UUID) -> list[PricingDocument]:
    async with UnitOfWork() as uow:
        return await uow.commercial.list_pricing_documents_for_tender(tender_id)


@dataclass(frozen=True)
class PricedSheet:
    """A pricing sheet as the pricing read serves it (PR 57): the sheet row,
    and the unit a person set on its workbook (None until one is set). The
    unit is the document's, so it is read beside the sheet, never copied
    onto it."""

    pricing_document: PricingDocument
    amount_unit: str | None


async def list_priced_sheets_for_tender(tender_id: uuid.UUID) -> list[PricedSheet]:
    """The bid's pricing sheets that count, each with its workbook's unit.
    Two statements whatever the number of sheets."""
    async with UnitOfWork() as uow:
        sheets = await uow.commercial.list_pricing_documents_for_tender(tender_id)
        units = await uow.commercial.workbook_units_for_tender(tender_id) if sheets else {}
    return [PricedSheet(sheet, units.get(sheet.document_id)) for sheet in sheets]


async def list_pricing_findings_for_tender(tender_id: uuid.UUID) -> list[PricingFinding]:
    async with UnitOfWork() as uow:
        return await uow.commercial.list_pricing_findings_for_tender(tender_id)


async def get_pricing_document(pricing_document_id: uuid.UUID) -> PricingDocument | None:
    async with UnitOfWork() as uow:
        return await uow.commercial.get_pricing_document(pricing_document_id)


# ----------------------------------------------------------------------
# The line-items read (PR 54, decision 0150)
# ----------------------------------------------------------------------

LINE_ITEMS_READY = "ready"
LINE_ITEMS_VALIDATE_AGAIN = "validate_again"

_TOTAL_ROLE = "grand_total"


@dataclass(frozen=True)
class SheetRow:
    """One row of a pricing sheet, put back together from its stored cells.
    `cells` is keyed by role; the Total row holds one cell, under
    "line_total", and `is_total` says so."""

    row_number: int
    description: str | None
    is_total: bool
    cells: dict[str, PricingLineItem]
    currency: str | None


@dataclass(frozen=True)
class LineItemsPage:
    pricing_document: PricingDocument
    state: str
    rows: list[SheetRow]
    next_row: int | None


def _sheet_row(row_number: int, cells: list[PricingLineItem]) -> SheetRow:
    by_role = {cell.role: cell for cell in cells if cell.role is not None}
    total = by_role.get(_TOTAL_ROLE)
    if total is not None:
        return SheetRow(
            row_number=row_number,
            description=total.description,
            is_total=True,
            cells={"line_total": total},
            currency=total.currency,
        )
    return SheetRow(
        row_number=row_number,
        description=cells[0].description,
        is_total=False,
        cells=by_role,
        # Every cell of a row carries the row's currency (the parser reads
        # it once per row), so the first cell that has one is the row's.
        currency=next((cell.currency for cell in cells if cell.currency), None),
    )


async def list_line_items(
    pricing_document_id: uuid.UUID, *, after_row: int | None, limit: int
) -> LineItemsPage | None:
    """A page of one sheet's rows, from its stored cells; None when the
    sheet does not exist. Two statements whatever the page's size.

    `state`: a sheet validated since PR 54 has `rows_checked` and a role on
    every cell of its last parse, and is "ready". One never validated since
    has cells with no role: no row can be built from them, so the answer is
    "validate_again" and no rows, never a guess at which cell is the cost
    and which the quantity."""
    async with UnitOfWork() as uow:
        pricing_document = await uow.commercial.get_pricing_document(pricing_document_id)
        if pricing_document is None:
            return None
        if pricing_document.rows_checked is None:
            return LineItemsPage(pricing_document, LINE_ITEMS_VALIDATE_AGAIN, [], None)
        # One row past the page says whether another page follows.
        cells = await uow.commercial.list_cells_for_row_page(
            pricing_document_id, after_row=after_row, row_limit=limit + 1
        )

    cells_by_row: dict[int, list[PricingLineItem]] = {}
    for cell in cells:
        if cell.row_number is not None:
            cells_by_row.setdefault(cell.row_number, []).append(cell)
    rows = [_sheet_row(number, row_cells) for number, row_cells in sorted(cells_by_row.items())]
    more = len(rows) > limit
    rows = rows[:limit]
    return LineItemsPage(
        pricing_document=pricing_document,
        state=LINE_ITEMS_READY,
        rows=rows,
        next_row=rows[-1].row_number if more else None,
    )
