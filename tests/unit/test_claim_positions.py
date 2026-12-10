"""PR 58 (D8.3): the linear rule that keeps or clears a located claim when a
person edits its section. Pure: texts in, positions out.

Each text is built from sentences joined by one space, as drafting joins
them, and each claim is one sentence with its span in the old text. A kept
claim's expected start is read from the new text, so no index is written by
hand.
"""

import time

from tenderos_backend.domain.claim_positions import (
    LocatedClaim,
    common_prefix_length,
    common_suffix_length,
    relocate_claims,
)


def _text_and_claims(sentences: list[str]) -> tuple[str, list[LocatedClaim]]:
    """The joined text, and one claim per sentence at its own position."""
    claims, position = [], 0
    for sentence in sentences:
        claims.append(LocatedClaim(position, position + len(sentence), sentence))
        position += len(sentence) + 1
    return " ".join(sentences), claims


OLD = ["We hold ISO 27001.", "We deliver on time.", "We are certified."]


def test_an_edit_inside_a_claim_clears_it_and_only_it():
    old, claims = _text_and_claims(OLD)
    new = old.replace("deliver", "delivered")

    assert relocate_claims(old, new, claims) == [0, None, new.index("We are certified.")]


def test_an_edit_before_a_claim_shifts_it():
    old, claims = _text_and_claims(OLD)
    new = "Introduction. " + old

    assert relocate_claims(old, new, claims) == [c.span_start + 14 for c in claims]


def test_an_edit_after_a_claim_keeps_it_as_it_was():
    old, claims = _text_and_claims(OLD)
    new = old + " We also train staff."

    assert relocate_claims(old, new, claims) == [c.span_start for c in claims]


def test_an_edit_at_a_claims_edge_clears_it():
    """Every code point of the claim is unchanged, but it is now followed by
    a 5: it is no longer a whole sentence of the text."""
    old, claims = _text_and_claims(OLD)
    new = old.replace("27001. ", "27001.5 ")

    assert relocate_claims(old, new, claims) == [
        None,
        new.index("We deliver on time."),
        new.index("We are certified."),
    ]


def test_a_claim_between_two_separate_edits_is_kept_when_unique():
    old, claims = _text_and_claims(OLD)
    new = old.replace("ISO 27001", "ISO 9001").replace("certified", "accredited")

    assert relocate_claims(old, new, claims) == [None, new.index("We deliver on time."), None]


def test_a_sentence_moved_elsewhere_is_followed():
    old, claims = _text_and_claims(OLD)
    new = " ".join([OLD[1], OLD[2], OLD[0]])

    assert relocate_claims(old, new, claims) == [new.index(s) for s in OLD]


def test_a_sentence_that_occurs_twice_is_cleared_by_an_edit_between_them():
    sentences = ["Intro.", "We comply.", "Middle.", "We comply."]
    old, claims = _text_and_claims(sentences)
    # One claim per text: the repeated sentence is one claim at its first
    # occurrence, as its fingerprint makes it.
    first_comply = claims[1]

    # An edit before it and one between the two: not in the unchanged start
    # or end, and ambiguous, so cleared.
    new = old.replace("Intro.", "Opening.").replace("Middle.", "Centre.")
    assert relocate_claims(old, new, [first_comply]) == [None]

    # An edit that leaves the text once in the new text is still ambiguous:
    # which of the two the claim was is not known from the old text alone,
    # so it is cleared, not placed on the one left.
    new = old.replace("Intro.", "Opening.").replace("Middle. We comply.", "Centre. We conform.")
    assert new.count("We comply.") == 1
    assert relocate_claims(old, new, [first_comply]) == [None]

    # An edit only between them leaves it in the unchanged start: kept.
    new = old.replace("Middle.", "Centre.")
    assert relocate_claims(old, new, [first_comply]) == [first_comply.span_start]


def test_an_unchanged_text_keeps_every_span():
    old, claims = _text_and_claims(OLD)

    assert relocate_claims(old, old, claims) == [c.span_start for c in claims]


def test_a_whitespace_change_at_a_claims_edge_clears_it():
    old, claims = _text_and_claims(OLD)
    new = old.replace("27001. We", "27001.We")

    assert relocate_claims(old, new, claims) == [None, None, new.index("We are certified.")]


def test_a_claim_across_the_changed_middle_is_cleared():
    old, claims = _text_and_claims(OLD)
    new = old.replace("time. We are", "time; we are")

    assert relocate_claims(old, new, claims) == [0, None, None]


def test_prefix_and_suffix_never_overlap_on_a_repeated_run():
    """Text inserted into a repeated run: the old text is both a prefix and
    a suffix of the new one. Unlimited, the suffix would treat the claim
    across the edit point as unchanged and shift it; limited, it is in the
    changed middle, its text occurs twice, and it is cleared."""
    old = "R. S. R. S."
    new = "R. R. S. R. S."
    claim = LocatedClaim(0, 5, "R. S.")

    assert common_prefix_length(old, new) == 3
    assert common_suffix_length(old, new, len(old)) == len(old), "unlimited, they overlap"
    assert common_suffix_length(old, new, len(old) - 3) == len(old) - 3
    assert relocate_claims(old, new, [claim]) == [None]


def test_a_located_claim_outside_the_bmp_is_measured_in_code_points():
    sentences = ["We ship 🚚 daily.", "We deliver on time."]
    old, claims = _text_and_claims(sentences)
    new = "Today. " + old

    assert relocate_claims(old, new, claims) == [7, 7 + len(sentences[0]) + 1]


def test_the_rule_at_the_cap_on_repeated_text_finishes_under_50_ms():
    """A regression bound, far above the 3.5 ms measured (D8.4), so it never
    flakes: single letters and spaces at the 20,000 cap, a claim on every
    letter, the text changed at both ends."""
    letters = ["a"] * 10_000
    old, claims = _text_and_claims(letters)
    new = "b" + old[1:-1] + "b"
    assert len(old) == 19_999

    started = time.perf_counter()
    result = relocate_claims(old, new, claims)
    elapsed = time.perf_counter() - started

    assert len(result) == 10_000
    assert elapsed < 0.05, f"{elapsed * 1000:.1f} ms"
