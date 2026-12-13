"""PR 58 (D17): drafting's context is deterministic.

The reads drafting's context builder uses have no ORDER BY, so the facts
followed Postgres's row order: the labels, the user prompt and its
answer-cache key could change between two identical calls, and a citation
(a label) could not be mapped back to its fact afterwards (the live eval's
bid 4). The builder now sorts every list: requirements by display code,
evidence by fingerprint, roles and employees by name, each then by id.

Two bids in one organisation hold the same rows, written in opposite orders
(requirements, entries, evidence and links, roles, matches and their
evidence). Real drafting runs on each with the fake client, and every
section's user prompt, as the client received it, is the same byte for
byte. The first bid's rows are written out of order on purpose, so the
order the prompt shows is checked directly too. Every value is fake.
"""

import uuid

import pytest
from drafting_answers import narrative_answer
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.proposal import ProposalSectionAnswer
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import proposal_service

pytestmark = pytest.mark.asyncio

# (display code, category, requirement text, evidence fingerprints), written
# in this order for the first bid; none of the categories is in code order.
_REQUIREMENTS = [
    ("EXP-002", "experience", "The bidder must show two carrier migrations.", ["ev-e2b", "ev-e2a"]),
    ("EXP-001", "experience", "The bidder must show a project of similar scale.", ["ev-e1"]),
    ("TEC-002", "technical", "The solution must support active-active failover.", ["ev-shared"]),
    ("TEC-003", "technical", "The solution must expose a REST interface.", ["ev-t3b", "ev-t3a"]),
    ("TEC-001", "technical", "The solution must run on the buyer's cloud.", ["ev-t1", "ev-shared"]),
    ("SEC-001", "security", "The bidder must hold a current security audit.", ["ev-s1"]),
    ("ELG-002", "eligibility", "The bidder must be registered for tax.", ["ev-g2"]),
    ("LEG-001", "legal", "The bidder must accept the standard contract.", ["ev-l1"]),
    ("ELG-001", "eligibility", "The bidder must have traded for three years.", ["ev-g1"]),
    ("COM-002", "commercial", "Prices must be fixed for twelve months.", ["ev-c2"]),
    ("COM-001", "commercial", "Prices must be quoted in USD.", ["ev-c1b", "ev-c1a"]),
]

# (role name, role fingerprint, [(employee name, evidence fingerprints)]),
# written in this order for the first bid: neither list is in name order.
_ROLES = [
    (
        "Solution Architect",
        "role-sa",
        [("Blake Moss", ["ev-bm-b", "ev-bm-a"]), ("Avery Lin", ["ev-al"])],
    ),
    (
        "Delivery Manager",
        "role-dm",
        [("Drew Hale", ["ev-dh"]), ("Casey Ford", ["ev-cf-b", "ev-cf-a"])],
    ),
]

_TITLES = {
    "Avery Lin": "Lead Architect",
    "Blake Moss": "Principal Architect",
    "Casey Ford": "Programme Manager",
    "Drew Hale": "Delivery Lead",
}


def _excerpt(fingerprint: str) -> str:
    return f"Evidence excerpt {fingerprint}."


def _in_order[T](items: list[T], reverse: bool) -> list[T]:
    return list(reversed(items)) if reverse else list(items)


async def _organisation_with_employees() -> tuple[uuid.UUID, dict[str, uuid.UUID]]:
    async with get_session() as session:
        org = Organization(name="D17 Org")
        session.add(org)
        await session.flush()
        await session.commit()
        org_id = org.id
    employees: dict[str, uuid.UUID] = {}
    async with UnitOfWork() as uow:
        for name, title in _TITLES.items():
            item, _ = await uow.knowledge.create_employee(
                organization_id=org_id,
                name=name,
                content_fingerprint=uuid.uuid4().hex,
                title=name,
                current_title=title,
            )
            employees[name] = item.id
        await uow.commit()
    return org_id, employees


