import enum

from pydantic import BaseModel
from tenderos_backend.core.enums import Role


class PermissionAction(enum.StrEnum):
    """PR 67: the name of every action in rbac.ACTION_ROLES, so OpenAPI and
    client.ts hold a fixed list. Names only: which role may take an action is
    in ACTION_ROLES and nowhere else. tests/unit/test_permission_actions.py
    holds this, the table's keys and client.ts's union equal."""

    APPROVE_COMPLIANCE = "approve_compliance"
    APPROVE_COST_BUDGET = "approve_cost_budget"
    BUILD_SUBMISSION_PACK = "build_submission_pack"
    CANCEL_WORKFLOW_RUN = "cancel_workflow_run"
    CREATE_BID = "create_bid"
    DECIDE_FINDING_RESOLUTION_GATE = "decide_finding_resolution_gate"
    EDIT_PROPOSAL = "edit_proposal"
    FINAL_READINESS_APPROVAL = "final_readiness_approval"
    GENERATE_READINESS = "generate_readiness"
    MANAGE_COMPANY_PAPERS = "manage_company_papers"
    MANAGE_MONEY_PAPERS = "manage_money_papers"
    MANAGE_PEOPLE_RECORDS = "manage_people_records"
    MANAGE_USERS_ROLES = "manage_users_roles"
    REGROUND_CLAIMS = "reground_claims"
    RESOLVE_COMMERCIAL_FINDING = "resolve_commercial_finding"
    RESOLVE_REDTEAM_FINDING = "resolve_redteam_finding"
    REVIEW_REQUIREMENTS = "review_requirements"
    SELECT_RESOURCE = "select_resource"
    TRIGGER_GRAPH_PROJECTION = "trigger_graph_projection"
    UPLOAD_CLIENT_DOCS = "upload_client_docs"
    VIEW_BID = "view_bid"
    VIEW_COMPLIANCE_TRACE = "view_compliance_trace"
    VIEW_GATES = "view_gates"
    VIEW_GRAPH = "view_graph"
    VIEW_KNOWLEDGE = "view_knowledge"
    VIEW_MEMBERS = "view_members"
    VIEW_MONEY_PAPERS = "view_money_papers"
    VIEW_PERSONAL_DETAILS = "view_personal_details"
    VIEW_PRICING = "view_pricing"
    VIEW_PROPOSAL_TRACE = "view_proposal_trace"
    VIEW_READINESS = "view_readiness"
    VIEW_SUBMISSION_PACK = "view_submission_pack"
    VIEW_WORKFLOW = "view_workflow"


class RolePermissionsResponse(BaseModel):
    """One role and the actions it may take, sorted by name (PR 67,
    GET /auth/role-permissions)."""

    role: Role
    actions: list[PermissionAction]
