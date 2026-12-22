"""What sign-up refuses: a new password outside 15 to 128 characters
(core/password_rule.py) and an organization name outside its rule
(core/organization_name.py). The rules' own cases are in tests/unit; these
check that the route applies them, what it answers, that signing in applies
neither, and that the service holds the name's rule for a caller that is not
the route."""

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from tenderos_backend.core.organization_name import InvalidOrganizationNameError
from tenderos_backend.core.security import hash_password
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.user import User
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import auth_service


async def _account(email: str) -> User | None:
    async with UnitOfWork() as uow:
        return await uow.users.get_by_email(email)


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("length", "says"),
    [(14, "at least 15"), (129, "at most 128")],
)
async def test_a_new_password_outside_the_limits_is_refused(
    client: TestClient, registration_body, length: int, says: str
):
    # Letters that are in no other part of the body or the answer.
    body = {**registration_body(), "password": ("zq" * length)[:length]}

    response = client.post("/auth/register", json=body)

    assert response.status_code == 422, response.text
    error = response.json()["error"]
    assert error["code"] == "PASSWORD_REFUSED"
    assert says in error["message"]
    # A schema's own 422 would hold the refused value.
    assert "zq" not in response.text
    assert response.headers.get_list("set-cookie") == []
    assert await _account(body["email"]) is None


@pytest.mark.parametrize("length", [15, 128])
def test_a_new_password_at_either_limit_signs_up_and_in(
    client: TestClient, registration_body, length: int
):
    body = {**registration_body(), "password": (uuid.uuid4().hex * 4)[:length]}

    assert client.post("/auth/register", json=body).status_code == 201

    again = client.post("/auth/login", json={"email": body["email"], "password": body["password"]})

    assert again.status_code == 200, again.text


@pytest.mark.asyncio
async def test_an_older_account_signs_in_whatever_its_passwords_length(client: TestClient):
    # Made as an account from before the rule was: the row alone.
    short = uuid.uuid4().hex[:7]
    email = f"{uuid.uuid4()}@example.com"
    async with UnitOfWork() as uow:
        await uow.users.create(
            email=email, password_hash=hash_password(short), display_name="Older Account"
        )
        await uow.commit()

    response = client.post("/auth/login", json={"email": email, "password": short})

    assert response.status_code == 200, response.text


@pytest.mark.parametrize(
    "name",
    ["", "   ", "x" * 81, "Konark\tInfra"],
    ids=["empty", "spaces", "81 characters", "tab"],
)
def test_an_organization_name_that_breaks_the_rule_is_refused(
    client: TestClient, registration_body, name: str
):
    response = client.post("/auth/register", json=registration_body(org_name=name))

    assert response.status_code == 422, response.text
    [error] = response.json()["detail"]
    assert error["loc"] == ["body", "organization_name"]


@pytest.mark.asyncio
async def test_the_organizations_name_is_trimmed(client: TestClient, registration_body):
    body = registration_body(org_name="  Konark Infra Systems  ")

    response = client.post("/auth/register", json=body)

    assert response.status_code == 201, response.text
    async with UnitOfWork() as uow:
        name = await uow.session.scalar(
            select(Organization.name).where(
                Organization.id == uuid.UUID(response.json()["organization_id"])
            )
        )
    assert name == "Konark Infra Systems"


@pytest.mark.asyncio
async def test_the_service_applies_the_name_rule_without_the_route(client: TestClient):
    # Tests and scripts make accounts through the service, past the schema.
    def account(organization_name: str):
        return auth_service.register(
            email=f"{uuid.uuid4()}@example.com",
            password=uuid.uuid4().hex,
            organization_name=organization_name,
            display_name="Asha Rao",
        )

    with pytest.raises(InvalidOrganizationNameError, match="blank"):
        await account("   ")

    made = await account("  Konark Infra Systems  ")

    assert made.organization.name == "Konark Infra Systems"
