"""What a caller is shown of the document text a bid cites (PR 53, decision
0149): a requirement's cited chunks, a role's source, and the evidence both
traces list.

Two reads, each one statement however many rows it answers for, and each
taking the caller's TextAccess as a required keyword:

- `cited_sources_in_uow`: chunks, with their document and location;
- `evidence_sources_in_uow`: evidence links, with the same plus the
  knowledge item, its validity now and a past project's facts.

Both apply the one rule (`TextAccess.rule_for`) to every row, and both mask
a resume's contact details here, in the function that ran the query, so the
API layer never holds unmasked text for a role that may not read it. Text a
caller may not read at all was never selected (the repositories' CASE).

A heading and a sheet's name are the document's own words, and in a money
paper they can hold a figure. So a caller who may not read such a paper is
given neither, only the page's number (`_place_is_closed`). Every other
kind's place is served as before, whatever becomes of its text.
"""

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date

from tenderos_backend.core.contact_masking import mask_contact_details
from tenderos_backend.core.document_kinds import RestrictedTo, TextAccess, TextRule
from tenderos_backend.core.evidence_validity import today_utc
from tenderos_backend.db.models.compliance import COPIED_FROM_A_DOCUMENT
from tenderos_backend.db.unit_of_work import UnitOfWork


@dataclass(frozen=True)
class CitedSource:
    """One cited chunk as this caller may read it. `text` is None when the
    read asked for locations only, and when the text is withheld."""

    chunk_id: uuid.UUID
    document_id: uuid.UUID
    document_filename: str
    document_kind: str
    page_num: int | None
    page_count: int | None
    sheet_name: str | None
    heading_path: list[str]
    # The rule this caller's text went by, as rule_for gave it. Not the same
    # as the flags below: `contact_details_masked` says something was hidden
    # in this text, so a resume's page with no contact details on it has it
    # false. For a reader that must know the page is open to this caller as
    # written (routes/requirements.py, the check's own sentence). Never
    # served.
    text_rule: TextRule
    text_withheld: bool
    text_restricted_to: RestrictedTo | None
    contact_details_masked: bool
    text: str | None
    # PR 57b: the file as it now reads no longer holds this text (the chunk
    # is retired), and the document has a newer version. The citation is
    # still served: it is what the requirement was read from.
    no_longer_in_file: bool = False
    document_superseded: bool = False


@dataclass(frozen=True)
class PastProjectFacts:
    client_name: str | None
    start_date: date | None
    end_date: date | None


@dataclass(frozen=True)
class EvidenceSource:
    """One evidence link as both traces show it. The location and document
    fields are None for a link with no chunk."""

    evidence_link_id: uuid.UUID
    source_kind: str
    excerpt: str | None
    verified: bool
    validity_status: str
    knowledge_item_id: uuid.UUID | None
    knowledge_item_title: str | None
    valid_until: date | None
    past_project: PastProjectFacts | None
    document_id: uuid.UUID | None
    document_filename: str | None
    document_kind: str | None
    page_num: int | None
    page_count: int | None
    sheet_name: str | None
    heading_path: list[str] | None
    text_withheld: bool
    text_restricted_to: RestrictedTo | None
    contact_details_masked: bool
    no_longer_in_file: bool = False
    document_superseded: bool = False


# PR 57b: the rule for a document's passage that has lost its chunk
# (COPIED_FROM_A_DOCUMENT). It is text copied from a document nobody can name
# now, so no kind's rule can say who may read it: nobody may. Migration 060
# keeps a link's chunk from being deleted; this is the second guard.
STRANDED_EXCERPT_RULE: tuple[TextRule, RestrictedTo] = ("withheld", "nobody")


def _place_is_closed(rule: TextRule, restricted_to: RestrictedTo | None) -> bool:
    """Whether the headings and the sheet's name are left out with the text:
    for a money paper this caller may not read. It goes by the rule and not
    by whether an excerpt was recorded, so a link without one is no way
    round."""
    return rule == "withheld" and restricted_to == "money_papers"


def _evidence_rule(
    access: TextAccess,
    *,
    source_kind: str,
    document_kind: str | None,
    synthetic: bool,
    on_bid: bool,
) -> tuple[TextRule, RestrictedTo | None]:
    """The rule for one evidence link. A link with a chunk follows its
    document's kind (TextAccess.rule_for). One with no chunk is read as
    stored when it is a sentence of ours about a knowledge item
    (talent_service), and withheld from everyone when it is a document's own
    passage: an excerpt, or a page of a company paper."""
    if document_kind is not None:
        return access.rule_for(document_kind, synthetic=synthetic, on_bid=on_bid)
    if source_kind in COPIED_FROM_A_DOCUMENT:
        return STRANDED_EXCERPT_RULE
    return "full", None


