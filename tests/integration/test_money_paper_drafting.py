"""What a proposal takes from a money paper, and where the paper's words are
once a bid has been through a check, a person's change, a draft and a pack.

Every member reads the proposal, and few of them open the accounts. So
drafting is told that the paper is there and what it is proof of, and never
what it says (proposal_service._money_paper_fact). The model here repeats
every word it is given, so a figure that reached it would be in the
proposal.

The search looks for the figure in every text and JSON column of the
database. HOLDS is the whole list of columns that may have it, written by
hand, each with what keeps it from being read by everybody. A column that
begins to hold a copy fails here until somebody says what closes it. What the
api serves of them, to whom, is tests/route/test_money_paper_text.py.
Every company, paper and figure is made up.
"""

import uuid

import pytest
from company_papers import (
    ACCOUNTS_NAME,
    FIGURE,
    POLICY,
    POLICY_NAME,
    Paper,
    check_reading,
    paper,
)
from compliance_acts import change
from pack_world import build, pack_world
from proof_world import MET, Bid, requirement
from sqlalchemy import text
from tenderos_backend.agents.llm.fake_client import FakeLLMClient
from tenderos_backend.agents.schemas.proposal import ProposalSectionAnswer, ProposalSentenceDraft
from tenderos_backend.db.session import get_session
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import proposal_service

pytestmark = pytest.mark.asyncio

POLICY_WORDS = "We write our work down before we begin it."
# In every place below as it is written, small letters or not.
DIGITS = "31,47,82,906"

HOLDS = {
    # The paper as it was read. Served by kind (DOCUMENT_RULES).
    ("document_chunks", "chunk_text"),
    ("document_chunks", "normalized_text"),
    ("document_chunks", "heading_path"),
    ("document_chunks", "sheet_name"),
    # The piece an answer cites. Served by the kind of its document.
    ("evidence_links", "excerpt"),
    # What was written after reading it. Served by closed_answers.as_read.
    ("compliance_entries", "reasoning_summary"),
    ("compliance_entries", "automated_reasoning_summary"),
    ("clarification_items", "question"),
    # The person's act, as it was. History never selects them.
    ("audit_events", "before"),
    ("audit_events", "after"),
}


def _repeats_all_it_was_given(prompt: str) -> ProposalSectionAnswer:
    """One factual sentence with the whole prompt in it."""
    return ProposalSectionAnswer(
        sentences=[
            ProposalSentenceDraft(
                text=prompt,
                claim_type="experience",
                is_factual=True,
                claim_kind="current",
                requirement_refs=[],
                evidence_refs=["evidence_1"],
                employee_refs=[],
            )
        ]
    )


async def _draft(tender_id: uuid.UUID) -> dict[str, str]:
    """Drafts the proposal with that model. Each section's prompt, by its
    name."""
    client = FakeLLMClient()
    client.set_fallback("proposal_drafting", ProposalSectionAnswer, _repeats_all_it_was_given)
    await proposal_service.draft_proposal_for_tender(client, "made-up-model", tender_id)
    return {
        call["user_prompt"].split("\n", 1)[0].removeprefix("SECTION: "): call["user_prompt"]
        for call in client.calls
        if call["agent_name"] == "proposal_drafting"
    }


async def _accounts(org_id: uuid.UUID) -> Paper:
    return await paper(org_id, heading=f"Note 24: revenue of {FIGURE}", sheet=f"Revenue {FIGURE}")


async def test_drafting_is_told_of_a_money_paper_and_not_what_it_says():
    world = await pack_world()
    bid = Bid(world["org"], world["tender"], world["chunk"])
    accounts = await _accounts(bid.org)
    policy = await paper(bid.org, POLICY, POLICY_NAME, words=POLICY_WORDS)
    entry_id = await check_reading(
        bid, await requirement(bid, "MON-001"), MET, cites=[accounts, policy]
    )
    # Confirmed by a person, or drafting is not offered it.
    await change(entry_id, reason="We have both.")

    prompt = (await _draft(bid.tender))["Compliance and Eligibility"]

    assert FIGURE not in prompt
    assert (
        f"{ACCOUNTS_NAME}. A document of the company's own, on file as proof of the requirement "
        "above. What it says is not given here."
    ) in prompt
    # An ordinary paper is quoted, as every other proof is.
    assert POLICY_WORDS in prompt

    async with UnitOfWork() as uow:
        sections = await uow.proposal.list_proposal_sections_for_tender(bid.tender)
    drafted = " ".join(section.content or "" for section in sections)
    assert ACCOUNTS_NAME in drafted, "the model's words are in the proposal"
    assert DIGITS not in drafted


async def test_the_check_of_a_claims_people_is_given_what_the_model_was():
    """It asks whether a sentence's words are in the proof it cites. A money
    paper's are not to be found there: the model was never given them."""
    world = await pack_world()
    bid = Bid(world["org"], world["tender"], world["chunk"])
    entry_id = await check_reading(
        bid,
        await requirement(bid, "MON-001"),
        MET,
        cites=[
            await _accounts(bid.org),
            await paper(bid.org, POLICY, POLICY_NAME, words=POLICY_WORDS),
        ],
    )

    async with UnitOfWork() as uow:
        links = await uow.compliance.list_evidence_for_compliance_entry(entry_id)
        assert len(links) == 2
        assert await proposal_service._stored_excerpts(uow, links) == [POLICY_WORDS]


async def _columns_holding(words: str) -> set[tuple[str, str]]:
    """Every text and JSON column with these words in some row, whatever the
    table."""
    found: set[tuple[str, str]] = set()
    async with get_session() as session:
        columns = (
            await session.execute(
                text(
                    "SELECT c.table_name, c.column_name FROM information_schema.columns c "
                    "JOIN information_schema.tables t USING (table_schema, table_name) "
                    "WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' "
                    "AND (c.data_type IN ('text', 'character varying', 'json', 'jsonb', 'ARRAY') "
                    "OR c.udt_name = 'tsvector')"
                )
            )
        ).all()
        assert len(columns) > 100, "the walk found the columns"
        for table, column in columns:
            holds = await session.scalar(
                text(
                    f'SELECT EXISTS (SELECT 1 FROM "{table}" '
                    f"WHERE CAST(\"{column}\" AS text) LIKE '%' || :words || '%')"
                ),
                {"words": words},
            )
            if holds:
                found.add((table, column))
    return found


async def test_the_papers_words_are_in_these_columns_and_in_no_other():
    world = await pack_world()
    bid = Bid(world["org"], world["tender"], world["chunk"])
    entry_id = await check_reading(
        bid,
        await requirement(bid, "MON-001"),
        MET,
        cites=[await _accounts(bid.org)],
        says=f"TenderOS: turnover averaged {FIGURE}.",
        asks=f"Is {FIGURE} counted before tax?",
    )
    await change(entry_id, reason=f"The three years add to {FIGURE}.")
    await _draft(bid.tender)
    ended = await build(world)
    assert ended.status == "succeeded", ended.error_code

    assert await _columns_holding(DIGITS) == HOLDS
