"""PR 62 (D6): the v4 prompt bundle.

v4 is v3's fourteen files byte for byte except proposal_drafting.md, which
gains one paragraph after "Never invent": introduce each selected person by
the name in their fact, in one sentence for each role they are selected
for (each citing that role's fact), with only their title and that role, in
one of three phrasings the team check accepts (domain/team_claims.py). So every agent's system prompt but
drafting's is the same under v3 and v4, and only proposal_drafting's
answer-cache keys change (agents/llm/gemini_adapter.py hashes the system
prompt). Pinned here, with the live bundle and draft_section's guard.
"""

import hashlib
from pathlib import Path

import pytest
import yaml
from tenderos_backend.agents.prompts import loader
from tenderos_backend.agents.proposal.draft_section import ANSWER_SCHEMA_BUNDLES

_REPO_ROOT = Path(__file__).resolve().parents[2]
_V3 = _REPO_ROOT / "prompts" / "versions" / "v3"
_V4 = _REPO_ROOT / "prompts" / "versions" / "v4"
_CHANGED = "proposal_drafting.md"
_RULE_START = "**Introduce each selected person by name, in one sentence for each role.**"


def _bundle() -> dict:
    with (_REPO_ROOT / "prompts" / "bundle.yaml").open(encoding="utf-8") as f:
        return yaml.safe_load(f)


def _names(folder: Path) -> set[str]:
    return {p.name for p in folder.iterdir() if p.is_file()}


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@pytest.fixture
def bundle_as(monkeypatch):
    """Load prompts through the real loader with bundle.yaml's version
    replaced."""
    live = _bundle()

    def use(version: str) -> None:
        loader.load_prompt.cache_clear()
        monkeypatch.setattr(loader, "load_bundle", lambda: {**live, "bundle_version": version})

    yield use
    loader.load_prompt.cache_clear()


def test_v4_holds_v3s_files() -> None:
    assert _names(_V4) == _names(_V3)


def test_v4_copies_every_v3_prompt_but_drafting_byte_for_byte() -> None:
    names = sorted(_names(_V3) - {_CHANGED})
    assert len(names) == 13
    assert {name: _sha((_V4 / name).read_bytes()) for name in names} == {
        name: _sha((_V3 / name).read_bytes()) for name in names
    }


def test_the_drafting_prompt_differs_only_by_the_new_paragraph() -> None:
    v3 = (_V3 / _CHANGED).read_text(encoding="utf-8").split("\n")
    v4 = (_V4 / _CHANGED).read_text(encoding="utf-8").split("\n")
    start = next(i for i, line in enumerate(v4) if line.startswith(_RULE_START))

    # The paragraph and the blank line after it are the only lines added, and
    # they sit right after the "Never invent" paragraph and its blank line.
    assert v4[:start] + v4[start + 2 :] == v3
    assert v4[start - 2].startswith("**Never invent.**")
    assert v4[start + 1] == ""


def test_the_new_paragraph_gives_the_three_phrasings_and_one_person_per_sentence() -> None:
    text = (_V4 / _CHANGED).read_text(encoding="utf-8")
    rule = next(line for line in text.split("\n") if line.startswith(_RULE_START))

    for phrasing in (
        '"{name}, {title}, will serve as {role}."',
        '"{name} is proposed as {role}."',
        '"For the role of {role}, we propose {name}."',
    ):
        assert phrasing in rule
    assert "Never put two people in one sentence." in rule
    assert "employee_refs" in rule
    assert chr(0x2014) not in rule  # no em dash


def test_the_new_paragraph_asks_for_one_sentence_for_each_role() -> None:
    """A person selected for several roles has one fact per role, and the team
    check binds only the role right after "as", "for" or "of", so a sentence
    listing several roles cannot ground. The rule follows the prompt's own
    "One assertion per sentence"."""
    text = (_V4 / _CHANGED).read_text(encoding="utf-8")
    rule = next(line for line in text.split("\n") if line.startswith(_RULE_START))

    assert "a person selected for several roles has one fact for each role" in rule
    assert "Write one sentence for each fact" in rule
    assert "give only their title and that one role, and cite that fact in `employee_refs`" in rule
    assert (
        "A person selected for three roles gets three sentences, each citing its own fact, "
        "not one sentence that lists the three roles." in rule
    )
    assert "**One assertion per sentence.**" in text


def test_the_drafting_prompt_is_lf_text_ending_in_a_newline() -> None:
    data = (_V4 / _CHANGED).read_bytes()
    assert b"\r" not in data
    assert data.endswith(b"\n")


def test_the_live_bundle_is_v4_and_drafting_accepts_it() -> None:
    bundle = _bundle()
    assert bundle["bundle_version"] == "v4"
    assert bundle["bundle_version"] in ANSWER_SCHEMA_BUNDLES


def test_every_registered_template_exists_in_v4() -> None:
    templates = {entry["template"] for entry in _bundle()["agents"].values()}
    assert templates == _names(_V4)


@pytest.mark.parametrize("agent", sorted(set(_bundle()["agents"]) - {"proposal_drafting"}))
def test_every_other_system_prompt_is_the_same_under_v3_and_v4(bundle_as, agent) -> None:
    bundle_as("v3")
    under_v3 = loader.load_prompt(agent)
    bundle_as("v4")
    under_v4 = loader.load_prompt(agent)

    assert _sha(under_v4.encode("utf-8")) == _sha(under_v3.encode("utf-8"))


def test_the_drafting_system_prompt_changes_under_v4(bundle_as) -> None:
    bundle_as("v3")
    under_v3 = loader.load_prompt("proposal_drafting")
    bundle_as("v4")
    under_v4 = loader.load_prompt("proposal_drafting")

    assert under_v4 != under_v3
    assert _RULE_START in under_v4
