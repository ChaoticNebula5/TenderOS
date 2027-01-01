import re
import unicodedata
import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal

from sqlalchemy import func

from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.core.unset import UNSET, Maybe
from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.models.document import CHUNK_ORIGIN_PARSED, DocumentChunk
from tenderos_backend.db.models.requirement import (
    RAISED_BY_EXTRACTION,
    ClarificationItem,
    Requirement,
    SubmissionItem,
)
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.requirement_source import causes_holding, settle
from tenderos_backend.domain.services import claim_regrounding
from tenderos_backend.domain.services.cited_sources import CitedSource, cited_sources_in_uow
from tenderos_backend.ingestion.chunk import carried_overlap, normalize_text

_CATEGORY_PREFIX = {
    "technical": "TECH",
    "staffing": "STAFF",
    "experience": "EXP",
    "commercial": "COM",
    "eligibility": "ELIG",
    "submission": "SUB",
    "legal": "LEGAL",
    "security": "SEC",
    "other": "OTHER",
}


class RequirementNotFoundError(Exception):
    pass


class SubmissionItemNotFoundError(Exception):
    pass


class SubmissionItemDocumentNotOnBidError(Exception):
    """PR 61 (D17): the document a submission item would be matched to is
    not a current document of the item's bid (another bid's, another
    organisation's, a library document, an older version, or none)."""


class CrossTenderOperationError(Exception):
    """Raised by merge when the given requirement_ids don't all belong to the
    same tender - merging across tenders would violate the tenant invariant
    (Build Guide 'every referenced requirement... same tenant')."""


class RepeatedRequirementError(Exception):
    """Raised by merge when one requirement id is given twice (plan item
    126): the first id is the survivor, so a repeat would delete it."""


class RequirementRejectedError(Exception):
    """Raised by merge and split when a requirement given is rejected (plan
    item 126): it is out of the bid, and is brought back (un-rejected) first.
    Merging it would carry it back in; splitting it in place would leave the
    first part rejected and the others live."""

    def __init__(self, display_codes: list[str]) -> None:
        super().__init__(", ".join(display_codes))
        self.display_codes = display_codes


@dataclass(frozen=True)
class ComplianceDecision:
    """One original's compliance decision, as a merge conflict names it."""

    display_code: str
    status: str
    decided_by: str
    human_approved: bool


class MergeComplianceConflictError(Exception):
    """Raised by merge when the originals' compliance decisions disagree
    (plan item 126, Q2 a): a different status or a different approval.
    Nothing is written; the reviewer makes them agree on the Compliance page
    and merges again."""

    def __init__(self, decisions: list[ComplianceDecision]) -> None:
        super().__init__(
            "; ".join(
                f"{d.display_code}: {d.status}, decided by {d.decided_by}, "
                f"{'approved' if d.human_approved else 'not approved'}"
                for d in decisions
            )
        )
        self.decisions = decisions


def _fingerprint(*parts: str) -> str:
    return sha256_hex("|".join(parts).encode("utf-8"))


async def _next_display_code(uow: UnitOfWork, tender_id: uuid.UUID, category: str) -> str:
    """The bid's next display code for this category's prefix ("ELIG-004"),
    from its counter (migration 046), so a number is never handed out twice,
    even after a merge deletes the row that held it. Extraction and split
    call it under the bid's requirement-set lock; it is safe without one, as
    the counter's upsert locks its row, so two takers get two numbers."""
    prefix = _CATEGORY_PREFIX[category]
    return f"{prefix}-{await uow.requirements.next_display_number(tender_id, prefix):03d}"


@dataclass(frozen=True)
class RequirementDraft:
    """What the extraction agent hands back per requirement (agents/schemas
    mirrors this shape for LLM structured-output validation) - document_id
    travels alongside source_chunk_id because I2's fingerprint formula needs
    it and the batcher already knows it from the join query that built the
    batch, so persistence never needs a second lookup per item."""

    requirement_text: str
    category: str
    mandatory: bool
    source_chunk_id: uuid.UUID
    document_id: uuid.UUID
    confidence: float | None = None


@dataclass(frozen=True)
class SubmissionItemDraft:
    name: str
    mandatory: bool
    source_chunk_id: uuid.UUID | None = None


@dataclass(frozen=True)
class ClarificationDraft:
    question: str
    reason: str | None = None
    requirement_id: uuid.UUID | None = None


_WORD = re.compile(r"[\w\[\]-]+")


def _words(text: str) -> set[str]:
    """A text's words for the overlap check: NFKC-normalized, casefolded,
    every character but word characters (any script's letters and digits),
    brackets and hyphens a separator (the planted "[REQ-024]" stays one
    word). Unicode-aware, so an accented or non-Latin word is checked like
    any other rather than dropped (security review of PR 38: an ASCII-only
    pattern checked only a mixed text's ASCII words).

    NFKC first (plan item 126), on both sides: chunk text is stored as the
    parser read it (normalize_text only collapses whitespace), and the
    model's requirement text need not be in the same form. A decomposed
    accent (an "e" then a combining accent, as some editors save it) is not
    a word character and would split the word; full-width letters casefold
    to full-width letters. pdfplumber expands the Latin ligatures itself, and
    casefold expands them too, so a ligature already matched."""
    return set(_WORD.findall(unicodedata.normalize("NFKC", text).casefold()))


# Plan item 127 (user decision 2026-11-29, Q3 changed again after the
# review): punctuation inside a requirement can carry meaning (2,500 against
# 2.500, "required?" against "required.", a colon that turns a sentence into
# a list heading), and no rule can tell a harmless punctuation fix from a
# meaningful one, as no rule can tell a typo fix from "shall" becoming "may".
# So only the curly quotes are read as straight ones, and one full stop at
# the very end is dropped; every other character counts, the symbols that
# _WORD above would drop included.
_STRAIGHT_QUOTES = str.maketrans({"‘": "'", "’": "'", "“": '"', "”": '"'})


def _comparable(text: str) -> str:
    """A requirement's text as the "did it change" rule compares it: NFKC,
    casefolded, curly quotes straight, whitespace collapsed, and one full
    stop at the very end removed. NFKC first, so a full-width letter, digit
    or mark is the plain one, and a decomposed accent is one character, as in
    _words."""
    folded = unicodedata.normalize("NFKC", text).casefold().translate(_STRAIGHT_QUOTES)
    return " ".join(folded.split()).removesuffix(".").rstrip()


def _text_changed(before: str, after: str) -> bool:
    """Whether an edit changed what a requirement says (plan item 127): its
    compliance decision is then reopened and its verdict reset (Q4 a: one
    rule for both). A change of spacing, capitals, curly against straight
    quotes, or a full stop at the very end alone is not; any other character
    is, a punctuation fix or a corrected typo included, since no rule can
    tell one from "shall" becoming "may". Also judges a compliance
    decision against the words it was made for
    (compliance_service.persist_compliance_decision)."""
    return _comparable(before) != _comparable(after)


def wording_hash(text: str) -> str:
    """PR 56 (D6): the identity of a requirement's wording, as stored in
    compliance_entries.analysed_text_hash: SHA-256 of the same normalised
    form _text_changed compares, 64 lower-case hex characters. So two
    wordings have one hash exactly when _text_changed says they are the
    same, and "the analysis answered this wording" can never disagree with
    "the wording changed"."""
    return sha256_hex(_comparable(text).encode("utf-8"))


