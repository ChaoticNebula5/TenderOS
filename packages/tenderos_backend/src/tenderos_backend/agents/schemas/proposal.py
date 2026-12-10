from typing import Literal, Self

from pydantic import BaseModel, Field, model_validator

# Matches proposal_claims.claim_type's CHECK constraint (Part C) verbatim.
ClaimType = Literal["capability", "experience", "team", "compliance", "commercial", "other"]
# Matches proposal_claims.claim_kind's CHECK constraint (migration 017)
# verbatim. Orthogonal to is_factual, not a replacement - see that field's
# own comment below and KNOWN_LIMITATIONS.md's [B9/B16] entry.
ClaimKind = Literal["current", "commitment"]


class ProposalClaimDraft(BaseModel):
    """E7's per-claim shape, with the same label deviation B7/B8A already
    established for evidence_refs (ComplianceProposal, CandidateScoring):
    E7's own JSON example shows requirement_ids/evidence_ids/employee_ids as
    literal "uuid" placeholders, but the model is never handed real UUIDs to
    echo back - only the labels draft_section.py assigns to the grounded
    context it builds for this one call. proposal_service.py resolves each
    label back to a real row after parsing, exactly like
    materialize_evidence does for compliance.

    grounding_status is deliberately absent here - E7's contract does not
    ask the model to self-certify groundedness, and doing so would let it
    mark its own claim "grounded" while enforce_claim_grounding is the only
    thing actually allowed to decide that (this schema's is_factual is
    input to that decision, not a substitute for it).
    """

    claim_text: str
    claim_type: ClaimType
    is_factual: bool = True
    # "current" (default) if checkable against something the company
    # already has or has done; "commitment" if checkable only against a
    # promise being made for this specific contract (e.g. "will support
    # SSO"). Independent of is_factual - a commitment claim is still
    # is_factual=true and still goes through enforce_claim_grounding
    # exactly like any other factual claim; this field only changes which
    # bucket a citation-correctness measurement counts it into, not
    # whether it needs evidence or stays visible.
    claim_kind: ClaimKind = "current"
    requirement_refs: list[str] = Field(default_factory=list)
    evidence_refs: list[str] = Field(default_factory=list)
    employee_refs: list[str] = Field(default_factory=list)


class ProposalSectionDraft(BaseModel):
    """One call drafts one section (draft_section.py is called once per
    section template, mirroring propose_compliance's one-call-per-
    requirement shape) - section_name is the call's own input, never
    something the model states or restates, same omission CandidateScoring
    already established for employee_knowledge_item_id.
    """

    content: str
    claims: list[ProposalClaimDraft] = Field(default_factory=list)


class PositionedClaimDraft(ProposalClaimDraft):
    """PR 58 (B9): a claim whose place in its section's content is known,
    because the content was built from it (draft_section.
    section_draft_from_answer joins the answer's sentences and records where
    each one landed).

    span_start and span_end are code points into ProposalSectionDraft.content
    (Python string indices; Postgres's char_length and substring count the
    same way), end exclusive. The validator holds the span to the text's
    length; whether content[start:end] is the text is checked where both are
    at hand, when the claim is persisted.

    A subclass, not two optional fields on ProposalClaimDraft: until the
    drafting call asks for ProposalSectionAnswer (PR 58's build step 3),
    ProposalSectionDraft is still the schema the model fills, and fields
    added to ProposalClaimDraft would be asked of the model. A claim drafted
    without a span (a hand-built draft in a test) stays a plain
    ProposalClaimDraft and is stored with no position.
    """

    span_start: int = Field(ge=0)
    span_end: int

    @model_validator(mode="after")
    def _span_fits_the_text(self) -> Self:
        if not self.claim_text:
            raise ValueError("a positioned claim has text")
        if self.span_end - self.span_start != len(self.claim_text):
            raise ValueError("a positioned claim's span is as long as its text")
        return self


class ProposalSentenceDraft(BaseModel):
    """PR 58 (B9): one sentence of a drafted section, and the claim it is.

    Every sentence carries a claim's fields, all required but
    starts_paragraph: with an optional claim, a factual sentence the model
    left unclassified would never be grounded or checked. A narrative
    sentence is is_factual=false, which enforce_claim_grounding answers with
    "not_required", as for any non-factual claim.

    The field order is the order the model writes them in: the sentence
    first, then what it asserts.
    """

    text: str
    starts_paragraph: bool = False
    claim_type: ClaimType
    is_factual: bool
    claim_kind: ClaimKind
    requirement_refs: list[str]
    evidence_refs: list[str]
    employee_refs: list[str]


class ProposalSectionAnswer(BaseModel):
    """PR 58 (B9): what the drafting call asks the model for (prompt bundle
    v2): the section as an ordered list of sentences. The content is not
    written by the model as a separate string; draft_section.
    section_draft_from_answer joins the sentences into it, so every claim is
    a span of the text the reader reads.
    """

    sentences: list[ProposalSentenceDraft]
