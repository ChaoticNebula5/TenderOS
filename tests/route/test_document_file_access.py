"""PR 54 (decision 0150): who gets a file's bytes. The leak test.

One document of every kind the code writes, each with its own marker in its
bytes, asked for by a member of every role. The table below says who may
open each kind. It is written out by hand, role by role, and never read
from rbac.py or from redaction.DOCUMENT_RULES: a wrong change to either
must fail here, not move this test along.

- An allowed role gets 200 and the exact bytes.
- A refused role gets 403 DOCUMENT_RESTRICTED with details.restricted_to
  saying who can open the file, and a body that holds none of the file.
- A kind no rule names is opened by nobody, the admin included.
- Someone who is not a member of the document's organization gets 403
  ORG_ACCESS_DENIED, for a bid's document and a library document alike,
  with no word about who can open it.
- The role is read at each request: a role changed between two requests
  decides the second one, with the same token.
- Each need-to-know opening and refusal leaves one row; a file every member
  opens leaves none.
"""

import uuid

import pytest
from fastapi.testclient import TestClient
from file_world import (
    BID_KINDS,
    LIBRARY_KINDS,
    ROLES,
    build_file_world,
    file_audit_rows,
    set_role,
    stored_document,
)
from tenderos_backend.core.document_kinds import DOCUMENT_KINDS

pytestmark = pytest.mark.asyncio

EVERY_MEMBER = frozenset(
    {
        "admin",
        "approver",
        "bid_manager",
        "commercial_reviewer",
        "proposal_writer",
        "solution_architect",
        "talent_reviewer",
    }
)
PRICING = frozenset({"admin", "approver", "bid_manager", "commercial_reviewer"})
PERSONAL = frozenset({"admin", "bid_manager", "solution_architect", "talent_reviewer"})
# The same four as PRICING today, and a list of its own: a company will choose
# the two apart.
MONEY = frozenset({"admin", "approver", "bid_manager", "commercial_reviewer"})
NOBODY: frozenset[str] = frozenset()

# kind -> (the roles that open the file, the word a refusal carries)
WHO_OPENS: dict[str, tuple[frozenset[str], str | None]] = {
    "amendment": (EVERY_MEMBER, None),
    "annexure": (EVERY_MEMBER, None),
    "audited_accounts": (MONEY, "money_papers"),
    "bank_guarantee": (MONEY, "money_papers"),
    # PR 57: the bidder's own file on a bid (a brochure, a signed form).
    "bidder_document": (EVERY_MEMBER, None),
    "capability_statement": (EVERY_MEMBER, None),
    "certification_documents": (EVERY_MEMBER, None),
    "clarification": (EVERY_MEMBER, None),
    "company_certificate": (EVERY_MEMBER, None),
    "company_policy": (EVERY_MEMBER, None),
    "company_registration": (EVERY_MEMBER, None),
    # A paper nobody has sorted yet is kept as close as the accounts.
    "company_unsorted": (MONEY, "money_papers"),
    "completion_certificate": (EVERY_MEMBER, None),
    "employee_master": (PERSONAL, "personal_details"),
    "pricing_workbook": (PRICING, "pricing"),
    "resume": (PERSONAL, "personal_details"),
    "rfp": (EVERY_MEMBER, None),
    "tax_paper": (MONEY, "money_papers"),
    "turnover_certificate": (MONEY, "money_papers"),
    "unclassified": (EVERY_MEMBER, None),
}
# A kind the code does not write and no rule names.
UNKNOWN_KIND = "site_photographs"


async def test_the_table_names_every_kind_and_every_role():
    assert set(WHO_OPENS) == set(DOCUMENT_KINDS), "a kind has no row in this test's table"
    assert BID_KINDS | LIBRARY_KINDS == set(DOCUMENT_KINDS), "a kind has no place in file_world"
    assert frozenset(ROLES) == EVERY_MEMBER, "a role was added: decide what it opens"
    assert UNKNOWN_KIND not in DOCUMENT_KINDS


def _marker(kind: str) -> bytes:
    return f"ZXFILE-{kind.upper()}-CONTENT".encode()


def _content(kind: str) -> bytes:
    return b"%PDF-1.7\n" + _marker(kind) + b"\n%%EOF\n"