def _overlapping_neighbours(a: DocumentChunk, b: DocumentChunk) -> bool:
    """Two chunks _pack_units could have carried text between: parsed chunks
    of one document, one index apart, with the same parent and the same
    provenance (page, sheet, cell range, heading path), since it carries only
    inside one provenance group (ingestion/chunk.py)."""
    return (
        a.document_id == b.document_id
        and a.origin == CHUNK_ORIGIN_PARSED
        and b.origin == CHUNK_ORIGIN_PARSED
        and abs(a.chunk_index - b.chunk_index) == 1
        and a.parent_chunk_id == b.parent_chunk_id
        and a.page_num == b.page_num
        and a.sheet_name == b.sheet_name
        and a.cell_range == b.cell_range
        and a.heading_path == b.heading_path
    )


def _in_carried_overlap(normalized_text: str, a: DocumentChunk, b: DocumentChunk) -> bool:
    """Whether every word of the requirement is in the lines carried between
    the two chunks (user decision Q1 a: every word). The model restates a
    requirement (observed: "[REQ-024] The platform is encouraged ..." from
    "The platform [REQ-024] is encouraged ..."), so its text is checked by
    its words, not verbatim; on the real-provider run every one of the 22
    doubled rows scored every word."""
    earlier, later = (a, b) if a.chunk_index < b.chunk_index else (b, a)
    words = _words(normalized_text)
    return bool(words) and words <= _words(carried_overlap(earlier.chunk_text, later.chunk_text))


async def _same_requirement(
    uow: UnitOfWork, tender_id: uuid.UUID, draft: RequirementDraft, normalized: str
) -> Requirement | None:
    """Plan item 125: the existing row (rejected ones included) this draft is
    another copy of, or None.

    - A row with exactly this text that already cites the draft's chunk (a
      second extraction, finding a copy recorded before): whatever its flags,
      as the exact key ignores them.
    - Otherwise a row with exactly this text, category and mandatory flag that
      cites an overlapping neighbour of the draft's chunk, with the
      requirement inside the lines carried between them.

    - Plan item 126: otherwise the row that this text's key in an
      overlapping neighbour chunk finds, with the requirement inside the
      lines carried between them. This finds a row a person has since
      edited, merged, split or re-flagged, which the text no longer finds:
      its keys still name the text extraction first found. A row a person has
      reviewed has the person's flags now, so its flags are not compared (a
      match changes nothing on the row); an unreviewed row's must agree.

    Never the same sentence in a distant section, across a page or heading,
    in another document, outside the carried lines, or in other words.
    """
    candidates = await uow.requirements.list_by_normalized_text(tender_id, normalized)
    citations = await uow.requirements.list_citations([row.id for row in candidates])
    for row in candidates:
        if draft.source_chunk_id in citations[row.id]:
            return row
    draft_chunk = await uow.documents.get_chunk(draft.source_chunk_id)
    if draft_chunk is None:
        return None
    for row in candidates:
        if row.category != draft.category or row.mandatory != draft.mandatory:
            continue
        for chunk_id in citations[row.id]:
            cited = await uow.documents.get_chunk(chunk_id)
            if (
                cited is not None
                and _overlapping_neighbours(cited, draft_chunk)
                and _in_carried_overlap(normalized, cited, draft_chunk)
            ):
                return row
    for neighbour in await uow.documents.list_adjacent_parsed_chunks(draft_chunk):
        if not _overlapping_neighbours(neighbour, draft_chunk):
            continue
        keyed = await uow.requirements.get_by_fingerprint(
            tender_id, _fingerprint(str(neighbour.document_id), str(neighbour.id), normalized)
        )
        if keyed is None:
            continue
        if not keyed.human_reviewed and (
            keyed.category != draft.category or keyed.mandatory != draft.mandatory
        ):
            continue
        if _in_carried_overlap(normalized, neighbour, draft_chunk):
            return keyed
    return None


async def _earlier_versions(
    uow: UnitOfWork, document_id: uuid.UUID, cache: dict[uuid.UUID, set[uuid.UUID]]
) -> set[uuid.UUID]:
    """PR 57b: the versions the document replaced, directly or through
    others, read once per document per call through supersedes_document_id
    (uq_document_successor keeps the versions of a bid's file one line)."""
    if document_id not in cache:
        earlier: set[uuid.UUID] = set()
        document = await uow.documents.get(document_id)
        while document is not None and document.supersedes_document_id is not None:
            if document.supersedes_document_id in earlier:
                break
            earlier.add(document.supersedes_document_id)
            document = await uow.documents.get(document.supersedes_document_id)
        cache[document_id] = earlier
    return cache[document_id]


async def _adopted_requirement(
    uow: UnitOfWork,
    tender_id: uuid.UUID,
    draft: RequirementDraft,
    normalized: str,
    versions: dict[uuid.UUID, set[uuid.UUID]],
) -> Requirement | None:
    """PR 57b (adoption), the rule after _same_requirement's three: a live
    requirement read from an earlier version of the draft's document, with
    exactly the draft's normalised text. A replaced RFP's next extraction
    then keeps the requirements it finds again, word for word, instead of
    making each again under a new key beside the old one.

    Judged by state, not by the stored mark: the row's primary source is on
    an earlier version now, whatever reason its mark reads (a mark's reason
    can move to another cause, or a person can clear it while the source is
    still the old version). Rejected rows are not adopted: a person set
    them aside. An unreviewed row must agree on category and mandatory, as
    the third rule asks; a reviewed row has the person's flags. Never a row
    on an unrelated document with the same words: the draft's document must
    have replaced the row's."""
    earlier = await _earlier_versions(uow, draft.document_id, versions)
    if not earlier:
        return None
    for row in await uow.requirements.list_by_normalized_text(tender_id, normalized):
        if row.rejected_at is not None or row.source_chunk_id is None:
            continue
        if not row.human_reviewed and (
            row.category != draft.category or row.mandatory != draft.mandatory
        ):
            continue
        source = await uow.documents.get_chunk(row.source_chunk_id)
        if source is not None and source.document_id in earlier:
            return row
    return None


@dataclass(frozen=True)
class SourceMarksSettled:
    """What settle_source_marks wrote: how many requirements it marked, and
    how many marks it cleared. A mark whose reason moved to another cause
    is in neither count."""

    marked: int = 0
    cleared: int = 0


async def settle_source_marks(
    uow: UnitOfWork,
    requirement_ids: list[uuid.UUID],
    *,
    began: str | None = None,
    newly_written: bool = False,
) -> SourceMarksSettled:
    """PR 57: bring these requirements' source marks in line with their
    sources as they are now. The one caller of
    domain.requirement_source.settle, and so the one place an automatic
    writer sets or clears a mark: a change of a document's kind, extraction
    writing a requirement, a restore, a split's new parts. None of them
    clears a mark for its own reason; each asks here, and a mark stays while
    any cause holds for the requirement's source.

    `began` is the cause the caller's event started for all of them (a kind
    set away from a source: not_a_source), or None when the event could
    only have ended one (a kind set to a source). `newly_written` is for
    rows that have just come into the live set (created, restored): a cause
    that holds for one of them counts as beginning now, since nobody has
    looked at that row with its source as it is.

    A set-aside requirement is skipped: it has no mark
    (ck_requirement_source_mark_live), and nobody is asked to review it.

    The caller holds the bid's requirement-set lock, so the set of rows is
    still; the rows read are locked here in id order. Writes only the rows
    whose answer differs, and leaves updated_at alone. No state version
    moves: the mark is not in the graph, and readiness reads it afresh.
    """
    writes: dict[uuid.UUID, str | None] = {}
    marked = cleared = 0
    for state in await uow.requirements.source_states(requirement_ids):
        if state.set_aside:
            continue
        holding = causes_holding(state.doc_type, superseded=state.superseded, retired=state.retired)
        row_began = (holding[0] if holding else None) if newly_written else began
        reason = settle(state.stored_reason, holding, row_began)
        if reason == state.stored_reason:
            continue
        writes[state.requirement_id] = reason
        marked += state.stored_reason is None
        cleared += reason is None
    await uow.requirements.set_source_marks(writes)
    return SourceMarksSettled(marked=marked, cleared=cleared)


