"""PR 58 (B9): the drafting answer and its conversion.

Under prompt bundle v2 the model returns a section as sentences, each a
claim (ProposalSectionAnswer). draft_section.section_draft_from_answer joins
them into the section's content and places each claim at its sentence, so
content[span_start:span_end] is the claim's text by construction. These
tests pin the join, the normalisation, the unit (code points) and the
schema's required fields. Pure functions: no database, no model.
"""

import uuid
from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError
from tenderos_backend.agents.proposal import draft_section as draft_section_module
from tenderos_backend.agents.proposal.draft_section import (
    ANSWER_SCHEMA_BUNDLES,
    GroundedFactRef,
    PromptBundleMismatchError,
    _format_facts,
    build_user_prompt,
    draft_section,
    normalise_sentence_text,
    section_answer_counts,
    section_draft_from_answer,
)
from tenderos_backend.agents.schemas.proposal import (
    ClaimKind,
    ClaimType,
    PositionedClaimDraft,
    ProposalClaimDraft,
    ProposalSectionAnswer,
    ProposalSentenceDraft,
)


def _sentence(text: str, **fields: object) -> ProposalSentenceDraft:
    values: dict[str, object] = {
        "text": text,
        "claim_type": "other",
        "is_factual": False,
        "claim_kind": "current",
        "requirement_refs": [],
        "evidence_refs": [],
        "employee_refs": [],
    }
    values.update(fields)
    return ProposalSentenceDraft.model_validate(values)


def _answer(*sentences: ProposalSentenceDraft) -> ProposalSectionAnswer:
    return ProposalSectionAnswer(sentences=list(sentences))


def _slices(content: str, claims: list[ProposalClaimDraft]) -> list[str]:
    out = []
    for claim in claims:
        assert isinstance(claim, PositionedClaimDraft)
        out.append(content[claim.span_start : claim.span_end])
    return out


def test_sentences_join_with_one_space_and_each_claim_is_its_slice() -> None:
    draft = section_draft_from_answer(
        _answer(
            _sentence("We have delivered three portals."),
            _sentence(
                "We hold ISO 27001.",
                claim_type="compliance",
                is_factual=True,
                evidence_refs=["evidence_1"],
            ),
            _sentence("Our team will apply industry-standard governance."),
        )
    )
    assert draft.content == (
        "We have delivered three portals. We hold ISO 27001. "
        "Our team will apply industry-standard governance."
    )
    assert _slices(draft.content, draft.claims) == [c.claim_text for c in draft.claims]
    assert [(c.span_start, c.span_end) for c in draft.claims] == [(0, 32), (33, 51), (52, 101)]
    # The claim fields are the sentence's, unchanged.
    second = draft.claims[1]
    assert (second.claim_type, second.is_factual, second.evidence_refs) == (
        "compliance",
        True,
        ["evidence_1"],
    )


def test_a_paragraph_sentence_is_joined_after_a_blank_line() -> None:
    draft = section_draft_from_answer(
        _answer(_sentence("First."), _sentence("Second.", starts_paragraph=True))
    )
    assert draft.content == "First.\n\nSecond."
    assert _slices(draft.content, draft.claims) == ["First.", "Second."]


def test_the_first_sentence_never_starts_with_a_break() -> None:
    draft = section_draft_from_answer(
        _answer(_sentence("Opening.", starts_paragraph=True), _sentence("Next."))
    )
    assert draft.content == "Opening. Next."
    assert draft.claims[0].span_start == 0  # type: ignore[attr-defined]


def test_whitespace_inside_a_sentence_becomes_one_space() -> None:
    assert normalise_sentence_text("  We hold\nISO\t\t27001. ") == "We hold ISO 27001."
    assert normalise_sentence_text("No break space.") == "No break space."
    draft = section_draft_from_answer(_answer(_sentence("Line one\n\nline two.")))
    assert draft.content == "Line one line two."


def test_an_empty_sentence_is_dropped_and_counted() -> None:
    answer = _answer(
        _sentence("Kept."),
        _sentence("   \n "),
        _sentence("Also kept.", starts_paragraph=True),
    )
    draft = section_draft_from_answer(answer)
    assert draft.content == "Kept.\n\nAlso kept."
    assert [c.claim_text for c in draft.claims] == ["Kept.", "Also kept."]
    assert section_answer_counts(answer) == {"sentence_count": 3, "empty_sentences_dropped": 1}


def test_an_answer_of_only_empty_sentences_is_an_empty_section() -> None:
    draft = section_draft_from_answer(_answer(_sentence(" "), _sentence("")))
    assert draft.content == ""
    assert draft.claims == []


