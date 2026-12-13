"""PR 62 (D1, D2, D6) against real Postgres: the team fact carries the
employee record's name, and a sentence about one person grounds only when
their record and selection on the bid back every word.

- the excerpt with a name, without a title, with no usable name, and with
  whitespace collapsed;
- a team sentence grounded at draft time, with no evidence;
- regrounding after a deselection, an archive, an unverified profile and a
  rename, each to unsupported;
- a stored "Employee 1" sentence staying unsupported, and a role-only
  sentence turning grounded at the next regrounding once its person counts;
- the full-name scan: a named person is checked and linked as if cited, and
  a one-word name ("Will") is not scanned;
- the trace's people.

The rule itself is pinned case by case in tests/unit/test_team_claims.py.
"""

import uuid
from dataclasses import dataclass

import pytest
from all_text import ALL_TEXT
from tenderos_backend.agents.schemas.proposal import ProposalClaimDraft, ProposalSectionDraft
from tenderos_backend.db.models.organization import Organization
from tenderos_backend.db.models.tender import Tender
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import proposal_service

pytestmark = pytest.mark.asyncio


@dataclass(frozen=True)
class Bid:
    org_id: uuid.UUID
    tender_id: uuid.UUID
    item_id: uuid.UUID
    match_id: uuid.UUID


async def _bid(
    *,
    name: str = "Asha Rao",
    title: str | None = "Senior Architect",
    role: str = "Technical Lead",
    verified: bool = True,
) -> Bid:
    """One bid with one role and one selected person."""
    async with get_session() as session:
        org = Organization(name="Team Names Org")
        session.add(org)
        await session.flush()
        tender = Tender(organization_id=org.id, name="Team Names Tender")
        session.add(tender)
        await session.flush()
        await session.commit()
        org_id, tender_id = org.id, tender.id
    async with UnitOfWork() as uow:
        item, _ = await uow.knowledge.create_employee(
            organization_id=org_id,
            name=name,
            content_fingerprint=str(uuid.uuid4()),
            title=name or "Unnamed",
            current_title=title,
        )
        if verified:
            await uow.knowledge.update_employee(item.id, profile_review_status="verified")
        role_row = await uow.talent.create_role_requirement(
            tender_id=tender_id, role_name=role, content_fingerprint=str(uuid.uuid4())
        )
        match = await uow.talent.create_role_match(
            role_requirement_id=role_row.id, employee_knowledge_item_id=item.id
        )
        await uow.talent.update_role_match(match.id, human_selected=True)
        await uow.commit()
    return Bid(org_id, tender_id, item.id, match.id)


async def _team_facts(bid: Bid) -> list[proposal_service.PreparedFact]:
    async with UnitOfWork() as uow:
        return await proposal_service._facts_from_team(uow, bid.tender_id)


async def _evidence(bid: Bid, excerpt: str) -> proposal_service.PreparedFact:
    """An evidence link on the person's own item, offered as evidence_1."""
    async with UnitOfWork() as uow:
        link = await uow.compliance.create_evidence_link(
            tender_id=bid.tender_id,
            source_kind="employee",
            content_fingerprint=str(uuid.uuid4()),
            knowledge_item_id=bid.item_id,
            excerpt=excerpt,
            verified=True,
            validity_status="valid",
        )
        await uow.commit()
    return proposal_service.PreparedFact(
        label="evidence_1", kind="evidence", excerpt=excerpt, evidence_link_id=link.id
    )


async def _draft(
    bid: Bid,
    text: str,
    *,
    employee_refs: tuple[str, ...] = ("employee_1",),
    evidence: proposal_service.PreparedFact | None = None,
    claim_type: str = "team",
    is_factual: bool = True,
):
    prepared = await _team_facts(bid)
    if evidence is not None:
        prepared.append(evidence)
    claim = ProposalClaimDraft(
        claim_text=text,
        claim_type=claim_type,
        is_factual=is_factual,
        employee_refs=list(employee_refs),
        evidence_refs=["evidence_1"] if evidence is not None else [],
    )
    section = await proposal_service.persist_section_and_claims(
        bid.tender_id,
        "Proposed Team",
        ProposalSectionDraft(content=text, claims=[claim]),
        prepared,
        {},
    )
    async with UnitOfWork() as uow:
        (stored,) = await uow.proposal.list_proposal_claims_for_section(section.id)
    return stored


