"""PR 58: the drafting answer the tests script for a fake client.

From PR 58 the drafting call asks for ProposalSectionAnswer, a list of
sentences, each a claim, and draft_section joins them into the section.
A test that only needs some section drafted scripts one narrative sentence:
the section's content is that sentence, and its one claim is narrative
(is_factual false, so its grounding is not_required). A test that persists
a section directly takes narrative_draft: the real join of narrative
sentences, each claim placed. Not a test module.
"""

from tenderos_backend.agents.proposal.draft_section import section_draft_from_answer
from tenderos_backend.agents.schemas.proposal import (
    ProposalSectionAnswer,
    ProposalSectionDraft,
    ProposalSentenceDraft,
)


def _narrative(text: str) -> ProposalSentenceDraft:
    return ProposalSentenceDraft(
        text=text,
        claim_type="other",
        is_factual=False,
        claim_kind="current",
        requirement_refs=[],
        evidence_refs=[],
        employee_refs=[],
    )


def narrative_answer(text: str) -> ProposalSectionAnswer:
    """A section of one narrative sentence, `text`."""
    return ProposalSectionAnswer(sentences=[_narrative(text)])


def narrative_draft(*texts: str) -> ProposalSectionDraft:
    """The section draft_section would return for these narrative
    sentences: joined with one space, each a claim at its place."""
    return section_draft_from_answer(
        ProposalSectionAnswer(sentences=[_narrative(t) for t in texts])
    )
