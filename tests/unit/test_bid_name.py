"""core/bid_name.py: a bid's name is trimmed, 1 to 300 characters, no control
character; a client's name is the same, and blank is no client. Every name
here is made up."""

import pytest
from tenderos_backend.core.bid_name import (
    MAX_BID_NAME_LENGTH,
    InvalidBidNameError,
    normalize_bid_name,
    normalize_client_name,
)

BOTH = pytest.mark.parametrize(
    "normalize", [normalize_bid_name, normalize_client_name], ids=["bid", "client"]
)


@BOTH
@pytest.mark.parametrize(
    ("typed", "kept"),
    [
        ("Port operations platform", "Port operations platform"),
        ("  Port operations platform \n", "Port operations platform"),
        ("बंदरगाह संचालन", "बंदरगाह संचालन"),
        ("x" * MAX_BID_NAME_LENGTH, "x" * 300),
        (" " + "x" * MAX_BID_NAME_LENGTH + " ", "x" * 300),
        # One character each, though two of UTF-16's units.
        ("\U0001f6a2" * 300, "\U0001f6a2" * 300),
    ],
    ids=["plain", "trimmed", "Devanagari", "300", "300 after trimming", "300 ships"],
)
def test_a_name_inside_the_rule_is_kept(normalize, typed: str, kept: str):
    assert normalize(typed) == kept


@pytest.mark.parametrize("name", ["", "   ", "\n\t "])
def test_a_blank_name_is_refused_and_a_blank_client_is_no_client(name: str):
    with pytest.raises(InvalidBidNameError, match="blank"):
        normalize_bid_name(name)
    assert normalize_client_name(name) is None


def test_no_client_is_no_client():
    assert normalize_client_name(None) is None


@pytest.mark.parametrize(
    ("normalize", "sentence"),
    [
        (normalize_bid_name, "A bid's name can be up to 300 characters."),
        (normalize_client_name, "A client's name can be up to 300 characters."),
    ],
    ids=["bid", "client"],
)
def test_a_name_over_300_characters_is_refused_in_the_sentence_the_web_says(normalize, sentence):
    with pytest.raises(InvalidBidNameError) as refused:
        normalize("x" * (MAX_BID_NAME_LENGTH + 1))
    assert str(refused.value) == sentence


@BOTH
@pytest.mark.parametrize("name", ["Port\toperations", "Port\noperations", "Port\u2028operations"])
def test_a_control_character_inside_the_name_is_refused(normalize, name: str):
    with pytest.raises(InvalidBidNameError, match="control character"):
        normalize(name)