async def existing_texts_by_chunk(tender_id: uuid.UUID) -> dict[uuid.UUID, list[str]]:
    """PR 59 (B10, D9): for each chunk, the current wording of every
    requirement of the bid that cites it, rejected ones included, for a
    Requirements send-back to show as already extracted. A requirement that
    cites two chunks is listed under both. A person's edit shows as edited:
    the model is told what the bid holds now. Two statements, whatever the
    bid's size."""
    async with UnitOfWork() as uow:
        requirements = await uow.requirements.list_for_tender(tender_id, include_rejected=True)
        citations = await uow.requirements.list_citations([r.id for r in requirements])
    by_chunk: dict[uuid.UUID, list[str]] = {}
    for requirement in requirements:
        for chunk_id in citations.get(requirement.id, []):
            by_chunk.setdefault(chunk_id, []).append(requirement.requirement_text)
    return by_chunk


async def requirement_ids_for_tender(tender_id: uuid.UUID) -> set[uuid.UUID]:
    """PR 59 (D9): every requirement id the bid has now, rejected ones
    included. Read before a send-back pass persists, so the pass can tell the
    rows it created (verified) from the rows it found again (left as people
    left them)."""
    async with UnitOfWork() as uow:
        return {
            r.id for r in await uow.requirements.list_for_tender(tender_id, include_rejected=True)
        }


async def persist_extraction_results(
    tender_id: uuid.UUID, drafts: list[RequirementDraft]
) -> list[Requirement]:
    """Called once by orchestration/nodes/requirement.py's real extraction
    node, after the LLM call(s) return - never by an API route (line 538: no
    LLM/eval work inside a FastAPI request, and this is downstream of that
    same call). Fingerprint-based dedup means a retried workflow run replays
    safely: existing rows are returned as-is, only genuinely new content
    creates a row.

    Plan item 125: a requirement the chunker's overlap put whole in two
    neighbouring chunks is found from both, and the two copies' keys differ
    only in their chunk. _same_requirement recognises the second copy (and a
    copy found again by a later extraction), which then adds its chunk to the
    row's citations instead of making a row. All drafts persist in this one
    transaction, so the rows created earlier in the batch are seen here.

    Returns each requirement once, in the order it was first met: a second
    copy (an overlap copy, or the same requirement twice from one chunk)
    resolves to a row already in the list. The extraction node verifies once
    per entry (a model call) and counts the entries in its task output.

    Plan item 126: keys are read from requirement_keys, so a key a merge or
    split moved finds the row it now names; a copy that _same_requirement
    matches records its own key there, so the next extraction finds it
    directly. The tender's requirement-set lock is taken first, so a merge
    or split never commits between a key's lookup and its citation: without
    it, a merge could delete the row a key just found, and the citation
    would fail its foreign key or the deleted row be returned.

    PR 57: a row created here is settled before the commit
    (settle_source_marks). Extraction reads only documents of a kind that
    holds requirements, but a person can change a document's kind while an
    extraction that listed it is still running; the change takes the same
    requirement-set lock, so either it marked the rows already written or
    this marks the ones written after it. No order leaves one unmarked.

    PR 57b: a draft no rule above matches may be adopted
    (_adopted_requirement): a live requirement read from an earlier version
    of the draft's document, with the same words. It takes the draft's chunk
    as its primary source and gains a citation on it and the draft's key;
    its other citations stay (served as from a superseded document). It is
    then settled with no cause beginning, read against its new source, so
    a `replaced` mark ends when nothing else holds. Nothing projected moves
    (the graph does not read a requirement's source), so adoption alone
    does not bump.
    """
    persisted: list[Requirement] = []
    async with UnitOfWork() as uow:
        await uow.requirements.lock_tender_requirements(tender_id)
        created_ids: list[uuid.UUID] = []
        adopted_ids: list[uuid.UUID] = []
        versions: dict[uuid.UUID, set[uuid.UUID]] = {}
        created_any = False
        for draft in drafts:
            normalized = normalize_text(draft.requirement_text)
            fingerprint = _fingerprint(
                str(draft.document_id), str(draft.source_chunk_id), normalized
            )
            existing = await uow.requirements.get_by_fingerprint(tender_id, fingerprint)
            if existing is not None:
                persisted.append(existing)
                continue
            # Plan item 125: the same requirement found again, in a chunk the
            # row already cites or in that chunk's overlapping neighbour,
            # adds a citation rather than a row.
            same = await _same_requirement(uow, tender_id, draft, normalized)
            if same is not None:
                await uow.requirements.add_citation(same.id, draft.source_chunk_id)
                await uow.requirements.add_key(same.id, fingerprint)
                persisted.append(same)
                continue
            adopted = await _adopted_requirement(uow, tender_id, draft, normalized, versions)
            if adopted is not None:
                await uow.requirements.move_source_chunk(adopted, draft.source_chunk_id)
                await uow.requirements.add_citation(adopted.id, draft.source_chunk_id)
                await uow.requirements.add_key(adopted.id, fingerprint)
                adopted_ids.append(adopted.id)
                persisted.append(adopted)
                continue

            created = await uow.requirements.create(
                tender_id=tender_id,
                display_code=await _next_display_code(uow, tender_id, draft.category),
                requirement_text=draft.requirement_text,
                normalized_text=normalized,
                category=draft.category,
                mandatory=draft.mandatory,
                source_chunk_id=draft.source_chunk_id,
                content_fingerprint=fingerprint,
                confidence=draft.confidence,
            )
            persisted.append(created)
            created_ids.append(created.id)
            created_any = True
        if created_any:
            settled = await settle_source_marks(uow, created_ids, newly_written=True)
            if settled.marked:
                # The marks were written by a statement, not through these
                # objects: read them again so what is returned is what is
                # stored.
                for requirement in persisted:
                    if requirement.id in created_ids:
                        await uow.session.refresh(requirement)
            # Requirements are graph nodes: one bump for the whole batch
            # (plan item 95). It runs before the run's project_graph step.
            await uow.tenders.bump_state_version(tender_id)
        if adopted_ids:
            # Written by a statement, as above (a reason that moved to
            # another cause is in neither count): read every adopted row
            # again.
            await settle_source_marks(uow, adopted_ids)
            for requirement in persisted:
                if requirement.id in adopted_ids:
                    await uow.session.refresh(requirement)
        await uow.commit()
    unique: dict[uuid.UUID, Requirement] = {}
    for requirement in persisted:
        unique.setdefault(requirement.id, requirement)
    return list(unique.values())


async def persist_submission_items(
    tender_id: uuid.UUID, drafts: list[SubmissionItemDraft]
) -> list[SubmissionItem]:
    # No I2 formula is locked for submission items (I2 only names Requirement/
    # Evidence/Proposal claim/Red-team finding) - a checklist item usually has
    # no single source_chunk_id (nullable in schema) so its normalized name
    # is the only stable identity available; a tender-scoped hash of that is
    # sufficient since G5's checklist is inherently a short, distinct list.
    persisted: list[SubmissionItem] = []
    async with UnitOfWork() as uow:
        for draft in drafts:
            fingerprint = _fingerprint(normalize_text(draft.name))
            existing = await uow.requirements.get_submission_item_by_fingerprint(
                tender_id, fingerprint
            )
            if existing is not None:
                persisted.append(existing)
                continue
            created = await uow.requirements.create_submission_item(
                tender_id=tender_id,
                name=draft.name,
                mandatory=draft.mandatory,
                content_fingerprint=fingerprint,
                source_chunk_id=draft.source_chunk_id,
            )
            persisted.append(created)
        await uow.commit()
    return persisted


