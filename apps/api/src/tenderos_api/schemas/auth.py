from typing import Annotated
from uuid import UUID

from pydantic import AfterValidator, BaseModel, EmailStr
from tenderos_backend.core.display_name import normalize_display_name
from tenderos_backend.core.organization_name import normalize_organization_name

from tenderos_api.schemas.permissions import PermissionAction

# PR 48 (decision 3): a display name, under core/display_name.py's rule
# (trimmed, 1 to 80 characters, no control character). One type for every
# request that sets a name, so registration and PATCH /auth/me cannot differ;
# a name that breaks the rule is a 422 naming the part it broke.
DisplayName = Annotated[str, AfterValidator(normalize_display_name)]

# The same for an organization's name (core/organization_name.py).
OrganizationName = Annotated[str, AfterValidator(normalize_organization_name)]


class RegisterRequest(BaseModel):
    email: EmailStr
    # 15 to 128 characters (core/password_rule.py). The route checks it, so
    # that a refused password has its own code and sentence.
    password: str
    organization_name: OrganizationName
    display_name: DisplayName


class UpdateMeRequest(BaseModel):
    display_name: DisplayName


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


# Plan item 34, option 2: the refresh token is never in a body; login,
# register and refresh set it as an HttpOnly cookie (session_cookie.py).
class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserResponse(BaseModel):
    id: UUID
    email: str
    display_name: str
    is_active: bool


class RegisterResponse(BaseModel):
    user: UserResponse
    organization_id: UUID
    access_token: str
    token_type: str = "bearer"


class MeMembership(BaseModel):
    organization_id: UUID
    # PR 48: the organization switcher labels each membership by name.
    organization_name: str
    role: str
    # PR 67: what this role may do in this organization, sorted by name, so a
    # screen can hide a control that would answer 403. Every route still
    # checks the role itself.
    actions: list[PermissionAction]


class MeResponse(BaseModel):
    user: UserResponse
    memberships: list[MeMembership]