async def _reground(claim_id: uuid.UUID) -> str:
    async with UnitOfWork() as uow:
        result = await proposal_service.reground_claim(uow, claim_id)
        await uow.commit()
    return result.status


# ---------------------------------------------------------------- D1


@pytest.mark.parametrize(
    ("name", "title", "excerpt"),
    [
        ("Asha Rao", "Senior Architect", "Asha Rao, Senior Architect, selected for role: Lead"),
        ("Asha Rao", None, "Asha Rao, selected for role: Lead"),
        ("Asha Rao", "  ", "Asha Rao, selected for role: Lead"),
        ("", "Senior Architect", "Senior Architect, selected for role: Lead"),
        ("   ", None, "Team member, selected for role: Lead"),
        (
            "  Asha \n  Rao ",
            "Senior\tArchitect",
            "Asha Rao, Senior Architect, selected for role: Lead",
        ),
    ],
)
async def test_the_team_fact_carries_the_records_name_first(name, title, excerpt):
    bid = await _bid(name=name, title=title, role="Lead")

    (fact,) = await _team_facts(bid)

    assert (fact.label, fact.kind, fact.excerpt) == ("employee_1", "employee", excerpt)


# ---------------------------------------------------------------- D2


async def test_a_team_sentence_backed_by_the_record_grounds_with_no_evidence():
    bid = await _bid()

    claim = await _draft(bid, "Asha Rao, Senior Architect, will serve as Technical Lead.")

    assert claim.grounding_status == "grounded"
    assert await _reground(claim.id) == "grounded"


async def test_a_sentence_claiming_more_than_the_record_is_unsupported_though_it_cites_evidence():
    bid = await _bid()
    evidence = await _evidence(bid, "Senior Architect, 12 years of experience.")

    claim = await _draft(bid, "Asha has delivered 20 SSO projects.", evidence=evidence)

    assert claim.grounding_status == "unsupported"


async def _deselect(bid: Bid) -> None:
    async with UnitOfWork() as uow:
        await uow.talent.update_role_match(bid.match_id, human_selected=False)
        await uow.commit()


async def _archive(bid: Bid) -> None:
    async with UnitOfWork() as uow:
        await uow.knowledge.update_knowledge_item(bid.item_id, status="archived")
        await uow.commit()


async def _unverify(bid: Bid) -> None:
    async with UnitOfWork() as uow:
        await uow.knowledge.update_employee(bid.item_id, profile_review_status="needs_review")
        await uow.commit()


async def _rename(bid: Bid) -> None:
    async with UnitOfWork() as uow:
        await uow.knowledge.update_employee(bid.item_id, name="Asha Menon")
        await uow.commit()


@pytest.mark.parametrize("change", [_deselect, _archive, _unverify, _rename])
async def test_regrounding_reads_the_person_now(change):
    bid = await _bid()
    claim = await _draft(bid, "Asha Rao, Senior Architect, will serve as Technical Lead.")
    assert claim.grounding_status == "grounded"

    await change(bid)

    assert await _reground(claim.id) == "unsupported"


async def test_a_stored_employee_1_sentence_stays_unsupported():
    bid = await _bid(name="Asha Rao", title="Solution Architect", role="Delivery Lead")

    claim = await _draft(bid, "Employee 1 is a Solution Architect selected for Delivery Lead.")

    assert claim.grounding_status == "unsupported"
    assert await _reground(claim.id) == "unsupported"