async def get_submission_item(item_id: uuid.UUID) -> SubmissionItem | None:
    async with UnitOfWork() as uow:
        return await uow.requirements.get_submission_item(item_id)


async def list_submission_items_for_tender(tender_id: uuid.UUID) -> list[SubmissionItem]:
    async with UnitOfWork() as uow:
        return await uow.requirements.list_submission_items_for_tender(tender_id)


async def submission_item_places(
    items: Collection[SubmissionItem], *, access: TextAccess
) -> dict[uuid.UUID, CitedSource]:
    """Where the tender asks for each item, by item id: the requirements
    list's own read (cited_sources_in_uow, locations only), so no document
    text leaves the database. One statement however many items, none when no
    item has a chunk. An item with no chunk, or whose chunk is gone, is not
    in the answer."""
    chunk_ids = {item.source_chunk_id for item in items if item.source_chunk_id is not None}
    async with UnitOfWork() as uow:
        sources = await cited_sources_in_uow(uow, chunk_ids, access=access, with_text=False)
    return {
        item.id: sources[item.source_chunk_id]
        for item in items
        if item.source_chunk_id is not None and item.source_chunk_id in sources
    }


# The statuses of an item that is not in the pack: nobody has the document,
# or nobody needs it. Neither holds a file. The pack copies a matched file
# whatever the item's status (submission_pack/names.py plan_files), so a file
# left on a "not needed" item would still be handed in.
SUBMISSION_ITEM_STATUSES_WITHOUT_FILE = frozenset({"missing", "not_applicable"})


async def patch_submission_item(
    item_id: uuid.UUID,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    status: str,
    matched_document_id: Maybe[uuid.UUID | None] = UNSET,
) -> SubmissionItem:
    """The write path readiness_service.py's blocker 4
    (missing_mandatory_submission_item) and redteam_checks.py's identical-
    named finding have both been waiting on since B5 -
    SubmissionRepository.update_submission_item existed with zero callers
    until now (KNOWN_LIMITATIONS.md: "No screen manages submission-item
    status"). Same before/after audit-event shape as patch_requirement
    above.

    Does not bump tenders.state_version (plan item 95): submission items are
    not projected (no graph node or relationship), so a tick must not make
    the graph stale. The bump used to be here only so readiness's stored
    report, then one per state version, would refresh; since plan item 93
    readiness computes on every generate, so the next generate drops a
    cleared blocker at the same version. Accepted with it (decision 0103): a
    tick landing between the final gate approval's recompute and its
    version-conditional write is not caught by that write, as red-team
    findings already are not (decision 0102).

    PR 55 (decision 0151), PR 52's rule: the item is read under its row
    lock, and a request that would change neither the status nor the
    matched document writes nothing (no update, no audit row). The lock is
    what makes the comparison safe: without it, a request equal to a stale
    read would write nothing while its update overwrote a change committed
    in between (decision 0148's reason for leaving this writer alone then).

    `matched_document_id` left out (UNSET) leaves the match alone; None
    clears it, so a wrong match can be taken off and not only swapped. The
    two statuses that hold no file clear it in the same write, whatever the
    item held (SUBMISSION_ITEM_STATUSES_WITHOUT_FILE).

    PR 61 (D17): a matched document must be a current document of the
    item's own bid. Before, any id was taken, another organisation's
    included, and the match then counted as a use of that document
    (document_usage), refusing its removal in its own organisation. Checked
    under the item's row lock, against the document as this transaction
    reads it; a replace or remove of that document afterwards is the
    replace's and remove's own rule (the match is flagged or refused).
    The same holds for the match an item keeps when it is marked present:
    after a replace it is to the older version, and "present" would say
    that the bid has a document it no longer has. This is a repeat's check
    too, so an older row in that state is refused and not passed over.
    """
    holds_no_file = status in SUBMISSION_ITEM_STATUSES_WITHOUT_FILE
    if holds_no_file and matched_document_id is not UNSET and matched_document_id is not None:
        # The request schema refuses this first (422).
        raise ValueError(f"a submission item marked {status} holds no file")
    async with UnitOfWork() as uow:
        item = await uow.requirements.get_submission_item_for_update(item_id)
        if item is None:
            raise SubmissionItemNotFoundError()
        if holds_no_file:
            match = None
        elif matched_document_id is UNSET:
            match = item.matched_document_id
        else:
            match = matched_document_id
        # A match the request names, or one "present" would vouch for.
        if match is not None and (matched_document_id is not UNSET or status == "present"):
            document = await uow.documents.get(match)
            if (
                document is None
                or document.tender_id != item.tender_id
                or document.superseded_at is not None
            ):
                raise SubmissionItemDocumentNotOnBidError()

        before = {
            "status": item.status,
            "matched_document_id": (
                str(item.matched_document_id) if item.matched_document_id else None
            ),
        }
        fields: dict[str, object] = {"status": status, "matched_document_id": match}
        if all(getattr(item, key) == value for key, value in fields.items()):
            # A repeat: the item already says this.
            return item
        updated = await uow.requirements.update_submission_item(item_id, **fields)

        after = {
            "status": updated.status,
            "matched_document_id": (
                str(updated.matched_document_id) if updated.matched_document_id else None
            ),
        }
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action="submission_item_status_change",
            tender_id=updated.tender_id,
            target_type="submission_item",
            target_id=updated.id,
            before=before,
            after=after,
        )

        await uow.commit()
        return updated


async def persist_clarifications(
    tender_id: uuid.UUID, drafts: list[ClarificationDraft]
) -> list[ClarificationItem]:
    persisted: list[ClarificationItem] = []
    async with UnitOfWork() as uow:
        for draft in drafts:
            fingerprint = _fingerprint(
                str(draft.requirement_id) if draft.requirement_id else "none",
                normalize_text(draft.question),
            )
            existing = await uow.requirements.get_clarification_item_by_fingerprint(
                tender_id, fingerprint
            )
            if existing is not None:
                persisted.append(existing)
                continue
            created = await uow.requirements.create_clarification_item(
                tender_id=tender_id,
                question=draft.question,
                raised_by=RAISED_BY_EXTRACTION,
                reason=draft.reason,
                requirement_id=draft.requirement_id,
                content_fingerprint=fingerprint,
            )
            persisted.append(created)
        await uow.commit()
    return persisted


async def citations_for(requirement_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[uuid.UUID]]:
    """Each requirement's cited chunks, the primary citation first (plan item
    125): what the API returns as source_chunk_ids."""
    async with UnitOfWork() as uow:
        return await uow.requirements.list_citations(requirement_ids)


async def compliance_checked_for(requirement_ids: list[uuid.UUID]) -> set[uuid.UUID]:
    """PR 55: which of these requirements have a compliance entry (one
    query). The requirement responses say so, so a requirement restored
    after being set aside before compliance ran is not silently missing
    from the Compliance page with nothing saying why."""
    async with UnitOfWork() as uow:
        return await uow.compliance.requirement_ids_with_entries(requirement_ids)


async def cited_sources_for(
    requirement_ids: list[uuid.UUID], *, access: TextAccess, with_text: bool
) -> dict[uuid.UUID, list[CitedSource]]:
    """PR 53 (decision 0149): each requirement's cited chunks as `access`
    may read them, the primary citation first (list_citations' order), with
    the document and the page, sheet or headings each was found at.
    `with_text=False` is the list: locations only, no text loaded. Two
    statements however many requirements: the citation order, then the
    chunks with their documents."""
    async with UnitOfWork() as uow:
        cited = await uow.requirements.list_citations(requirement_ids)
        sources = await cited_sources_in_uow(
            uow,
            {chunk_id for chunk_ids in cited.values() for chunk_id in chunk_ids},
            access=access,
            with_text=with_text,
        )
    return {
        requirement_id: [sources[chunk_id] for chunk_id in chunk_ids if chunk_id in sources]
        for requirement_id, chunk_ids in cited.items()
    }


