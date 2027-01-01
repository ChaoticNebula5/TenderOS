"""PR 47 (item 66, decision 0142): what a response hides from a role that may
read the resource but not every field in it.

Personal details (user, 2026-12-02) are an employee's email, professional
location and resume file. Every member reads the talent library (names,
titles, experience, availability), but only the roles holding
view_personal_details read those three, so for everyone else they come back
null with personal_details_hidden set.

A knowledge item points at its source document and chunk. For an employee's
own item, and for the past projects read from a resume, that source is the
resume, so the same rule nulls those two ids. Every writer sets
source_chunk_id together with the source_document_id the chunk belongs to,
so the document alone decides it.

Hiding ids is for consistency, not the protection itself: a resume id can
still be met elsewhere (an evidence trace's document_id). The file route
(B5b) checks the document's own kind before serving it, and that check is
the control.

PR 48 adds members: every member reads the organization's names and roles,
and only an admin (manage_users_roles) reads their emails.

PR 53 (decision 0149) adds the rule for documents, once, as a table:
DOCUMENT_RULES names, for every kind of document the code writes, the
action that opens the file and reads its text in full, and what a role
without that action gets of the text (masked or withheld). A kind the table
does not name is readable by no role.

Who may open which of them, and who reads prices, is asked of one function,
reader_for, by the organization and the role. A route takes the Reader it
gives: `may_open` for a file, `text` for every read that serves a chunk's
text, an evidence excerpt or an answer written from a paper. Today it looks
at the role alone. It is given the organization from the start because an
admin is to choose, for their own company, who opens money papers and who
sees prices, and that choice then has one place to be read.

A review's note is the reviewer's own words, and the pricing review's are
about the prices, so hide_pricing_note leaves them out for a role without
view_pricing, and says that it did (note_restricted_to). The same for a
sign-off sent back to the pricing step. It is applied where a gate is
served, never where one is stored: a decision's stored answer is whole, and
is cut to the caller each time it is replayed.
"""

from dataclasses import dataclass
from typing import Literal
from uuid import UUID

from tenderos_backend.core.document_kinds import (
    DOC_TYPE_AMENDMENT,
    DOC_TYPE_ANNEXURE,
    DOC_TYPE_AUDITED_ACCOUNTS,
    DOC_TYPE_BANK_GUARANTEE,
    DOC_TYPE_BIDDER_DOCUMENT,
    DOC_TYPE_CAPABILITY_STATEMENT,
    DOC_TYPE_CERTIFICATION_DOCUMENTS,
    DOC_TYPE_CLARIFICATION,
    DOC_TYPE_COMPANY_CERTIFICATE,
    DOC_TYPE_COMPANY_POLICY,
    DOC_TYPE_COMPANY_REGISTRATION,
    DOC_TYPE_COMPANY_UNSORTED,
    DOC_TYPE_COMPLETION_CERTIFICATE,
    DOC_TYPE_EMPLOYEE_MASTER,
    DOC_TYPE_PRICING_WORKBOOK,
    DOC_TYPE_RESUME,
    DOC_TYPE_RFP,
    DOC_TYPE_TAX_PAPER,
    DOC_TYPE_TURNOVER_CERTIFICATE,
    DOC_TYPE_UNCLASSIFIED,
    RestrictedTo,
    TextAccess,
)
from tenderos_backend.core.enums import Role
from tenderos_backend.domain.policies.rbac import ACTION_ROLES, actions_for
from tenderos_backend.domain.services import knowledge_service

from tenderos_api.schemas.gates import GateResponse
from tenderos_api.schemas.knowledge import EmployeeResponse, KnowledgeItemResponse
from tenderos_api.schemas.memberships import MemberResponse

_PERSONAL_DETAILS = "view_personal_details"
_PRICING = "view_pricing"
_MONEY_PAPERS = "view_money_papers"
_BID = "view_bid"
_KNOWLEDGE = "view_knowledge"
# PR 48: a member's email is read by the admin who manages members.
_MANAGE_MEMBERS = "manage_users_roles"