async def cited_sources_in_uow(
    uow: UnitOfWork,
    chunk_ids: Collection[uuid.UUID],
    *,
    access: TextAccess,
    with_text: bool,
) -> dict[uuid.UUID, CitedSource]:
    """Each chunk as `access` may read it. `with_text=False` answers with
    locations only and loads no text (the requirements list). One statement,
    and one more only when a resume's text is to be masked."""
    rows = await uow.documents.cited_chunks(chunk_ids, access=access, with_text=with_text)
    rules = {
        chunk_id: access.rule_for(row.document_kind, synthetic=row.synthetic, on_bid=row.on_bid)
        for chunk_id, row in rows.items()
    }
    to_mask = {
        row.document_id
        for chunk_id, row in rows.items()
        if rules[chunk_id][0] == "masked" and row.text
    }
    stored = (
        await uow.knowledge.contact_emails(resume_document_ids=to_mask, knowledge_item_ids=())
        if to_mask
        else {}
    )
    sources: dict[uuid.UUID, CitedSource] = {}
    for chunk_id, row in rows.items():
        rule, restricted_to = rules[chunk_id]
        text, masked = row.text, False
        if rule == "masked" and text:
            text, masked = mask_contact_details(text, sorted(stored.get(row.document_id, ())))
        place_closed = _place_is_closed(rule, restricted_to)
        sources[chunk_id] = CitedSource(
            chunk_id=row.chunk_id,
            document_id=row.document_id,
            document_filename=row.document_filename,
            document_kind=row.document_kind,
            page_num=row.page_num,
            # "Page 67 of 240": the count only beside a page.
            page_count=row.page_count if row.page_num is not None else None,
            sheet_name=None if place_closed else row.sheet_name,
            heading_path=[] if place_closed else row.heading_path,
            text_rule=rule,
            text_withheld=rule == "withheld",
            text_restricted_to=restricted_to,
            contact_details_masked=masked,
            text=None if rule == "withheld" else text,
            no_longer_in_file=row.no_longer_in_file,
            document_superseded=row.document_superseded,
        )
    return sources


async def evidence_sources_in_uow(
    uow: UnitOfWork, evidence_link_ids: Collection[uuid.UUID], *, access: TextAccess
) -> dict[uuid.UUID, EvidenceSource]:
    """Each evidence link as `access` may read it: the one builder both
    traces use, in place of a copy each that read per link.

    Three statements at most, however many links: the links with their
    sources; their items judged now (plan items 89 and 91: the same
    `item_validity` every evidence reader uses, so a trace never says Valid
    for a link readiness rejects); and the stored emails, only when a
    resume's excerpt is to be masked. A link with no knowledge item shows
    its stored verified and validity_status.
    """
    rows = await uow.compliance.evidence_sources(evidence_link_ids, access=access)
    live = await uow.knowledge.item_validity(
        (row.knowledge_item_id for row in rows.values() if row.knowledge_item_id is not None),
        today_utc(),
    )
    # A link with no chunk has no document to judge it by: shown as stored
    # when it is a sentence of ours, withheld from everyone when it is a
    # document's own passage (see ComplianceRepository.evidence_sources).
    rules = {
        link_id: _evidence_rule(
            access,
            source_kind=row.source_kind,
            document_kind=row.document_kind,
            synthetic=row.synthetic,
            on_bid=row.on_bid,
        )
        for link_id, row in rows.items()
    }
    to_mask = [
        row
        for link_id, row in rows.items()
        if link_id in rules and rules[link_id][0] == "masked" and row.excerpt
    ]
    stored = (
        await uow.knowledge.contact_emails(
            resume_document_ids={row.document_id for row in to_mask if row.document_id},
            knowledge_item_ids={row.knowledge_item_id for row in to_mask if row.knowledge_item_id},
        )
        if to_mask
        else {}
    )
    sources: dict[uuid.UUID, EvidenceSource] = {}
    for link_id, row in rows.items():
        rule, restricted_to = rules[link_id]
        excerpt, masked = row.excerpt, False
        if rule == "masked" and excerpt:
            emails: set[str] = set()
            if row.document_id is not None:
                emails |= stored.get(row.document_id, set())
            if row.knowledge_item_id is not None:
                emails |= stored.get(row.knowledge_item_id, set())
            excerpt, masked = mask_contact_details(excerpt, sorted(emails))
        # Withheld means there is an excerpt and this caller may not read
        # it. A link with none recorded has nothing withheld.
        withheld = rule == "withheld" and row.has_excerpt
        place_closed = _place_is_closed(rule, restricted_to)
        judged = live.get(row.knowledge_item_id) if row.knowledge_item_id is not None else None
        sources[link_id] = EvidenceSource(
            evidence_link_id=row.evidence_link_id,
            source_kind=row.source_kind,
            excerpt=None if rule == "withheld" else excerpt,
            verified=judged.verified if judged is not None else row.verified,
            validity_status=(judged.validity_status if judged is not None else row.validity_status),
            knowledge_item_id=row.knowledge_item_id,
            knowledge_item_title=row.knowledge_item_title,
            valid_until=row.valid_until,
            past_project=(
                PastProjectFacts(
                    client_name=row.client_name,
                    start_date=row.start_date,
                    end_date=row.end_date,
                )
                if row.is_past_project
                else None
            ),
            document_id=row.document_id,
            document_filename=row.document_filename,
            document_kind=row.document_kind,
            page_num=row.page_num,
            # "Page 67 of 240": the count only beside a page.
            page_count=row.page_count if row.page_num is not None else None,
            sheet_name=None if place_closed else row.sheet_name,
            heading_path=None if place_closed else row.heading_path,
            text_withheld=withheld,
            text_restricted_to=restricted_to if withheld else None,
            contact_details_masked=masked,
            no_longer_in_file=row.no_longer_in_file,
            document_superseded=row.document_superseded,
        )
    return sources