async def get_requirement(requirement_id: uuid.UUID) -> Requirement | None:
    async with UnitOfWork() as uow:
        return await uow.requirements.get(requirement_id)


async def list_requirements_for_tender(
    tender_id: uuid.UUID, *, include_set_aside: bool = False
) -> list[Requirement]:
    """The bid's requirements by display code: the live ones, and with
    `include_set_aside` the ones set aside among them, in the same order."""
    async with UnitOfWork() as uow:
        return await uow.requirements.list_for_tender(tender_id, include_rejected=include_set_aside)


# PR 52 (decision 0148): the stored action for each review, written out so
# tests/unit/test_history_actions.py reads every action the code writes.
# No action (field edits, or a bare confirm) is stored as an edit.
REQUIREMENT_REVIEW_ACTIONS: dict[str | None, str] = {
    None: "requirement_edit",
    "confirm": "requirement_confirm",
    "reject": "requirement_reject",
    # PR 55: a set-aside requirement brought back.
    "restore": "requirement_restore",
}

ReviewKind = Literal["confirmed", "changed", "joined", "split", "set_aside", "brought_back"]

# What each stored review is called when it is the last one. The two that
# record a look at the requirement as it stands are told apart by what they
# changed (_review_kind).
_REVIEW_KINDS: dict[str, ReviewKind] = {
    "requirement_confirm": "confirmed",
    "requirement_edit": "confirmed",
    "requirement_merge": "joined",
    "requirement_split": "split",
    "requirement_reject": "set_aside",
    "requirement_restore": "brought_back",
}

# What a person changes in a requirement. The rest of a review's snapshot
# follows from it (the reviewed flag, a verdict reset, a mark cleared).
_REVIEWED_FIELDS = ("requirement_text", "category", "mandatory")


@dataclass(frozen=True)
class LastReview:
    """What was last done to a requirement by a person, by whom and when."""

    what: ReviewKind
    user_id: uuid.UUID
    at: datetime


def _review_kind(event: AuditEvent) -> ReviewKind:
    """A confirm and an edit are one act to the person who did it, and both
    are stored with the fields sent: "changed" only when the wording, the
    category or the mandatory flag is another than before, else
    "confirmed"."""
    kind = _REVIEW_KINDS[event.action]
    if kind == "confirmed":
        before, after = event.before or {}, event.after or {}
        if any(before.get(name) != after.get(name) for name in _REVIEWED_FIELDS):
            return "changed"
    return kind


async def last_reviews_for(
    tender_id: uuid.UUID, requirement_ids: Collection[uuid.UUID] | None = None
) -> dict[uuid.UUID, LastReview]:
    """Each requirement's last review, by requirement id: every one of the
    bid's, or only `requirement_ids`. One statement either way. A
    requirement nobody has reviewed is absent, and so is a split's later
    part: the split's row is about the requirement that was split."""
    async with UnitOfWork() as uow:
        rows = await uow.audit.latest_per_target(tender_id, _REVIEW_KINDS, requirement_ids)
    newest: dict[uuid.UUID, AuditEvent] = {}
    for (_, target_id), event in rows.items():
        held = newest.get(target_id)
        # id breaks a tie on time, as the read itself does per action.
        if held is None or (event.created_at, event.id) > (held.created_at, held.id):
            newest[target_id] = event
    return {
        target_id: LastReview(
            what=_review_kind(event), user_id=uuid.UUID(event.actor_id), at=event.created_at
        )
        for target_id, event in newest.items()
        if event.actor_type == "user"
    }


# PR 55 (D7): the two reviews that change which requirements are live. They
# take the bid's requirement-set lock, as extraction's persist, merge and
# split do, so whatever changes the live set runs one at a time per bid.
_LIVE_SET_ACTIONS = ("reject", "restore")


def _review_snapshot(requirement: Requirement) -> dict[str, object]:
    """What a review's audit row records of a requirement, before and after.
    Never why its check failed (verification_reasoning): the model may quote
    the page there, and an audit row has no rule for who may read a page."""
    return {
        "requirement_text": requirement.requirement_text,
        "category": requirement.category,
        "mandatory": requirement.mandatory,
        "human_reviewed": requirement.human_reviewed,
        "rejected_at": requirement.rejected_at.isoformat() if requirement.rejected_at else None,
        "verified": requirement.verified,
        # PR 57: the source mark, so a review that cleared one shows it.
        "source_mark_reason": requirement.source_mark_reason,
    }


# PR 57: what a person's confirm, edit or set aside does to a source mark.
# Whatever still holds for the source: the person has looked at the
# requirement as it stands. The only writer of these two columns outside
# RequirementRepository.set_source_marks.
_SOURCE_MARK_CLEARED: dict[str, object] = {"source_marked_at": None, "source_mark_reason": None}

# Plan item 59, Q5 (PR 21): what an edit, a merge and a split write when the
# words change. The last check was of the old words, so the requirement goes
# back to not checked yet, and why that check said what it said goes with it
# (migration 066; its checks allow no reason without a check). In one place,
# so the three cannot differ.
_VERDICT_RESET: dict[str, object] = {
    "verified": False,
    "verification_checked_at": None,
    "supported_by_source": None,
    "mandatory_language_supported": None,
    "verification_reasoning": None,
}


async def _reviewed_before_set_aside(uow: UnitOfWork, requirement: Requirement) -> bool:
    """Whether a person had looked at this set-aside requirement before it
    was set aside, which itself sets human_reviewed. True when no row says,
    so a requirement set aside in a way no row records comes back as looked
    at, as every one did before."""
    before = await uow.audit.before_set_aside(requirement.tender_id, requirement.id)
    looked_at = (before or {}).get("human_reviewed")
    return looked_at if isinstance(looked_at, bool) else True


