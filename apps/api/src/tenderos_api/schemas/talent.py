from uuid import UUID

from pydantic import BaseModel, Field

from tenderos_api.schemas.sources import SourceCitation


class RoleRequirementResponse(BaseModel):
    id: UUID
    tender_id: UUID
    role_name: str
    min_experience_years: float | None
    required_skills: list = Field(default_factory=list)
    required_certs: list = Field(default_factory=list)
    # PR 53 (decision 0149): the chunk the role was read from, with its
    # document, place and text as the caller's role may read it. Null for a
    # role with no source chunk. Filled by the route, never read off the row.
    source: SourceCitation | None = None

    model_config = {"from_attributes": True}


class RoleMatchResponse(BaseModel):
    id: UUID
    role_requirement_id: UUID
    employee_knowledge_item_id: UUID
    score: float | None
    strengths: list = Field(default_factory=list)
    # The scoring's stored gaps, then (plan items 89 and 91) any certificate
    # gap found after scoring, read at request time and marked
    # "found_after_scoring": true.
    gaps: list = Field(default_factory=list)
    human_selected: bool
    # Plan item 86: the employee's knowledge item is archived (removed from
    # the roster) now. Not a role_matches column: the routes read it at
    # request time, so the team page shows it the moment someone archives.
    employee_archived: bool = False

    model_config = {"from_attributes": True}


class SelectCandidateRequest(BaseModel):
    """G8's POST /roles/{role_id}/select-candidate. `selected` defaults
    True (the common case); the same route also handles the Build Guide's
    "deselecting employee does not delete employee" test with
    selected=False, since G8 locks only one route for this action.
    """

    employee_knowledge_item_id: UUID
    selected: bool = True