async def test_a_role_only_sentence_turns_grounded_once_its_person_counts():
    bid = await _bid(title="Solution Architect", role="Delivery Lead", verified=False)
    claim = await _draft(
        bid, "For the role of Delivery Lead, we have selected our Solution Architect."
    )
    assert claim.grounding_status == "unsupported"

    async with UnitOfWork() as uow:
        await uow.knowledge.update_employee(bid.item_id, profile_review_status="verified")
        await uow.commit()

    assert await _reground(claim.id) == "grounded"


async def test_a_full_name_in_the_prose_is_checked_and_linked_as_if_cited():
    bid = await _bid()
    evidence = await _evidence(bid, "Cloud migration lead.")

    named = await _draft(
        bid, "Asha Rao led the migration.", employee_refs=(), evidence=evidence, claim_type="other"
    )
    # The control, on a bid of its own: the same claim naming nobody keeps
    # the evidence rule.
    control = await _bid()
    unnamed = await _draft(
        control,
        "The team led the migration.",
        employee_refs=(),
        evidence=await _evidence(control, "Cloud migration lead."),
        claim_type="other",
    )

    assert named.grounding_status == "unsupported"
    assert unnamed.grounding_status == "grounded"
    async with UnitOfWork() as uow:
        linked = await uow.proposal.list_employees_for_claim(named.id)
        unlinked = await uow.proposal.list_employees_for_claim(unnamed.id)
    assert [link.employee_knowledge_item_id for link in linked] == [bid.item_id]
    assert unlinked == []


async def test_a_one_word_name_is_not_scanned_so_an_ordinary_will_sentence_grounds():
    """A matched, unselected person named "Will": scanned, they would be in
    "We will deliver ..." and fail it as not selected. A one-word name is
    found only by citation, so the sentence keeps the evidence rule."""
    bid = await _bid(name="Will", title="Analyst", role="Analyst")
    await _deselect(bid)
    evidence = await _evidence(bid, "Delivered the migration on time.")

    claim = await _draft(
        bid,
        "We will deliver the migration on time.",
        employee_refs=(),
        evidence=evidence,
        claim_type="other",
    )

    assert claim.grounding_status == "grounded"
    assert await _reground(claim.id) == "grounded"
    async with UnitOfWork() as uow:
        assert await uow.proposal.list_employees_for_claim(claim.id) == []


# ---------------------------------------------------------------- D6, the trace


async def test_the_trace_names_the_person_and_says_they_count():
    bid = await _bid()
    claim = await _draft(bid, "Asha Rao, Senior Architect, will serve as Technical Lead.")

    trace = await proposal_service.get_proposal_trace(claim.id, access=ALL_TEXT)

    assert trace.grounding_status == "grounded"
    assert trace.record_checked
    assert trace.unbacked_words == []
    assert trace.people == [
        proposal_service.TracePerson(
            knowledge_item_id=bid.item_id,
            name="Asha Rao",
            current_title="Senior Architect",
            selected_roles=["Technical Lead"],
            counts=True,
            reason=None,
            cited=True,
        )
    ]


async def test_the_trace_says_why_a_person_no_longer_counts_and_which_words_fail():
    bid = await _bid()
    claim = await _draft(bid, "Asha Rao will lead as Technical Lead.")
    await _deselect(bid)

    trace = await proposal_service.get_proposal_trace(claim.id, access=ALL_TEXT)

    (person,) = trace.people
    assert (person.counts, person.reason, person.selected_roles) == (False, "not_selected", [])
    # With no role selected, the role's words back nothing either.
    assert trace.unbacked_words == ["lead", "technical"]


async def test_the_trace_of_a_narrative_claim_about_a_person_is_not_record_checked():
    """Grounding checks only a factual claim's words, so the trace of a
    narrative sentence citing a person says not checked, with no unbacked
    words, though the person is listed."""
    bid = await _bid()
    claim = await _draft(bid, "Asha Rao looks forward to the work.", is_factual=False)

    trace = await proposal_service.get_proposal_trace(claim.id, access=ALL_TEXT)

    assert trace.grounding_status == "not_required"
    assert [person.knowledge_item_id for person in trace.people] == [bid.item_id]
    assert (trace.record_checked, trace.unbacked_words) == (False, [])
