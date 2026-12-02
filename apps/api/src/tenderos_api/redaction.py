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
"""

from tenderos_backend.core.enums import Role
from tenderos_backend.domain.policies.rbac import ACTION_ROLES
from tenderos_backend.domain.services import knowledge_service

from tenderos_api.schemas.knowledge import EmployeeResponse, KnowledgeItemResponse

_PERSONAL_DETAILS = "view_personal_details"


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
    document is a resume loses both source ids. One query for the whole list,
    and none at all for a role that reads personal details."""
    if may_read_personal_details(role):
        return items
    sources = {item.source_document_id for item in items if item.source_document_id is not None}
    resumes = await knowledge_service.resume_document_ids(sources)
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
