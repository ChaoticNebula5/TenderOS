"""PR 58 (B9): the v2 prompt bundle.

v2 changes one prompt, proposal_drafting.md (the section as sentences, each a
claim). The other eleven are copies of v1, byte for byte, so that no other
agent's system prompt, and so no other agent's answer-cache key, changes
(gemini_adapter._cache_key hashes the system prompt). These tests keep the
copies from drifting.

bundle.yaml moved to v2 in the same change (PR 58's build step 3) that made
the drafting call ask for the sentence schema: the v2 drafting prompt
describes sentences, and pairing it with the old content-and-claims schema
would ask the model for one shape and parse another. draft_section's own
guard (ANSWER_SCHEMA_BUNDLES) refuses any other bundle before a call. Since
PR 59 the live bundle is v3 (test_prompt_bundle_v3.py).
"""

from pathlib import Path

import yaml

_REPO_ROOT = Path(__file__).resolve().parents[2]
_VERSIONS = _REPO_ROOT / "prompts" / "versions"
_V1 = _VERSIONS / "v1"
_V2 = _VERSIONS / "v2"
_CHANGED = "proposal_drafting.md"


def _bundle() -> dict:
    with (_REPO_ROOT / "prompts" / "bundle.yaml").open(encoding="utf-8") as f:
        return yaml.safe_load(f)


def _names(folder: Path) -> set[str]:
    return {p.name for p in folder.iterdir() if p.is_file()}


def test_v2_holds_exactly_the_v1_prompt_files() -> None:
    assert _names(_V2) == _names(_V1)


def test_v2_copies_every_v1_prompt_byte_for_byte_except_drafting() -> None:
    unchanged = sorted(_names(_V1) - {_CHANGED})
    assert len(unchanged) == 11
    differing = [
        name for name in unchanged if (_V1 / name).read_bytes() != (_V2 / name).read_bytes()
    ]
    assert differing == []


def test_v2_drafting_prompt_differs_from_v1() -> None:
    v1 = (_V1 / _CHANGED).read_text(encoding="utf-8")
    v2 = (_V2 / _CHANGED).read_text(encoding="utf-8")
    assert v1 != v2
    # The shape the conversion reads (draft_section.section_draft_from_answer)
    # is named in the prompt, and the old free-standing claim text is gone.
    assert "`sentences`" in v2
    assert "`starts_paragraph`" in v2
    assert "`claim_text`" not in v2


def test_every_registered_template_exists_in_v1_and_v2() -> None:
    # PR 59: bundle.yaml also registers v3's two send-back fragments, which
    # exist in v3 only (tests/unit/test_prompt_bundle_v3.py).
    send_back_only = {"reviewer_note.md", "requirement_extraction_missed.md"}
    templates = {entry["template"] for entry in _bundle()["agents"].values()} - send_back_only
    assert len(templates) == 12
    assert templates <= _names(_V1)
    assert templates <= _names(_V2)


# PR 59: the live bundle moved to v3, which keeps v2's twelve files byte for
# byte; test_prompt_bundle_v3.py pins it there. v2 went live with PR 58's
# build step 3, in the same change that made draft_section ask for
# ProposalSectionAnswer.