def test_zwj_and_zwnj_are_kept() -> None:
    # U+200D and U+200C join or separate letters inside a word in Indian
    # scripts; they are not whitespace and must survive normalisation.
    text = "क्‍ष and क्‌ष are kept."
    draft = section_draft_from_answer(_answer(_sentence(text)))
    assert draft.content == text
    assert _slices(draft.content, draft.claims) == [text]


def test_a_span_is_code_points_with_a_character_outside_the_bmp_before_it() -> None:
    first = "We use \U0001f600 daily."  # 15 code points, 16 UTF-16 units
    draft = section_draft_from_answer(_answer(_sentence(first), _sentence("We hold ISO 27001.")))
    second = draft.claims[1]
    assert isinstance(second, PositionedClaimDraft)
    assert (second.span_start, second.span_end) == (16, 34)
    assert draft.content[16:34] == "We hold ISO 27001."
    # The browser's unit would put the same claim one later.
    assert len(draft.content[:16].encode("utf-16-le")) // 2 == 17


def test_a_positioned_claim_refuses_a_span_of_the_wrong_length() -> None:
    base = {"claim_text": "Four", "claim_type": "other", "is_factual": False}
    PositionedClaimDraft.model_validate({**base, "span_start": 3, "span_end": 7})
    with pytest.raises(ValidationError):
        PositionedClaimDraft.model_validate({**base, "span_start": 3, "span_end": 8})
    with pytest.raises(ValidationError):
        PositionedClaimDraft.model_validate({**base, "span_start": -1, "span_end": 3})
    with pytest.raises(ValidationError):
        PositionedClaimDraft.model_validate(
            {**base, "claim_text": "", "span_start": 0, "span_end": 0}
        )


def test_the_draft_keeps_its_positioned_claims() -> None:
    # ProposalSectionDraft.claims is typed ProposalClaimDraft; the subclass
    # instances must survive its validation with their spans.
    draft = section_draft_from_answer(_answer(_sentence("One."), _sentence("Two.")))
    assert all(isinstance(c, PositionedClaimDraft) for c in draft.claims)


def test_every_sentence_field_but_starts_paragraph_is_required() -> None:
    schema = ProposalSectionAnswer.model_json_schema()
    sentence = schema["$defs"]["ProposalSentenceDraft"]
    assert set(sentence["required"]) == {
        "text",
        "claim_type",
        "is_factual",
        "claim_kind",
        "requirement_refs",
        "evidence_refs",
        "employee_refs",
    }
    assert "starts_paragraph" in sentence["properties"]
    assert schema["required"] == ["sentences"]
    with pytest.raises(ValidationError):
        ProposalSentenceDraft.model_validate({"text": "No classification."})


def test_the_answer_schema_keeps_the_claim_vocabularies() -> None:
    fields = ProposalSentenceDraft.model_fields
    assert fields["claim_type"].annotation is ClaimType
    assert fields["claim_kind"].annotation is ClaimKind


def test_the_user_prompt_is_unchanged_by_the_refactor() -> None:
    facts = [GroundedFactRef(label="requirement_1", kind="requirement", excerpt="Must do X.")]
    assert build_user_prompt("Technical Approach", "Cover the approach.", facts) == (
        "SECTION: Technical Approach\nCover the approach.\n\nAVAILABLE FACTS:\n"
        + _format_facts(facts)
    )
    assert build_user_prompt("Company Overview", "", []) == (
        "SECTION: Company Overview\n\n\nAVAILABLE FACTS:\n"
        "(no approved facts are available to ground this section)"
    )


def test_the_bundle_in_bundle_yaml_is_one_the_answer_schema_was_written_for() -> None:
    bundle_yaml = Path(__file__).resolve().parents[2] / "prompts" / "bundle.yaml"
    with bundle_yaml.open(encoding="utf-8") as f:
        assert yaml.safe_load(f)["bundle_version"] in ANSWER_SCHEMA_BUNDLES


@pytest.mark.asyncio
async def test_draft_section_refuses_a_bundle_its_schema_was_not_written_for(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The refusal comes before anything touches the client: a bare object()
    # would fail with AttributeError, not the mismatch, if the call began.
    monkeypatch.setattr(draft_section_module, "bundle_version", lambda: "v1")
    with pytest.raises(PromptBundleMismatchError, match="'v1'"):
        await draft_section(
            object(),  # type: ignore[arg-type]
            "fake-model",
            "Technical Approach",
            "Cover the approach.",
            [],
            uuid.uuid4(),
        )
