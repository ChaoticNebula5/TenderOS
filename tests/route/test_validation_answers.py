"""A 422 says what is wrong with a request, and never repeats what was sent.

FastAPI's own answer has each refused value in it ("input"), and for a field
that is missing the value is the whole body: a sign-up without its email came
back with the password. errors.py answers type, loc and msg only, for every
route. The password here is made up, as is everything else.
"""

import pytest
from fastapi.testclient import TestClient

WEB = {"X-TenderOS-Client": "web"}
# Sent as the password; no answer may hold it.
MARKED = "ZXsecret made up words 41"
SIGN_UP = {
    "email": "someone@example.com",
    "password": MARKED,
    "organization_name": "Made Up Works",
    "display_name": "Some One",
}
SIGN_IN = {"email": "someone@example.com", "password": MARKED}


def _without(body: dict, *fields: str) -> dict:
    return {key: value for key, value in body.items() if key not in fields}


def _refused(response, *where: list) -> list[dict]:
    """The answer's errors, once it is a 422 about these places and holds
    nothing but a type, a place and a sentence for each."""
    assert response.status_code == 422, response.text
    assert set(response.json()) == {"detail"}
    errors = response.json()["detail"]
    assert [error["loc"] for error in errors] == list(where)
    for error in errors:
        assert set(error) == {"type", "loc", "msg"}
        assert error["type"] and error["msg"]
    return errors


@pytest.mark.parametrize(
    ("path", "body", "where"),
    [
        ("/auth/register", _without(SIGN_UP, "email"), ["body", "email"]),
        ("/auth/register", _without(SIGN_UP, "organization_name"), ["body", "organization_name"]),
        ("/auth/register", {**SIGN_UP, "display_name": "  "}, ["body", "display_name"]),
        ("/auth/login", _without(SIGN_IN, "email"), ["body", "email"]),
        ("/auth/login", {**SIGN_IN, "email": "not an email"}, ["body", "email"]),
        # The password itself is what is refused.
        ("/auth/register", {**SIGN_UP, "password": [MARKED]}, ["body", "password"]),
        ("/auth/login", {**SIGN_IN, "password": [MARKED]}, ["body", "password"]),
    ],
    ids=[
        "sign-up without an email",
        "sign-up without an organisation",
        "sign-up with a blank name",
        "sign-in without an email",
        "sign-in with a bad email",
        "sign-up with a password that is not a string",
        "sign-in with a password that is not a string",
    ],
)
def test_a_refused_sign_up_or_sign_in_never_repeats_the_password(
    client: TestClient, path, body, where
):
    response = client.post(path, json=body, headers=WEB)

    _refused(response, where)
    assert "ZXsecret" not in response.text


@pytest.mark.parametrize("path", ["/auth/register", "/auth/login"])
def test_a_body_that_is_not_json_is_not_repeated(client: TestClient, path):
    response = client.post(
        path,
        content=f'{{"password": "{MARKED}", ',
        headers={**WEB, "Content-Type": "application/json"},
    )

    assert response.status_code == 422, response.text
    assert all(set(error) == {"type", "loc", "msg"} for error in response.json()["detail"])
    assert "ZXsecret" not in response.text


def test_every_other_route_says_what_is_wrong_in_the_same_shape(client: TestClient, register_actor):
    headers, _, org_id = register_actor()

    # A body, a query and a path, each with a value that cannot be read. The
    # body has two errors, and one of them is a rule of our own. The bid's id
    # is read by the permission check, which has a sentence of its own.
    tenders = f"/organizations/{org_id}/tenders"
    body = client.post(
        tenders, json={"name": "ZXname" * 60, "submission_due_at": ["ZXdue"]}, headers=headers
    )
    query = client.get(tenders, params={"state": "ZXstate"}, headers=headers)
    path = client.get("/tenders/ZXtender", headers=headers)

    [name, _due] = _refused(body, ["body", "name"], ["body", "submission_due_at"])
    assert name["msg"] == "Value error, A bid's name can be up to 300 characters."
    _refused(query, ["query", "state"])
    assert path.status_code == 422, path.text
    assert path.json() == {"detail": "Malformed tender_id in path: not a UUID"}
    for response in (body, query, path):
        assert "ZX" not in response.text, response.text
