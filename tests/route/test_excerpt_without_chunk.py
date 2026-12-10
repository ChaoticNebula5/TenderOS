"""PR 57b: a document excerpt that has lost its chunk is withheld from every
role.

An evidence link's excerpt is text copied from a document, and who may read
it is decided by that document's kind, read through the link's chunk. A
link with no chunk has no document to judge it by. Before PR 57b such a
link was served as stored; a chunk deleted under a link (the old SET NULL)
would then hand a workbook's or a resume's text to every role.

Migration 060 keeps a link's chunk from being deleted, so this is the
second guard. A document excerpt with no chunk is withheld from everyone
and its excerpt is never selected; a chunkless link of any other kind (a
sentence talent_service wrote about a knowledge item) is served as before.

ck_evidence_link_has_source requires a knowledge item or a chunk, so the
stranded excerpt here has a knowledge item, as one stranded by the old
SET NULL would. The two links differ only in their kind, which is the
condition under test.

Both layers are checked: the repository (the excerpt never leaves the
database) and both traces as each of the seven roles (the rule, and the
text nowhere in the answer). Every value is fake.
"""

import uuid

import pytest
import review_world
from citation_seed import chunk_on_new_document, new_bid
from claim_rows import NOT_LOCATED
from fastapi.testclient import TestClient
from read_world import ROLES
from tenderos_api.redaction import text_access
from tenderos_backend.core.enums import Role
from tenderos_backend.db.unit_of_work import UnitOfWork

pytestmark = pytest.mark.asyncio

STRANDED = "Stranded excerpt marker 4417."
SENTENCE = "Written by the service, marker 9921."


async def _world(org_id: str) -> dict[str, str]:
    org = uuid.UUID(org_id)
    async with UnitOfWork() as uow:
        tender = await new_bid(uow, org_id)
        _, rfp_chunk = await chunk_on_new_document(
            uow, kind="rfp", filename="rfp.pdf", text="Clause 9.", tender_id=tender.id
        )
        requirement = await uow.requirements.create(
            tender_id=tender.id,
            display_code="EXP-001",
            requirement_text="The bidder shall have completed two metro depots.",
            normalized_text="the bidder shall have completed two metro depots.",
            category="experience",
            mandatory=True,
            source_chunk_id=rfp_chunk.id,
            content_fingerprint=uuid.uuid4().hex,
        )
        entry = await uow.compliance.create_compliance_entry(
            requirement_id=requirement.id, status="not_reviewed"
        )
        section = await uow.proposal.create_proposal_section(
            tender_id=tender.id, section_name="A section no template names", content="Text."
        )
        claim = await uow.proposal.create_proposal_claim(
            section_id=section.id,
            claim_text="We have completed two metro depots.",
            claim_type="experience",
            is_factual=True,
            grounding_status="grounded",
            content_fingerprint=uuid.uuid4().hex,
            **NOT_LOCATED,
        )
        library, _ = await chunk_on_new_document(
            uow,
            kind="capability_statement",
            filename="capability.pdf",
            text="Depot handover.",
            organization_id=org,
        )
        capability, _ = await uow.knowledge.create_capability(
            organization_id=org,
            title="Depot handover",
            content_fingerprint=uuid.uuid4().hex,
            source_document_id=library.id,
        )

        async def link(kind: str, excerpt: str) -> str:
            row = await uow.compliance.create_evidence_link(
                tender_id=tender.id,
                source_kind=kind,
                knowledge_item_id=capability.id,
                content_fingerprint=uuid.uuid4().hex,
                verified=True,
                validity_status="valid",
                excerpt=excerpt,
            )
            await uow.compliance.link_evidence(entry.id, row.id)
            await uow.proposal.link_claim_evidence(claim.id, row.id)
            return str(row.id)

        ids = {
            "stranded": await link("document_excerpt", STRANDED),
            "sentence": await link("capability", SENTENCE),
            "compliance_id": str(entry.id),
            "claim_id": str(claim.id),
        }
        await uow.commit()
        return ids


async def test_the_repository_never_selects_a_stranded_excerpt():
    world = await _world(str((await review_world.bid())["org"]))
    links = [uuid.UUID(world["stranded"]), uuid.UUID(world["sentence"])]

    for role in Role:
        async with UnitOfWork() as uow:
            rows = await uow.compliance.evidence_sources(links, access=text_access(role))
        stranded = rows[uuid.UUID(world["stranded"])]
        sentence = rows[uuid.UUID(world["sentence"])]
        assert stranded.excerpt is None, role
        assert stranded.has_excerpt is True, role
        assert sentence.excerpt == SENTENCE, role


async def test_every_role_is_refused_a_stranded_excerpt_on_both_traces(
    client: TestClient, register_actor, add_member_with_role
):
    admin, _, org_id = register_actor()
    headers = {"admin": admin}
    for role in ROLES:
        if role != "admin":
            email = f"{uuid.uuid4()}@example.com"
            headers[role], _, _ = register_actor(email=email)
            add_member_with_role(admin, org_id, email, role)
    world = await _world(org_id)
    assert len(headers) == 7

    for role, role_headers in headers.items():
        for path in (
            f"/compliance/{world['compliance_id']}/trace",
            f"/proposal/claims/{world['claim_id']}/trace",
        ):
            response = client.get(path, headers=role_headers)
            assert response.status_code == 200, (role, path, response.text)
            assert STRANDED not in response.text, (role, path)
            by_id = {entry["evidence_link_id"]: entry for entry in response.json()["evidence"]}

            stranded = by_id[world["stranded"]]
            assert stranded["excerpt"] is None, (role, path)
            assert stranded["text_withheld"] is True, (role, path)
            assert stranded["text_restricted_to"] == "nobody", (role, path)
            assert stranded["document_id"] is None, (role, path)

            sentence = by_id[world["sentence"]]
            assert sentence["excerpt"] == SENTENCE, (role, path)
            assert sentence["text_withheld"] is False, (role, path)
            assert sentence["text_restricted_to"] is None, (role, path)