async def patch_requirement(
    requirement_id: uuid.UUID,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    *,
    requirement_text: str | None = None,
    category: str | None = None,
    mandatory: bool | None = None,
    action: str | None = None,
    notes: str | None = None,
) -> Requirement:
    """G5's PATCH /requirements/{id} - covers PRD 10.3's confirm/edit/reject
    in one route, dispatched by `action`, and since PR 55 restore. Any field
    edit or a bare confirm (action=None or 'confirm', no field changes) sets
    human_reviewed=true; action='reject' sets the requirement aside
    (rejected_at) and action='restore' brings it back (rejected_at null, and
    human_reviewed what it was before the set aside, so a requirement that
    asked for a look and was set aside by mistake asks for one again). Both
    ignore field edits sent with them.

    PR 55 (decision 0151), PR 52's rule for this writer: a request that
    changes something writes one audit_events row with a before/after
    snapshot, and so does one that changes nothing but carries a note (the
    note is the thing recorded). A request that changes nothing and has no
    note writes nothing: no update, no row, no version, and the requirement
    as it is is the answer. Before, every call wrote a row, so a double
    click showed a review twice, and a second set aside moved rejected_at.
    The first rejected_at is kept.

    Plan item 127: an edit that changes what the requirement says
    (_text_changed) reopens its compliance decision, which was made for the
    old text (_mark_decision_predates_edit).

    PR 57: a confirm, an edit and a set aside clear the requirement's source
    mark, whatever still holds for its source (_SOURCE_MARK_CLEARED). So a
    confirm of a requirement that is already confirmed but marked changes
    something, and is recorded. A restore clears nothing: the requirement
    comes back into the live set and is settled as a newly written row is
    (settle_source_marks), so it is marked when a cause holds for its
    source. No state version moves for a mark: it is not in the graph.
    """
    async with UnitOfWork() as uow:
        # PR 55 (D7): set aside and restore change which requirements are
        # live, so they take the bid's requirement-set lock first. Extraction
        # finds a set-aside row by its key, so a restore during an extraction
        # brings back that same row, and no extraction makes a second one.
        # The bid's id is read unlocked: it never changes.
        if action in _LIVE_SET_ACTIONS:
            found = await uow.requirements.get(requirement_id)
            if found is None:
                raise RequirementNotFoundError()
            await uow.requirements.lock_tender_requirements(found.tender_id)
        # Plan item 127: a text edit locks the requirement's compliance entry
        # first, the order approve, override, a re-evaluation and a merge keep
        # (the entry, then the requirement), so an approval or a re-evaluation
        # committing meanwhile is waited for and judged as it is now.
        entries = (
            await uow.compliance.lock_compliance_entries_by_requirements([requirement_id])
            if requirement_text is not None and action not in _LIVE_SET_ACTIONS
            else {}
        )
        # Plan item 59, D4: locked before "before" is taken, so an edit
        # committing meanwhile is waited for and read, not lost. Lock order:
        # the requirement-set lock, the entry (above), the requirement, then
        # its bid's tender (the bump).
        requirement = await uow.requirements.get_for_update(requirement_id)
        if requirement is None:
            raise RequirementNotFoundError()

        before = _review_snapshot(requirement)

        text_changed = False
        fields: dict[str, object] = {}
        if action == "reject":
            # The first time it was set aside is kept: a repeat sets no time.
            if requirement.rejected_at is None:
                fields["rejected_at"] = datetime.now(UTC)
            fields["human_reviewed"] = True
            # In the same UPDATE as rejected_at: a set-aside requirement
            # has no mark (ck_requirement_source_mark_live).
            fields.update(_SOURCE_MARK_CLEARED)
        elif action == "restore":
            # Only a set-aside requirement is restored; one that is live is
            # left exactly as it is, its reviewed flag included.
            if requirement.rejected_at is not None:
                fields["rejected_at"] = None
                fields["human_reviewed"] = await _reviewed_before_set_aside(uow, requirement)
        else:
            fields["human_reviewed"] = True
            fields.update(_SOURCE_MARK_CLEARED)
            if requirement_text is not None:
                fields["requirement_text"] = requirement_text
                fields["normalized_text"] = normalize_text(requirement_text)
                text_changed = _text_changed(requirement.requirement_text, requirement_text)
                if text_changed:
                    # The verdict was on the old text (_VERDICT_RESET), under
                    # the lock above. The person can ask for a check again.
                    # The same text sent again keeps it, and since plan item
                    # 127 (Q4 a) so does a change of spacing, capitals, curly
                    # quotes or a final full stop only.
                    fields.update(_VERDICT_RESET)
            if category is not None:
                fields["category"] = category
            if mandatory is not None:
                fields["mandatory"] = mandatory

        # Compared under the row lock taken above, so "nothing changed" is
        # judged against what is stored now, not against a stale read.
        changed = any(getattr(requirement, key) != value for key, value in fields.items())
        has_note = bool(notes and notes.strip())
        if not changed and not has_note:
            # A repeat: nothing to store and nothing to record.
            return requirement
        updated = (
            await uow.requirements.update_fields(requirement_id, **fields)
            if changed
            else requirement
        )
        if action == "restore" and changed:
            # Back in the live set: marked when a cause holds for its
            # source, under the requirement-set lock taken above.
            settled = await settle_source_marks(uow, [requirement_id], newly_written=True)
            if settled.marked:
                await uow.session.refresh(updated)

        approval_cleared = False
        entry = entries.get(requirement_id)
        if text_changed and entry is not None:
            approval_cleared = await _mark_decision_predates_edit(
                uow,
                entry,
                tender_id=updated.tender_id,
                organization_id=organization_id,
                cause="requirement_edit",
            )

        after = _review_snapshot(updated)
        # The graph's Requirement node carries the category, the mandatory
        # flag and verified; the text, the reviewed flag and the check time are
        # not projected, so a confirm changes no graph (plan item 95), and a
        # text edit only when it resets a verdict or clears an approval (the
        # Compliance node carries it, plan item 127). Whether it is rejected
        # decides whether the requirement, its compliance entry and a role
        # whose every source is rejected are in the graph at all (plan item
        # 97), so a reject bumps and so does a restore (PR 55); a second
        # reject of a rejected one, or a restore of a live one, does not.
        rejected_changed = (before["rejected_at"] is None) != (after["rejected_at"] is None)
        if (
            rejected_changed
            or approval_cleared
            or any(before[key] != after[key] for key in ("category", "mandatory", "verified"))
        ):
            await uow.tenders.bump_state_version(updated.tender_id)
        if rejected_changed or approval_cleared:
            # PR 63 (W4 of claim_regrounding's census): set aside or restored
            # changes which entries grounding reads (a set-aside
            # requirement's entry leaves the status map), and a cleared
            # approval leaves it too. A category, mandatory or verdict
            # change alone is not read by grounding and writes nothing here.
            # Both cases bumped just above; this runs after it.
            if not rejected_changed:
                cause = claim_regrounding.CAUSE_REQUIREMENT_EDIT
            elif after["rejected_at"] is None:
                cause = claim_regrounding.CAUSE_RESTORE
            else:
                cause = claim_regrounding.CAUSE_SET_ASIDE
            await claim_regrounding.note_compliance_answer_changed(
                uow, updated.tender_id, [updated.id], cause
            )
        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action=REQUIREMENT_REVIEW_ACTIONS[action],
            tender_id=updated.tender_id,
            target_type="requirement",
            target_id=updated.id,
            before=before,
            after=after,
            metadata={"notes": notes} if notes else None,
        )
        await uow.commit()
        return updated


COMPLIANCE_APPROVAL_CLEARED_ON_REQUIREMENT_EDIT = "compliance_approval_cleared_on_requirement_edit"


async def _mark_decision_predates_edit(
    uow: UnitOfWork,
    entry: ComplianceEntry,
    *,
    tender_id: uuid.UUID,
    organization_id: uuid.UUID,
    cause: str,
) -> bool:
    """Plan item 127 (user decisions 2026-11-29, Q1 a, Q2 a): the entry's
    decision was made for words the requirement no longer has. Its approval
    is cleared, so drafting no longer offers it as an approved fact
    (proposal_service._facts_from_compliance), and requirement_changed_at is
    set, which readiness blocks on (compliance_decision_predates_edit) until
    a person approves or overrides the entry (both clear it; Q7 a: a
    re-evaluation does not). Every entry of a changed requirement, approved
    or not: an unapproved analysis answer for the old words would otherwise
    block nothing. Its status, reasoning and evidence stay for the person to
    judge against the new words.

    The caller holds the entry's row lock and writes in its own transaction.
    One audit row per entry, as a re-evaluation's clear writes (plan item
    121); `cause` names the edit, merge or split. Returns whether the
    approval was cleared: the graph's Compliance node carries it, so the
    caller bumps."""
    was_approved = entry.human_approved
    snapshot = {"status": entry.status, "decided_by": entry.decided_by}
    await uow.compliance.update_compliance_entry(
        entry.id, human_approved=False, requirement_changed_at=datetime.now(UTC)
    )
    await uow.audit.create(
        organization_id=organization_id,
        actor_type="system",
        actor_id=cause,
        action=COMPLIANCE_APPROVAL_CLEARED_ON_REQUIREMENT_EDIT,
        tender_id=tender_id,
        target_type="compliance_entry",
        target_id=entry.id,
        before={**snapshot, "human_approved": was_approved},
        after={**snapshot, "human_approved": False},
    )
    return was_approved