# What a role WITHOUT the kind's action gets of its text.
OtherRoles = Literal["masked", "withheld"]

# kind -> (the action that opens the file and reads its text in full, what
# the other roles get of the text). The one place this is decided.
# - A resume's text is evidence every member checks (experience), so the
#   other roles read it with contact details hidden (core/contact_masking).
# - The employee master is a sheet of contact details: withheld.
# - Every member holds view_bid and view_knowledge, so for those kinds the
#   second value is never used; it says what a role added later without the
#   action would get.
DOCUMENT_RULES: dict[str, tuple[str, OtherRoles]] = {
    DOC_TYPE_PRICING_WORKBOOK: (_PRICING, "withheld"),
    DOC_TYPE_RESUME: (_PERSONAL_DETAILS, "masked"),
    DOC_TYPE_EMPLOYEE_MASTER: (_PERSONAL_DETAILS, "withheld"),
    DOC_TYPE_RFP: (_BID, "withheld"),
    DOC_TYPE_AMENDMENT: (_BID, "withheld"),
    DOC_TYPE_CLARIFICATION: (_BID, "withheld"),
    DOC_TYPE_ANNEXURE: (_BID, "withheld"),
    DOC_TYPE_UNCLASSIFIED: (_BID, "withheld"),
    # PR 57: the bidder's own document on a bid that is not a resume, a
    # certificate file, the employee file or the price sheet. It follows the
    # bid's read rule; a file that holds personal details or prices is given
    # the kind that says so.
    DOC_TYPE_BIDDER_DOCUMENT: (_BID, "withheld"),
    DOC_TYPE_CERTIFICATION_DOCUMENTS: (_KNOWLEDGE, "withheld"),
    DOC_TYPE_CAPABILITY_STATEMENT: (_KNOWLEDGE, "withheld"),
    # The company's own papers, in two groups. What TenderOS writes after
    # reading one of the money papers goes by the same rows
    # (domain/services/closed_answers.py asks TextAccess.rule_for).
    DOC_TYPE_COMPANY_REGISTRATION: (_KNOWLEDGE, "withheld"),
    DOC_TYPE_COMPANY_CERTIFICATE: (_KNOWLEDGE, "withheld"),
    DOC_TYPE_COMPANY_POLICY: (_KNOWLEDGE, "withheld"),
    DOC_TYPE_COMPLETION_CERTIFICATE: (_KNOWLEDGE, "withheld"),
    DOC_TYPE_AUDITED_ACCOUNTS: (_MONEY_PAPERS, "withheld"),
    DOC_TYPE_TURNOVER_CERTIFICATE: (_MONEY_PAPERS, "withheld"),
    DOC_TYPE_BANK_GUARANTEE: (_MONEY_PAPERS, "withheld"),
    DOC_TYPE_TAX_PAPER: (_MONEY_PAPERS, "withheld"),
    DOC_TYPE_COMPANY_UNSORTED: (_MONEY_PAPERS, "withheld"),
}

# Who can read text withheld under each action: the screen's wording.
_RESTRICTED_TO: dict[str, RestrictedTo] = {
    _PRICING: "pricing",
    _PERSONAL_DETAILS: "personal_details",
    _MONEY_PAPERS: "money_papers",
}


def document_read_action(kind: str) -> str | None:
    """The action that opens a document of this kind and reads its text in
    full. None for a kind the table does not name: no role reads it."""
    rule = DOCUMENT_RULES.get(kind)
    return rule[0] if rule is not None else None


def document_restricted_to(kind: str) -> RestrictedTo | None:
    """Who can open a document of this kind when not every member can: the
    word a refusal carries (PR 54, DOCUMENT_RESTRICTED). None for a kind
    every member opens. "nobody" for a kind the table does not name.

    Also the file route's test for a need-to-know file, whose openings and
    refusals are recorded: any kind this answers for."""
    action = document_read_action(kind)
    if action is None:
        return "nobody"
    return _RESTRICTED_TO.get(action)


