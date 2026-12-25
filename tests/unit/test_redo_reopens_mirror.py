"""The web's copy of the sign-off redo tables is the api's.

When the sign-off sends a bid back to an earlier step, only some of the
reviews after that step open again (orchestration.gates.REDO_REOPENS and
REDO_ALWAYS_REOPENS). The Bid page says which steps stand and which are open
again, so it keeps a copy of the two tables in
apps/web/src/bid/redoReopens.ts. A copy can fall behind: this test reads the
lines between that file's two markers and fails when they differ from the
api's tables, in either direction, so a change on one side without the other
fails CI's test job. It reads the file as text, the way
test_every_gate_has_a_screen.py reads gateScreens.ts; the file says so and
keeps one step to a line.
"""

import re
from pathlib import Path

from tenderos_backend.orchestration.gates import (
    GATE_TYPES,
    REDO_ALWAYS_REOPENS,
    REDO_REOPENS,
)

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
MIRROR = REPO_ROOT / "apps" / "web" / "src" / "bid" / "redoReopens.ts"
BEGIN = "// redo-reopens:begin"
END = "// redo-reopens:end"


def _block() -> str:
    text = MIRROR.read_text(encoding="utf-8")
    assert text.count(BEGIN) == 1 and text.count(END) == 1, (
        f"{MIRROR.name} must hold exactly one '{BEGIN}' and one '{END}' line"
    )
    return text.split(BEGIN, 1)[1].split(END, 1)[0]


def _names(listed: str) -> tuple[str, ...]:
    """The quoted names of one TypeScript array literal's inside, in order."""
    return tuple(re.findall(r'"([a-z_]+)"', listed))


def _mirrored_reopens() -> dict[str, tuple[str, ...]]:
    rows = re.findall(r"^  ([a-z_]+): \[([^\]]*)\],$", _block(), flags=re.MULTILINE)
    steps = [step for step, _ in rows]
    assert len(steps) == len(set(steps)), f"a step is listed twice in {MIRROR.name}: {steps}"
    return {step: _names(listed) for step, listed in rows}


def _mirrored_always() -> tuple[str, ...]:
    found = re.findall(
        r"^export const REDO_ALWAYS_REOPENS\b[^=]*= \[([^\]]*)\];$",
        _block(),
        flags=re.MULTILINE,
    )
    assert len(found) == 1, (
        f"{MIRROR.name} must define REDO_ALWAYS_REOPENS once, on one line, between its markers"
    )
    return _names(found[0])


def test_the_web_copy_opens_the_same_reviews_again_for_each_step():
    mirrored = _mirrored_reopens()

    assert set(mirrored) == set(REDO_REOPENS), (
        f"steps the api has and {MIRROR.name} does not: "
        f"{sorted(set(REDO_REOPENS) - set(mirrored))}; "
        f"steps only {MIRROR.name} has: {sorted(set(mirrored) - set(REDO_REOPENS))}"
    )
    for step, reopened in REDO_REOPENS.items():
        assert set(mirrored[step]) == set(reopened), (
            f"a sign-off sent back to '{step}' opens {sorted(reopened)} again in the api, "
            f"and {sorted(mirrored[step])} in {MIRROR.name}"
        )
        assert len(mirrored[step]) == len(set(mirrored[step])), (
            f"'{step}' lists a review twice in {MIRROR.name}: {mirrored[step]}"
        )


def test_the_web_copy_always_opens_the_same_reviews_again():
    always = _mirrored_always()

    assert set(always) == set(REDO_ALWAYS_REOPENS), (
        f"the api always opens {sorted(REDO_ALWAYS_REOPENS)} again, "
        f"and {MIRROR.name} says {sorted(always)}"
    )
    assert len(always) == len(set(always))


def test_the_web_copy_names_only_real_reviews():
    named = {name for listed in _mirrored_reopens().values() for name in listed}
    named |= set(_mirrored_always())

    assert named <= set(GATE_TYPES), (
        f"{MIRROR.name} names reviews the api does not have: {sorted(named - set(GATE_TYPES))}"
    )