def _entry_snapshot(entry: ComplianceEntry | None) -> dict[str, object] | None:
    if entry is None:
        return None
    return {
        "id": str(entry.id),
        "status": entry.status,
        "decided_by": entry.decided_by,
        "human_approved": entry.human_approved,
    }


def _entry_to_keep(
    originals: list[Requirement], entries: dict[uuid.UUID, ComplianceEntry]
) -> ComplianceEntry | None:
    """The compliance entry a merge keeps (plan item 126, Q2 a as the user
    refined it), or None when no original has one.

    The originals with an entry must agree: the same status and the same
    approval. An original with no entry has no decision to disagree with.
    Who decided may differ; then a reviewer's entry is kept (the first in
    request order), so the survivor keeps item 121's protection: a
    re-evaluation leaves a reviewer's status in place and reopens it rather
    than replacing it. Otherwise the first in request order, the survivor's
    own when it has one. Disagreeing entries refuse the merge, naming each;
    no decision is ever picked for the reviewer."""
    decided = [(o, entries[o.id]) for o in originals if o.id in entries]
    if not decided:
        return None
    first = decided[0][1]
    if any(
        e.status != first.status or e.human_approved != first.human_approved for _, e in decided
    ):
        raise MergeComplianceConflictError(
            [
                ComplianceDecision(o.display_code, e.status, e.decided_by, e.human_approved)
                for o, e in decided
            ]
        )
    reviewer = next((e for _, e in decided if e.decided_by == "reviewer"), None)
    return reviewer or first


async def merge_requirements(
    requirement_ids: list[uuid.UUID],
    merged_text: str,
    category: str,
    mandatory: bool,
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
) -> Requirement:
    """G5's POST /requirements/merge (plan item 126). The first id is the
    survivor (Q1 a): it is updated in place, as an edit, so its id, display
    code, history and everything that references it stay where they are. The
    other originals' attachments move to it, and then they are deleted:

    - compliance: one entry is kept, by _entry_to_keep's rule, and gains the
      others' evidence, each link in the sets it was in (ComplianceEvidence);
      the others are dropped; differing decisions refuse;
    - claim links, role sources and citations: copied to the survivor where
      it lacks them, then the originals' own go with them;
    - clarifications: moved, all of them. Each keeps its fingerprint, which
      names the original, so a later re-evaluation asking the identical
      question of the survivor adds a copy of its own. The next evaluation
      closes the ones the originals' compliance answers raised, as it closes
      any question it does not ask (compliance_service._settle_questions);
    - extraction keys: moved, so the next extraction finds the survivor for
      any original's text and never brings an original back.

    The survivor is human_reviewed (a merge is a reviewer's act). As an edit
    (patch_requirement): a changed text resets its verdict to not checked
    yet; its content_fingerprint and display code stay; nothing is queued
    (no verification, no compliance re-evaluation). A rejected original
    refuses the merge.

    Plan item 127 (Q9 a): the kept entry's decision was made for the words
    of the original it came from, which need not be the survivor. When the
    merged text's words differ from that original's, it is reopened as an
    edit's is (_mark_decision_predates_edit); the survivor's own entry, kept
    with its text unchanged, keeps its decision. Its updated_at moves either
    way: it can rest on more proof now, and is the answer to more than it
    was, so a page read before the merge does not hold this answer.

    One transaction. Lock order: the tender's requirement-set lock (so an
    extraction or split of the bid runs before or after, never between),
    then the originals' compliance entries, then the originals, then the
    tender (the bump), the order every other writer of these rows keeps."""
    if len(set(requirement_ids)) != len(requirement_ids):
        raise RepeatedRequirementError()
    async with UnitOfWork() as uow:
        first = await uow.requirements.get(requirement_ids[0])
        if first is None:
            raise RequirementNotFoundError()
        tender_id = first.tender_id
        await uow.requirements.lock_tender_requirements(tender_id)
        entries = await uow.compliance.lock_compliance_entries_by_requirements(requirement_ids)
        locked = {r.id: r for r in await uow.requirements.lock_for_merge(requirement_ids)}
        if len(locked) != len(requirement_ids):
            raise RequirementNotFoundError()
        originals = [locked[rid] for rid in requirement_ids]
        if {o.tender_id for o in originals} != {tender_id}:
            raise CrossTenderOperationError()
        rejected = [o.display_code for o in originals if o.rejected_at is not None]
        if rejected:
            raise RequirementRejectedError(rejected)
        kept = _entry_to_keep(originals, entries)
        # Read before anything is written: the original the kept entry was
        # decided for, as it was.
        kept_text_changed = kept is not None and _text_changed(
            locked[kept.requirement_id].requirement_text, merged_text
        )

        survivor, others = originals[0], originals[1:]
        other_ids = [o.id for o in others]
        before = {
            "merged_from": [
                {
                    "id": str(o.id),
                    "display_code": o.display_code,
                    "requirement_text": o.requirement_text,
                    "category": o.category,
                    "mandatory": o.mandatory,
                    "verified": o.verified,
                    "compliance_entry": _entry_snapshot(entries.get(o.id)),
                }
                for o in originals
            ]
        }

        dropped = [e for e in entries.values() if kept is None or e.id != kept.id]
        evidence_added: list[uuid.UUID] = []
        if kept is not None:
            evidence_added = await uow.compliance.copy_evidence([e.id for e in dropped], kept.id)
            # With the proof go the papers those answers were written from:
            # what the kept answer rests on now, its reader has to be able to
            # open (closed_answers.py).
            await uow.compliance_papers.copy_papers([e.id for e in dropped], kept.id)
            # Dropped first: the survivor's own entry may be one, and an entry
            # moved onto the survivor needs its unique requirement_id free.
            for entry in dropped:
                await uow.compliance.delete_compliance_entry(entry.id)
            # The time is given, not left to the column's own onupdate: when
            # the entry is the survivor's already, nothing else of the row
            # changes and there would be no write.
            await uow.compliance.update_compliance_entry(
                kept.id, requirement_id=survivor.id, updated_at=func.now()
            )
            if kept_text_changed:
                # Always bumped below, so the approval's change needs no bump
                # of its own.
                await _mark_decision_predates_edit(
                    uow,
                    kept,
                    tender_id=tender_id,
                    organization_id=organization_id,
                    cause="requirement_merge",
                )
        claims = await uow.proposal.copy_claim_links(other_ids, survivor.id)
        roles = await uow.talent.copy_role_sources(other_ids, survivor.id)
        citations = await uow.requirements.copy_citations(other_ids, survivor.id)
        clarifications = await uow.requirements.move_clarifications(other_ids, survivor.id)
        keys = await uow.requirements.move_keys(other_ids, survivor.id)
        for original in others:
            await uow.requirements.delete(original.id)

        fields: dict[str, object] = {
            "requirement_text": merged_text,
            "normalized_text": normalize_text(merged_text),
            "category": category,
            "mandatory": mandatory,
            "human_reviewed": True,
        }
        if _text_changed(survivor.requirement_text, merged_text):
            # As patch_requirement (plan item 59, Q5; plan item 127's rule):
            # the verdict was on the old text, so it goes back to not checked
            # yet.
            fields.update(_VERDICT_RESET)
        merged = await uow.requirements.update_fields(survivor.id, **fields)

        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action="requirement_merge",
            tender_id=tender_id,
            target_type="requirement",
            target_id=merged.id,
            before=before,
            after={
                "id": str(merged.id),
                "display_code": merged.display_code,
                "requirement_text": merged.requirement_text,
                "category": merged.category,
                "mandatory": merged.mandatory,
                "verified": merged.verified,
                "compliance_entry_kept": str(kept.id) if kept is not None else None,
                "compliance_entries_dropped": [str(e.id) for e in dropped],
                "evidence_added": [str(i) for i in evidence_added],
                "claims_linked": [str(i) for i in claims],
                "roles_sourced": [str(i) for i in roles],
                "citations_added": [str(i) for i in citations],
                "clarifications_moved": [str(i) for i in clarifications],
                "keys_moved": keys,
            },
        )
        # The originals' nodes are gone and their edges are the survivor's
        # now: the graph changed (plan item 95). The next projection rebuilds
        # the bid's subgraph from these rows.
        await uow.tenders.bump_state_version(tender_id)
        # PR 63 (W5): the claims' links and the kept entry now name the
        # survivor, so the claims citing it are grounded again. After the
        # bump, in this transaction.
        await claim_regrounding.note_compliance_answer_changed(
            uow, tender_id, [survivor.id, *other_ids], claim_regrounding.CAUSE_MERGE
        )
        await uow.commit()
        return merged