@dataclass(frozen=True)
class Reader:
    """What one member may open and read in one organization. Built by
    reader_for only.

    `actions`: every action they may take there. `text`: what they may read
    of documents' text, for the reads that serve some of it."""

    actions: frozenset[str]
    text: TextAccess

    def may_open(self, kind: str) -> bool:
        """Whether they may open a document of this kind (the file route,
        B5b) and read its text as written."""
        action = document_read_action(kind)
        return action is not None and action in self.actions


def reader_with(actions: frozenset[str]) -> Reader:
    """The Reader these actions make: the api's only builder of a TextAccess,
    so every text-serving read gets the table's answer."""
    full: set[str] = set()
    masked: set[str] = set()
    restricted: dict[str, RestrictedTo] = {}
    for kind, (action, other_roles) in DOCUMENT_RULES.items():
        if action in actions:
            full.add(kind)
        elif other_roles == "masked":
            masked.add(kind)
        else:
            restricted[kind] = _RESTRICTED_TO.get(action, "nobody")
    return Reader(
        actions=actions,
        text=TextAccess(
            full=frozenset(full),
            masked=frozenset(masked),
            pricing_notes=_PRICING in actions,
            restricted=restricted,
        ),
    )


async def reader_for(organization_id: UUID, role: Role) -> Reader:
    """What a member with this role may open and read in this organization:
    the one place it is asked (the file route, every read that serves text,
    the acts on an answer, a review's note about the prices).

    The role table answers today, so the organization is not looked at. It is
    asked for, and this is async, so that a company's own setting can be read
    here without a change to any caller."""
    return reader_with(frozenset(actions_for(role)))


def hide_pricing_note(gate: GateResponse, reader: Reader) -> GateResponse:
    """The gate as this person may read it: without the note of a decision
    about the prices (the pricing review's own, or a sign-off sent back to
    the pricing step) unless they hold view_pricing. Everything else in the
    decision stays. note_restricted_to is set only when there was a note to
    leave out."""
    payload = gate.decision_payload
    if payload is None or _PRICING in reader.actions:
        return gate
    about_prices = gate.gate_type == "commercial_approval" or (
        gate.gate_type == "final_readiness" and payload.get("send_back_to") == "pricing"
    )
    if not about_prices or not (payload.get("notes") or "").strip():
        return gate
    return gate.model_copy(
        update={
            "decision_payload": {**payload, "notes": None},
            "note_restricted_to": "pricing",
        }
    )


def hide_member_email(member: MemberResponse, role: Role) -> MemberResponse:
    """The member as this role may read them: the email only for a role
    holding manage_users_roles (PR 48, decision 3)."""
    if role in ACTION_ROLES[_MANAGE_MEMBERS]:
        return member
    return member.model_copy(update={"email": None})


def may_read_personal_details(role: Role) -> bool:
    return role in ACTION_ROLES[_PERSONAL_DETAILS]


def hide_employee_personal_details(employee: EmployeeResponse, role: Role) -> EmployeeResponse:
    """The employee as this role may read it."""
    if may_read_personal_details(role):
        return employee
    return employee.model_copy(
        update={
            "email": None,
            "professional_location": None,
            "resume_document_id": None,
            "personal_details_hidden": True,
        }
    )


async def hide_resume_sources(
    items: list[KnowledgeItemResponse], role: Role
) -> list[KnowledgeItemResponse]:
    """The knowledge items as this role may read them: an item whose source
    document is one only personal-details roles may open (a resume, and
    since PR 53 the employee master, by DOCUMENT_RULES) loses both source
    ids. One query for the whole list, and none at all for a role that reads
    personal details."""
    if may_read_personal_details(role):
        return items
    sources = {item.source_document_id for item in items if item.source_document_id is not None}
    kinds = await knowledge_service.document_kinds_for(sources)
    resumes = {
        document_id
        for document_id, kind in kinds.items()
        if document_read_action(kind) == _PERSONAL_DETAILS
    }
    return [
        item.model_copy(
            update={
                "source_document_id": None,
                "source_chunk_id": None,
                "personal_details_hidden": True,
            }
        )
        if item.source_document_id in resumes
        else item
        for item in items
    ]
