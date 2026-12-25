"""The rule for a bid's name and its client's (core/bid_name.py), on the two
routes that take them: creating a bid, and PATCH. A name stored before the
rule stays as it is, and its bid can still be changed. Every name is made
up.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from tenderos_backend.db.unit_of_work import UnitOfWork

LONG = "x" * 301


def _create(client: TestClient, actor: tuple, **body: object):
    headers, _, org_id = actor
    return client.post(f"/organizations/{org_id}/tenders", json=body, headers=headers)


def _patch(client: TestClient, actor: tuple, tender_id: str, **body: object):
    return client.patch(f"/tenders/{tender_id}", json=body, headers=actor[0])


REFUSED = pytest.mark.parametrize(
    ("body", "field", "sentence"),
    [
        ({"name": "   "}, "name", "A bid's name cannot be blank."),
        ({"name": LONG}, "name", "A bid's name can be up to 300 characters."),
        (
            {"name": "Port\toperations"},
            "name",
            "A bid's name cannot contain a tab, a line break or another control character.",
        ),
        ({"client_name": LONG}, "client_name", "A client's name can be up to 300 characters."),
        (
            {"client_name": "Kaveri\nPort"},
            "client_name",
            "A client's name cannot contain a tab, a line break or another control character.",
        ),
    ],
    ids=["blank", "301", "a tab", "client of 301", "client with a line break"],
)


def _assert_refused(response, field: str, sentence: str) -> None:
    assert response.status_code == 422, response.text
    [error] = response.json()["detail"]
    assert error["loc"] == ["body", field]
    assert error["msg"] == f"Value error, {sentence}"


@REFUSED
def test_creating_a_bid_refuses_the_name_and_makes_no_bid(
    client: TestClient, register_actor, body, field, sentence
):
    actor = register_actor()
    headers, _, org_id = actor

    _assert_refused(_create(client, actor, **{"name": "A bid", **body}), field, sentence)

    assert client.get(f"/organizations/{org_id}/tenders", headers=headers).json() == []


@REFUSED
def test_a_patch_refuses_the_name_and_changes_nothing(
    client: TestClient, register_actor, body, field, sentence
):
    actor = register_actor()
    created = _create(client, actor, name="A bid", client_name="A client").json()

    refused = _patch(client, actor, created["id"], **body, tender_number="NIT/9")

    _assert_refused(refused, field, sentence)
    kept = client.get(f"/tenders/{created['id']}", headers=actor[0]).json()
    assert (kept["name"], kept["client_name"], kept["tender_number"]) == ("A bid", "A client", None)


def test_a_name_and_a_client_of_300_are_trimmed_and_kept(client: TestClient, register_actor):
    actor = register_actor()
    name, client_name = "n" * 300, "c" * 300

    created = _create(client, actor, name=f"  {name} ", client_name=f" {client_name}\n")

    assert created.status_code == 201, created.text
    assert (created.json()["name"], created.json()["client_name"]) == (name, client_name)
    renamed = _patch(client, actor, created.json()["id"], name="  Short ", client_name=" Two ")
    assert (renamed.json()["name"], renamed.json()["client_name"]) == ("Short", "Two")


@pytest.mark.parametrize("blank", ["", "   ", None], ids=["empty", "spaces", "null"])
def test_a_blank_client_is_no_client(client: TestClient, register_actor, blank):
    actor = register_actor()

    created = _create(client, actor, name="A bid", client_name=blank)
    assert created.status_code == 201, created.text
    assert created.json()["client_name"] is None

    # A PATCH clears the client the same way, and one that does not send it
    # leaves it alone.
    with_client = _create(client, actor, name="Another", client_name="A client").json()
    untouched = _patch(client, actor, with_client["id"], tender_number="NIT/9")
    assert untouched.json()["client_name"] == "A client"
    cleared = _patch(client, actor, with_client["id"], client_name=blank)
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["client_name"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("stored", ["   ", "x" * 400, "Two\nlines"], ids=["blank", "400", "lines"])
async def test_a_name_from_before_the_rule_stays_and_its_bid_can_be_changed(
    client: TestClient, register_actor, stored
):
    actor = register_actor()
    tender_id = _create(client, actor, name="A bid").json()["id"]
    async with UnitOfWork() as uow:
        await uow.session.execute(
            text("UPDATE tenders SET name = :stored, client_name = :stored WHERE id = :id"),
            {"stored": stored, "id": uuid.UUID(tender_id)},
        )
        await uow.commit()

    read = client.get(f"/tenders/{tender_id}", headers=actor[0])
    assert read.status_code == 200, read.text
    changed = _patch(client, actor, tender_id, tender_number="NIT/9")

    assert changed.status_code == 200, changed.text
    for body in (read.json(), changed.json()):
        assert (body["name"], body["client_name"]) == (stored, stored)
    assert changed.json()["tender_number"] == "NIT/9"