async def test_each_kind_of_file_is_opened_only_by_the_roles_that_may(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    table = {**WHO_OPENS, UNKNOWN_KIND: (NOBODY, "nobody")}
    documents = {
        kind: await stored_document(world, kind=kind, content=_content(kind)) for kind in table
    }

    problems: list[str] = []
    for kind, (allowed, word) in table.items():
        for role in ROLES:
            response = client.get(f"/documents/{documents[kind]}/file", headers=world.headers[role])
            label = f"{kind} as {role}"
            if role in allowed:
                if response.status_code != 200 or response.content != _content(kind):
                    problems.append(f"{label}: expected the file, got {response.status_code}")
                continue
            # Refused: no byte of any file, whatever else is wrong.
            for other in table:
                if _marker(other) in response.content:
                    problems.append(f"{label}: the refusal carries {other}'s bytes")
            if response.status_code != 403:
                problems.append(f"{label}: expected 403, got {response.status_code}")
                continue
            error = response.json()["error"]
            if error["code"] != "DOCUMENT_RESTRICTED":
                problems.append(f"{label}: code {error['code']}")
            if error.get("details") != {"restricted_to": word}:
                problems.append(f"{label}: details {error.get('details')}, expected {word}")
            if "content-disposition" in response.headers:
                problems.append(f"{label}: the refusal names a file")
    assert problems == [], f"{len(problems)} problems:\n" + "\n".join(problems)

    # The record: one row per opening and per refusal of a need-to-know
    # file, by the person who asked; none for a file every member opens.
    by_user = {user_id: role for role, user_id in world.user_ids.items()}
    for kind, (allowed, word) in table.items():
        rows = await file_audit_rows(documents[kind])
        if word is None:
            assert rows == [], f"{kind}: every member opens it, so nothing is recorded"
            continue
        opened = sorted(by_user[row.actor_id] for row in rows if row.action == "document_file_open")
        refused = sorted(
            by_user[row.actor_id] for row in rows if row.action == "document_file_refuse"
        )
        assert opened == sorted(allowed), kind
        assert refused == sorted(EVERY_MEMBER - allowed), kind
        assert all(row.event_metadata == {"kind": kind, "restricted_to": word} for row in rows), (
            kind
        )


async def test_someone_outside_the_organization_gets_nothing_and_no_reason(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    outsider, _, _ = register_actor(email=f"{uuid.uuid4()}@example.com", org_name="Another Org")
    for kind in ("rfp", "pricing_workbook", "resume", "capability_statement", UNKNOWN_KIND):
        document_id = await stored_document(world, kind=kind, content=_content(kind))
        response = client.get(f"/documents/{document_id}/file", headers=outsider)
        assert response.status_code == 403, kind
        error = response.json()["error"]
        # Not DOCUMENT_RESTRICTED: an outsider is not told what kind of file
        # this is or who can open it.
        assert error["code"] == "ORG_ACCESS_DENIED", kind
        assert "restricted_to" not in response.text
        assert _marker(kind) not in response.content
        # And is not written into this organization's record of openings.
        assert await file_audit_rows(document_id) == []


async def test_a_role_changed_between_two_requests_decides_the_second(
    client: TestClient, register_actor, add_member_with_role
):
    world = build_file_world(client, register_actor, add_member_with_role)
    workbook = await stored_document(world, kind="pricing_workbook", content=_content("w"))
    resume = await stored_document(world, kind="resume", content=_content("r"))
    reviewer = world.headers["commercial_reviewer"]

    def status(document_id: str) -> int:
        return client.get(f"/documents/{document_id}/file", headers=reviewer).status_code

    # A commercial reviewer opens the workbook and not the resume.
    assert (status(workbook), status(resume)) == (200, 403)

    # Made a talent reviewer: the same token now opens the resume and not
    # the workbook. Nothing is cached, so the change takes effect at once.
    await set_role(world, "commercial_reviewer", "talent_reviewer")
    assert (status(workbook), status(resume)) == (403, 200)

    # A proposal writer opens neither.
    await set_role(world, "commercial_reviewer", "proposal_writer")
    assert (status(workbook), status(resume)) == (403, 403)

    # And back.
    await set_role(world, "commercial_reviewer", "commercial_reviewer")
    assert (status(workbook), status(resume)) == (200, 403)
