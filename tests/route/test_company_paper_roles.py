"""Who manages what in the library: people's records, the company's papers and
its money papers.

One action used to cover the whole library. Now each act asks for one of
three, by what it touches, and MANAGES says who may do each of them. The
table is written out by hand, role by role, and never read from rbac.py: a
wrong change there must fail here, not move this test along.

- Every act as every role. One the table names is let through; any other gets
  403 ROLE_NOT_PERMITTED. One failure lists every act and role that differ.
- A company document is not changed by PATCH /knowledge/{id} at all. A role
  that manages it is told where it is changed, and nothing is written.
- The kind is asked again as a choice is stored, so a policy that turns out
  to be the accounts is not chosen by somebody who cannot open them.
- The list of imports holds only what its reader may decide on.
- Every route that asks for one of the three actions is in this table or
  among the queue's reads, which are in test_read_access_matrix.py.

Who opens a paper's file is in test_document_file_access.py, and who acts on
an answer written from one in test_money_paper_text.py. Every company,
person and paper is made up.
"""

import io
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import docx
import pytest
from company_papers import ACCOUNTS, POLICY, POLICY_NAME, Paper, paper, set_kind
from fastapi.routing import APIRoute, iter_route_contexts
from fastapi.testclient import TestClient
from file_world import DOCX, ROLES, FileWorld, build_file_world
from httpx import Response
from tenderos_api.main import app
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import knowledge_service
from test_read_access_matrix import READ_MATRIX, _rbac_actions

PEOPLE = frozenset({"bid_manager", "solution_architect", "talent_reviewer", "admin"})
COMPANY = frozenset({"bid_manager", "solution_architect", "admin"})
MONEY = frozenset({"bid_manager", "commercial_reviewer", "admin"})

MANAGING_ACTIONS = {"manage_people_records", "manage_company_papers", "manage_money_papers"}


@dataclass(frozen=True)
class Library:
    """One company's library with an item of each sort, a bid to choose them
    for, and an import of each sort with one item waiting for a decision."""

    world: FileWorld
    person: str
    certificate: str
    project: str
    capability: str
    policy: Paper
    accounts: Paper
    people_item: str
    statement_item: str


async def _library(client: TestClient, register_actor, add_member_with_role) -> Library:
    world = build_file_world(client, register_actor, add_member_with_role)
    org = uuid.UUID(world.org_id)
    admin = uuid.UUID(world.user_ids["admin"])
    async with UnitOfWork() as uow:
        person, _ = await uow.knowledge.create_employee(
            organization_id=org,
            name="Mira Sandhu",
            content_fingerprint=uuid.uuid4().hex,
            title="Mira Sandhu",
        )
        certificate, _ = await uow.knowledge.create_certification(
            organization_id=org,
            title="A made up certificate",
            content_fingerprint=uuid.uuid4().hex,
            holder_employee_item_id=person.id,
        )
        project, _ = await uow.knowledge.create_past_project(
            organization_id=org,
            title="A made up depot",
            content_fingerprint=uuid.uuid4().hex,
        )
        capability, _ = await uow.knowledge.create_capability(
            organization_id=org,
            title="A made up capability",
            content_fingerprint=uuid.uuid4().hex,
        )
        await uow.commit()

    async def waiting_item(import_type: str) -> str:
        batch = await knowledge_service.create_import_batch(org, import_type, None, admin)
        async with UnitOfWork() as uow:
            item = await uow.knowledge.create_import_item(
                batch_id=batch.id, source_ref="row_1", extracted_payload={"name": "Mira Sandhu"}
            )
            await uow.knowledge.update_import_item(item.id, status="needs_review")
            await uow.commit()
            return str(item.id)

    return Library(
        world=world,
        person=str(person.id),
        certificate=str(certificate.id),
        project=str(project.id),
        capability=str(capability.id),
        policy=await paper(org, POLICY, POLICY_NAME, words="We write our work down."),
        accounts=await paper(org),
        people_item=await waiting_item("bulk_resumes"),
        statement_item=await waiting_item("manual"),
    )


def _file(act: str, role: str) -> tuple[str, bytes, str]:
    """A small Word file with words of its own. The library keeps one
    document for one content, whatever it was sent as."""
    document = docx.Document()
    document.add_paragraph(f"A made up paper: {act}, by the {role}.")
    buffer = io.BytesIO()
    document.save(buffer)
    return (f"{role}.docx", buffer.getvalue(), DOCX)


