from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, EmailStr
from tenderos_backend.core.enums import Role


class AddMembershipRequest(BaseModel):
    email: EmailStr
    role: Role


class MembershipResponse(BaseModel):
    """The membership just added (POST .../memberships). PR 49: with the
    added person's display name beside their user id."""

    id: UUID
    organization_id: UUID
    user_id: UUID
    display_name: str
    role: str
    created_at: datetime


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
