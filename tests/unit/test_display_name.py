"""core/display_name.py (PR 48, user Q3): trimmed, 1 to 80 characters, no
control character, where a control character is Unicode category Cc plus
U+2028 and U+2029 and nothing wider. Format characters (Cf) stay allowed:
ZWNJ (U+200C) and ZWJ (U+200D) occur inside ordinary names in Devanagari,
Malayalam and other Indian scripts. Every name here is made up."""

import pytest
from tenderos_backend.core.display_name import (
    MAX_DISPLAY_NAME_LENGTH,
    InvalidDisplayNameError,
    normalize_display_name,
)

# Made-up names. The joiner names hold ZWJ and ZWNJ inside words, as written
# in Devanagari and Malayalam text.
_HINDI = "प्रिया शर्मा"
_DEVANAGARI_WITH_JOINERS = "क्\u200dष अ\u200cय"
_MALAYALAM_WITH_ZWJ = "അന\u200dു"


@pytest.mark.parametrize(
    "name",
    [
        "Asha Rao",
        _HINDI,
        _DEVANAGARI_WITH_JOINERS,
        _MALAYALAM_WITH_ZWJ,
        "Zoë O'Brien-Lévesque",
        "x" * MAX_DISPLAY_NAME_LENGTH,
    ],
)
def test_ordinary_names_are_accepted_unchanged(name: str):
    assert normalize_display_name(name) == name


def test_a_name_holding_both_joiners_keeps_them():
    name = "a\u200cb\u200dc"
    assert normalize_display_name(name) == name
    assert "\u200c" in name and "\u200d" in name


def test_surrounding_whitespace_is_trimmed():
    assert normalize_display_name("  Asha Rao \n") == "Asha Rao"


@pytest.mark.parametrize("name", ["", "   ", "\n\t "])
def test_a_blank_name_is_refused(name: str):
    with pytest.raises(InvalidDisplayNameError, match="blank"):
        normalize_display_name(name)


def test_a_name_over_80_characters_is_refused():
    with pytest.raises(InvalidDisplayNameError, match="80"):
        normalize_display_name("x" * (MAX_DISPLAY_NAME_LENGTH + 1))


def test_length_counts_after_trimming():
    assert normalize_display_name(" " + "x" * MAX_DISPLAY_NAME_LENGTH + " ") == "x" * 80


@pytest.mark.parametrize(
    "name",
    [
        "Asha\tRao",  # tab (Cc)
        "Asha\nRao",  # newline (Cc)
        "Asha\u2028Rao",  # LINE SEPARATOR (Zl)
        "Asha\u2029Rao",  # PARAGRAPH SEPARATOR (Zp)
        "Asha\x00Rao",  # NUL (Cc)
        "Asha\x85Rao",  # NEXT LINE, C1 (Cc)
    ],
)
def test_a_control_character_inside_the_name_is_refused(name: str):
    with pytest.raises(InvalidDisplayNameError, match="control character"):
        normalize_display_name(name)
