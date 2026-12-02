from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, EmailStr
from tenderos_backend.core.enums import Role


class AddMembershipRequest(BaseModel):
    email: EmailStr
    role: Role


class MembershipResponse(BaseModel):
    id: UUID
    organization_id: UUID
    user_id: UUID
    role: str
    created_at: datetime

    model_config = {"from_attributes": True}


class ChangeMemberRoleRequest(BaseModel):
    role: Role


class MemberResponse(BaseModel):
    """One member of the organization (PR 48, GET .../members). email is
    null unless the caller is an admin (tenderos_api.redaction): every user
    has an email, so null only ever means hidden."""

    user_id: UUID
    display_name: str
    role: str
    email: str | None