class RequirementTextChangedError(Exception):
    """PR 55: a split was asked for with wording the requirement no longer
    has (routes/requirements.py answers 409 REQUIREMENT_TEXT_CHANGED)."""


async def split_requirement(
    requirement_id: uuid.UUID,
    new_items: list[dict],
    organization_id: uuid.UUID,
    actor_user_id: uuid.UUID,
    *,
    expected_text: str,
) -> list[Requirement]:
    """G5's POST /requirements/{id}/split (plan item 126, by merge's logic).
    The first part is the original, updated in place as an edit with the
    first item's text and flags: it keeps the original's id, display code,
    compliance entry and decision (Q4 a), clarifications, citations and
    extraction keys, so the next extraction finds the first part for the
    original's text and never brings the original back. A changed text
    resets its verdict, as an edit's; nothing is queued. Plan item 127: a
    change of its words reopens that entry's decision, as an edit's does
    (_mark_decision_predates_edit).

    Every later part is a new row, human_reviewed and unverified, with no
    compliance entry (a mandatory part shows as unresolved until analysed or
    decided). It cites every chunk the original cites, primary first, and is
    linked to every claim and role the original is (Q5 a: a claim or role
    built on the whole requirement concerns each part; a claim link never
    counts as covering a requirement, so this makes no part look covered).
    Its key is unique, from a fresh uuid, so no extraction matches it and no
    two parts collide; it is in requirement_keys, as every requirement's own
    key is. Its display code is the bid's next for its prefix.

    A rejected requirement is refused: split in place, its first part would
    stay rejected and the others live. Lock order: the tender's
    requirement-set lock, then the original's compliance entry (plan item
    127), then the original, then the tender (the bump), as merge's.

    PR 55 (decision 0151): `expected_text` is the requirement's wording as
    the person saw it. It is compared with the stored wording, exactly,
    under those locks, and a difference is refused with nothing written
    (RequirementTextChangedError). A split rewrites the original's wording
    to its first part's, so a second click of the same split no longer
    matches, and neither does a split after an edit, a merge or another
    split landed. Exact, not normalised: the person is splitting the words
    they read, and a requirement has no version number to compare instead.
    One case this cannot see: a split whose first part keeps the original's
    words exactly leaves the stored wording unchanged, so its repeat
    matches (KNOWN_LIMITATIONS.md)."""
    async with UnitOfWork() as uow:
        found = await uow.requirements.get(requirement_id)
        if found is None:
            raise RequirementNotFoundError()
        tender_id = found.tender_id
        await uow.requirements.lock_tender_requirements(tender_id)
        entries = await uow.compliance.lock_compliance_entries_by_requirements([requirement_id])
        original = await uow.requirements.get_for_update(requirement_id)
        if original is None:
            raise RequirementNotFoundError()
        if original.rejected_at is not None:
            raise RequirementRejectedError([original.display_code])
        # After the row lock: a concurrent split or edit has committed and
        # its wording is what is read here.
        if original.requirement_text != expected_text:
            raise RequirementTextChangedError()

        before = {
            "split_from": {
                "id": str(original.id),
                "display_code": original.display_code,
                "requirement_text": original.requirement_text,
                "category": original.category,
                "mandatory": original.mandatory,
                "verified": original.verified,
            }
        }
        first_item, *later_items = new_items
        first_text = first_item["requirement_text"]
        fields: dict[str, object] = {
            "requirement_text": first_text,
            "normalized_text": normalize_text(first_text),
            "category": first_item.get("category", original.category),
            "mandatory": first_item.get("mandatory", original.mandatory),
            "human_reviewed": True,
        }
        first_text_changed = _text_changed(original.requirement_text, first_text)
        if first_text_changed:
            fields.update(_VERDICT_RESET)
        first_part = await uow.requirements.update_fields(original.id, **fields)
        entry = entries.get(original.id)
        if first_text_changed and entry is not None:
            # Always bumped below.
            await _mark_decision_predates_edit(
                uow,
                entry,
                tender_id=tender_id,
                organization_id=organization_id,
                cause="requirement_split",
            )

        created: list[Requirement] = [first_part]
        copied: dict[str, dict[str, list[str]]] = {}
        for item in later_items:
            text = item["requirement_text"]
            item_category = item.get("category", original.category)
            item_mandatory = item.get("mandatory", original.mandatory)
            # A person wrote this text, so no extraction ever matches it, and
            # its key need only be unique (the user's review of PR 39): built
            # from the text, two splits of rows from one chunk into a part with
            # the same words collided on uq_requirement_fingerprint (a 500).
            fingerprint = _fingerprint(str(tender_id), "split", str(uuid.uuid4()))
            part = await uow.requirements.create(
                tender_id=tender_id,
                display_code=await _next_display_code(uow, tender_id, item_category),
                requirement_text=text,
                normalized_text=normalize_text(text),
                category=item_category,
                mandatory=item_mandatory,
                source_chunk_id=original.source_chunk_id,
                content_fingerprint=fingerprint,
            )
            part = await uow.requirements.update_fields(part.id, human_reviewed=True)
            citations = await uow.requirements.copy_citations([original.id], part.id)
            claims = await uow.proposal.copy_claim_links([original.id], part.id)
            roles = await uow.talent.copy_role_sources([original.id], part.id)
            copied[str(part.id)] = {
                "citations_added": [str(i) for i in citations],
                "claims_linked": [str(i) for i in claims],
                "roles_sourced": [str(i) for i in roles],
            }
            created.append(part)

        # PR 57: a split does not clear a source mark, so the first part
        # keeps the original's as it is. The later parts are new rows on the
        # original's source, and are settled as any newly written row is:
        # marked when a cause holds for that source.
        settled = await settle_source_marks(
            uow, [part.id for part in created[1:]], newly_written=True
        )
        if settled.marked:
            for part in created[1:]:
                await uow.session.refresh(part)

        await uow.audit.create(
            organization_id=organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action="requirement_split",
            tender_id=tender_id,
            target_type="requirement",
            target_id=first_part.id,
            before=before,
            after={
                "split_into": [str(r.id) for r in created],
                "kept_in_place": str(first_part.id),
                "copied_to_new_parts": copied,
            },
        )
        # New nodes and edges, and the first part's flags may have changed:
        # the graph changed (plan item 95).
        await uow.tenders.bump_state_version(tender_id)
        # PR 63 (W6): the claims' links were copied to the new parts, and
        # each part's entry may be reopened. After the bump, in this
        # transaction.
        await claim_regrounding.note_compliance_answer_changed(
            uow,
            tender_id,
            [part.id for part in created],
            claim_regrounding.CAUSE_SPLIT,
        )
        await uow.commit()
        return created