async def _bid(org_id: uuid.UUID, employees: dict[str, uuid.UUID], *, reverse: bool) -> uuid.UUID:
    """One bid holding every row above, each list written in the order
    above, or the opposite order when `reverse`."""
    async with get_session() as session:
        tender = Tender(organization_id=org_id, name="D17 Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        tender_id = tender.id

    async with UnitOfWork() as uow:
        document = await uow.documents.create(
            side="client",
            doc_type="annexure",
            filename="rfp.docx",
            storage_key=f"test/{uuid.uuid4()}",
            sha256=uuid.uuid4().hex,
            mime_type="application/octet-stream",
            file_size_bytes=10,
            tender_id=tender_id,
        )
        chunk = await uow.documents.create_chunk(
            document_id=document.id,
            chunk_index=0,
            chunk_text="RFP text.",
            normalized_text="rfp text.",
            content_hash=uuid.uuid4().hex,
        )
        await uow.documents.update_parse_status(document.id, "parsed")

        links: dict[str, uuid.UUID] = {}

        async def link_for(fingerprint: str) -> uuid.UUID:
            if fingerprint not in links:
                link = await uow.compliance.create_evidence_link(
                    tender_id=tender_id,
                    source_kind="document_excerpt",
                    content_fingerprint=fingerprint,
                    source_chunk_id=chunk.id,
                    excerpt=_excerpt(fingerprint),
                    verified=True,
                    validity_status="valid",
                )
                links[fingerprint] = link.id
            return links[fingerprint]

        for code, category, text, fingerprints in _in_order(_REQUIREMENTS, reverse):
            requirement = await uow.requirements.create(
                tender_id=tender_id,
                display_code=code,
                requirement_text=text,
                normalized_text=text.lower(),
                category=category,
                mandatory=True,
                source_chunk_id=chunk.id,
                content_fingerprint=f"req-{code}",
            )
            entry = await uow.compliance.create_compliance_entry(
                requirement_id=requirement.id, status="fully_compliant"
            )
            await uow.compliance.update_compliance_entry(entry.id, human_approved=True)
            for fingerprint in _in_order(fingerprints, reverse):
                await uow.compliance.link_evidence(entry.id, await link_for(fingerprint))

        for role_name, role_fingerprint, members in _in_order(_ROLES, reverse):
            role = await uow.talent.create_role_requirement(
                tender_id=tender_id, role_name=role_name, content_fingerprint=role_fingerprint
            )
            for name, fingerprints in _in_order(members, reverse):
                match = await uow.talent.create_role_match(
                    role_requirement_id=role.id, employee_knowledge_item_id=employees[name]
                )
                await uow.talent.update_role_match(match.id, human_selected=True)
                for fingerprint in _in_order(fingerprints, reverse):
                    await uow.talent.link_role_match_evidence(
                        match.id, await link_for(fingerprint), "technical_fit"
                    )
        await uow.commit()
    return tender_id


async def _user_prompts(tender_id: uuid.UUID) -> dict[str, str]:
    """Each section's user prompt as the drafting call sent it, keyed by
    section name, from a real draft_proposal_for_tender."""
    client = FakeLLMClient()
    client.set_fallback(
        "proposal_drafting", ProposalSectionAnswer, lambda _prompt: narrative_answer("Text.")
    )
    await proposal_service.draft_proposal_for_tender(client, "fake-model", tender_id)
    prompts: dict[str, str] = {}
    for call in client.calls:
        if call["agent_name"] != "proposal_drafting":
            continue
        name = call["user_prompt"].split("\n", 1)[0].removeprefix("SECTION: ")
        assert name not in prompts, "one call per section"
        prompts[name] = call["user_prompt"]
    return prompts


def _positions(prompt: str, texts: list[str]) -> list[int]:
    return [prompt.index(text) for text in texts]


async def test_the_same_bid_written_in_another_order_gives_the_same_prompt_for_every_section():
    org_id, employees = await _organisation_with_employees()
    as_listed = await _user_prompts(await _bid(org_id, employees, reverse=False))
    reversed_ = await _user_prompts(await _bid(org_id, employees, reverse=True))

    # Every section was drafted, each with its facts, and each prompt is
    # the same byte for byte.
    assert set(as_listed) == {t.name for t in proposal_service.SECTION_TEMPLATES}
    for name, prompt in as_listed.items():
        assert prompt == reversed_[name], name

    # The order is the stable one, not either write order. Requirements in
    # display-code order.
    technical = as_listed["Technical Approach"]
    texts = {code: text for code, _category, text, _fps in _REQUIREMENTS}
    positions = _positions(technical, [texts["TEC-001"], texts["TEC-002"], texts["TEC-003"]])
    assert positions == sorted(positions)
    # Evidence by fingerprint within an entry, and the link two entries share
    # goes with the first entry in display-code order (TEC-001), once.
    assert technical.count(_excerpt("ev-shared")) == 1
    positions = _positions(
        technical,
        [
            texts["TEC-001"],
            _excerpt("ev-shared"),
            _excerpt("ev-t1"),
            texts["TEC-002"],
            texts["TEC-003"],
            _excerpt("ev-t3a"),
            _excerpt("ev-t3b"),
        ],
    )
    assert positions == sorted(positions)
    # Roles by name, and employees by name within a role.
    team = as_listed["Proposed Team"]
    positions = _positions(
        team,
        [
            "Casey Ford, Programme Manager, selected for role: Delivery Manager",
            _excerpt("ev-cf-a"),
            _excerpt("ev-cf-b"),
            "Drew Hale, Delivery Lead, selected for role: Delivery Manager",
            "Avery Lin, Lead Architect, selected for role: Solution Architect",
            "Blake Moss, Principal Architect, selected for role: Solution Architect",
            _excerpt("ev-bm-a"),
            _excerpt("ev-bm-b"),
        ],
    )
    assert positions == sorted(positions)