@dataclass(frozen=True)
class Act:
    """One act on the library: its route, who may do it, and how it is sent.
    `sends` gives the path's own values and the request's arguments.
    `answers`: what a role that may do it gets. Left out where that depends
    on the item (an import's decisions, whose answers are tested in
    test_resume_review_routes.py and those beside it): then anything but a
    refusal of the role, and no fault."""

    name: str
    method: str
    template: str
    who: frozenset[str]
    sends: Callable[[Library, str], tuple[dict[str, str], dict[str, Any]]]
    answers: int | None = None

    def ask(self, client: TestClient, library: Library, role: str) -> Response:
        path, arguments = self.sends(library, role)
        ids = {"org_id": library.world.org_id, "tender_id": library.world.tender_id, **path}
        headers = {**library.world.headers[role], "Idempotency-Key": uuid.uuid4().hex}
        return client.request(
            self.method, self.template.format(**ids), headers=headers, **arguments
        )


_UPLOADS = "/organizations/{org_id}/knowledge"
_DECISION = "/knowledge/import-items/{item_id}"
_ONE = "/{knowledge_item_id}"
_ITEM = f"/knowledge{_ONE}"
_PERSON = f"/employees{_ONE}"
_CHOICE = f"/tenders/{{tender_id}}/knowledge-selections{_ONE}"


def _upload(name: str, route: str, who: frozenset[str], *, field: str = "file") -> Act:
    def sends(_library: Library, role: str):
        return {}, {"files": [(field, _file(name, role))]}

    return Act(name, "POST", f"{_UPLOADS}/{route}", who, sends, answers=202)


def _change(name: str, who: frozenset[str], item: Callable[[Library], str]) -> Act:
    def sends(library: Library, role: str):
        return {"knowledge_item_id": item(library)}, {"json": {"title": f"Named by {role}"}}

    return Act(f"change {name}", "PATCH", _ITEM, who, sends, answers=200)


def _choose(name: str, who: frozenset[str], item: Callable[[Library], str]) -> Act:
    def sends(library: Library, _role: str):
        return {"knowledge_item_id": item(library)}, {"json": {"selected": True}}

    return Act(f"choose {name} for a bid", "PUT", _CHOICE, who, sends, answers=200)


def _decide(route: str, body: dict[str, Any] | None = None) -> list[Act]:
    """A decision on an import's item, once for people's papers and once for
    the capability statement."""

    def act(of: str, who: frozenset[str], item: Callable[[Library], str]) -> Act:
        def sends(library: Library, _role: str):
            return {"item_id": item(library)}, ({} if body is None else {"json": body})

        return Act(f"{route}, an import of {of}", "POST", f"{_DECISION}/{route}", who, sends)

    return [
        act("people's papers", PEOPLE, lambda library: library.people_item),
        act("the capability statement", COMPANY, lambda library: library.statement_item),
    ]


def _of_the_person(library: Library) -> dict[str, str]:
    return {"knowledge_item_id": library.person}


def _employee_list(_library: Library, role: str):
    rows = f"employee_code,name\n{role},A made up person\n".encode()
    return {}, {"files": {"file": (f"{role}.csv", rows, "text/csv")}}


MANAGES: list[Act] = [
    _upload("send the capability statement", "documents", COMPANY),
    _upload("send certificates", "import-batches/certifications", PEOPLE),
    _upload("send resumes", "import-batches/resumes", PEOPLE, field="files"),
    Act(
        "send an employee list",
        "POST",
        f"{_UPLOADS}/import-batches/employee-master",
        PEOPLE,
        _employee_list,
        answers=202,
    ),
    Act(
        "correct a person's record",
        "PATCH",
        f"{_PERSON}/profile",
        PEOPLE,
        lambda library, role: (_of_the_person(library), {"json": {"current_title": role}}),
        answers=200,
    ),
    Act(
        "verify a person",
        "POST",
        f"{_PERSON}/verify",
        PEOPLE,
        lambda library, _role: (_of_the_person(library), {"json": {"eligible_for_bid": True}}),
        answers=200,
    ),
    Act(
        "replace a person's resume",
        "POST",
        f"{_PERSON}/resume",
        PEOPLE,
        lambda library, role: (
            _of_the_person(library),
            {"files": {"file": _file("a person's resume", role)}},
        ),
        answers=202,
    ),
    _change("a person's record", PEOPLE, lambda library: library.person),
    _change("a certificate", PEOPLE, lambda library: library.certificate),
    _change("a project", COMPANY, lambda library: library.project),
    _change("a capability", COMPANY, lambda library: library.capability),
    _choose("a person", PEOPLE, lambda library: library.person),
    _choose("a certificate", PEOPLE, lambda library: library.certificate),
    _choose("a project", COMPANY, lambda library: library.project),
    _choose("a capability", COMPANY, lambda library: library.capability),
    _choose("an ordinary paper", COMPANY, lambda library: str(library.policy.item)),
    _choose("a money paper", MONEY, lambda library: str(library.accounts.item)),
    *_decide("approve"),
    *_decide("import-as-new", {}),
    *_decide("retry"),
    *_decide("project-links/retry"),
    *_decide("reject", {}),
]


