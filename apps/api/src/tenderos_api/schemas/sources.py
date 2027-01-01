"""Where a piece of document text came from, as responses serve it (PR 53,
decision 0149). One set of field names for every response that cites a
document: a requirement's citations, a role's source, and the evidence on
both traces.

Location, by format (ingestion records what the format has):
- PDF: `page_num`, and `page_count` for "Page 67 of 240";
- Excel: `sheet_name`;
- Word: `heading_path`, outermost heading first. No page: a .docx has none
  until it is laid out;
- a note the system wrote (a synthetic chunk): none of them.
At most one of `page_num` and `sheet_name` is set.

Need-to-know (tenderos_api.redaction.DOCUMENT_RULES): text this caller may
not read is null with `text_withheld` true, and `text_restricted_to` says
who can read it, so a screen writes its sentence without working the rule
out from the kind. A resume's text is served to every role;
`contact_details_masked` says contact details were replaced in it.

PR 57b: `no_longer_in_file` says the file, as it now reads, no longer holds
this text (a re-parse retired the chunk; it is still what was cited), and
`document_superseded` says the document has a newer version. A document
excerpt whose chunk is gone is withheld from every role
(`text_restricted_to` "nobody").
"""

from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

RestrictedTo = Literal["pricing", "personal_details", "money_papers", "nobody"]


class SourceLocation(BaseModel):
    """A cited chunk's place, with no text: what the requirements list
    carries for each citation."""

    chunk_id: UUID
    document_id: UUID
    document_filename: str
    document_kind: str
    page_num: int | None
    page_count: int | None
    sheet_name: str | None
    heading_path: list[str] = Field(default_factory=list)
    text_withheld: bool
    text_restricted_to: RestrictedTo | None
    no_longer_in_file: bool = False
    document_superseded: bool = False

    model_config = {"from_attributes": True}


class SourceCitation(SourceLocation):
    """The place and the chunk's text. `text` is null exactly when
    `text_withheld` is true."""

    contact_details_masked: bool
    text: str | None


class PastProjectFacts(BaseModel):
    client_name: str | None
    start_date: date | None
    end_date: date | None

    model_config = {"from_attributes": True}


class EvidenceSourceFields(BaseModel):
    """What both traces serve of one evidence link (the compliance trace and
    the claim trace share it, and one builder fills it:
    cited_sources.evidence_sources_in_uow). The document and location fields
    are null for a link with no chunk. `excerpt` is null when none was
    recorded, and when it is withheld (`text_withheld`)."""

    evidence_link_id: UUID
    source_kind: str
    excerpt: str | None
    verified: bool
    validity_status: str
    knowledge_item_id: UUID | None
    knowledge_item_title: str | None
    # The item's own date, whatever its validity says now.
    valid_until: date | None
    # Set only when the item is a past project.
    past_project: PastProjectFacts | None
    document_id: UUID | None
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

    model_config = {"from_attributes": True}