def _is_refusal_of_the_role(response: Response) -> bool:
    return response.status_code == 403 and response.json()["error"]["code"] == "ROLE_NOT_PERMITTED"


@pytest.mark.asyncio
async def test_each_act_on_the_library_is_done_by_the_roles_that_manage_it(
    client: TestClient, register_actor, add_member_with_role
):
    library = await _library(client, register_actor, add_member_with_role)

    problems: list[str] = []
    for act in MANAGES:
        for role in ROLES:
            response = act.ask(client, library, role)
            label = f"{act.name} as {role}: {response.status_code}"
            if role not in act.who:
                if not _is_refusal_of_the_role(response):
                    problems.append(f"{label}, expected ROLE_NOT_PERMITTED")
            elif act.answers is not None:
                if response.status_code != act.answers:
                    problems.append(f"{label}, expected {act.answers}")
            elif response.status_code == 403 or response.status_code >= 500:
                problems.append(f"{label}, expected an answer of the route's own")

    assert problems == [], f"{len(problems)} differ:\n" + "\n".join(problems)


@pytest.mark.asyncio
async def test_a_company_document_is_not_changed_with_the_other_items(
    client: TestClient, register_actor, add_member_with_role
):
    """The role is asked first, so a role that may not manage it learns
    nothing of where it is changed."""
    library = await _library(client, register_actor, add_member_with_role)

    for one, who in ((library.policy, COMPANY), (library.accounts, MONEY)):
        for role in ROLES:
            response = client.patch(
                f"/knowledge/{one.item}",
                json={"title": "Another name", "status": "archived"},
                headers=library.world.headers[role],
            )
            label = f"{one.name} as {role}: {response.text}"
            if role in who:
                assert response.status_code == 409, label
                assert response.json()["error"]["code"] == "USE_COMPANY_PAPERS", label
            else:
                assert _is_refusal_of_the_role(response), label
        async with UnitOfWork() as uow:
            item = await uow.knowledge.get_knowledge_item(one.item)
        assert item is not None
        assert (item.title, item.status) == (one.name, "active")


@pytest.mark.asyncio
async def test_a_policy_that_turns_out_to_be_the_accounts_is_not_chosen(
    client: TestClient, register_actor, add_member_with_role, monkeypatch
):
    """Somebody corrects its kind after the route asked and before the choice
    is stored. The service asks again, by the kind it has then."""
    library = await _library(client, register_actor, add_member_with_role)
    stores = knowledge_service.set_knowledge_selection

    async def corrected_first(*args, **kwargs):
        await set_kind(library.policy, ACCOUNTS)
        return await stores(*args, **kwargs)

    monkeypatch.setattr(knowledge_service, "set_knowledge_selection", corrected_first)
    [choose] = [act for act in MANAGES if act.name == "choose an ordinary paper for a bid"]

    response = choose.ask(client, library, "solution_architect")

    assert _is_refusal_of_the_role(response), response.text
    async with UnitOfWork() as uow:
        chosen = await uow.knowledge.list_selections_for_tender(uuid.UUID(library.world.tender_id))
    assert chosen == []


@pytest.mark.asyncio
async def test_the_list_of_imports_holds_what_its_reader_may_decide_on(
    client: TestClient, register_actor, add_member_with_role
):
    """The capability statement's is left out for a talent reviewer, who
    would be refused on opening it. Each batch listed opens."""
    library = await _library(client, register_actor, add_member_with_role)

    for role in ROLES:
        headers = library.world.headers[role]
        response = client.get(
            f"/organizations/{library.world.org_id}/knowledge/import-batches", headers=headers
        )
        if role not in PEOPLE:
            assert _is_refusal_of_the_role(response), (role, response.text)
            continue
        assert response.status_code == 200, (role, response.text)
        listed = {batch["import_type"] for batch in response.json()}
        assert listed == {"bulk_resumes"} | ({"manual"} if role in COMPANY else set()), role
        for batch in response.json():
            for path in ("", "/items"):
                url = f"/knowledge/import-batches/{batch['id']}{path}"
                opened = client.get(url, headers=headers)
                assert opened.status_code == 200, (role, batch["import_type"], opened.text)


def test_every_route_that_manages_the_library_is_in_the_table():
    routes = {
        (method, route.path)
        for route in iter_route_contexts(app.routes)
        if isinstance(route.original_route, APIRoute) and _rbac_actions(route) & MANAGING_ACTIONS
        for method in route.methods or ()
    }
    reads = {(read.method, read.template) for read in READ_MATRIX}

    assert routes - reads == {(act.method, act.template) for act in MANAGES}
    # And the reads among them are the import queue's four.
    assert len(routes & reads) == 4, routes & reads
