"""core/organization_name.py: trimmed, 1 to 80 characters, no control
character. Every name here is made up."""

import pytest
from tenderos_backend.core.organization_name import (
    MAX_ORGANIZATION_NAME_LENGTH,
    InvalidOrganizationNameError,
    normalize_organization_name,
)


@pytest.mark.parametrize(
    ("typed", "kept"),
    [
        ("Konark Infra Systems", "Konark Infra Systems"),
        ("  Konark Infra Systems \n", "Konark Infra Systems"),
        ("कोणार्क इन्फ्रा", "कोणार्क इन्फ्रा"),
        ("x" * MAX_ORGANIZATION_NAME_LENGTH, "x" * 80),
        (" " + "x" * MAX_ORGANIZATION_NAME_LENGTH + " ", "x" * 80),
    ],
    ids=["plain", "trimmed", "Devanagari", "80", "80 after trimming"],
)
def test_a_name_inside_the_rule_is_kept(typed: str, kept: str):
    assert normalize_organization_name(typed) == kept


@pytest.mark.parametrize("name", ["", "   ", "\n\t "])
def test_a_blank_name_is_refused(name: str):
    with pytest.raises(InvalidOrganizationNameError, match="blank"):
        normalize_organization_name(name)


def test_a_name_over_80_characters_is_refused():
    with pytest.raises(InvalidOrganizationNameError, match="80"):
        normalize_organization_name("x" * (MAX_ORGANIZATION_NAME_LENGTH + 1))


@pytest.mark.parametrize("name", ["Konark\tInfra", "Konark\nInfra", "Konark\u2028Infra"])
def test_a_control_character_inside_the_name_is_refused(name: str):
    with pytest.raises(InvalidOrganizationNameError, match="control character"):
        normalize_organization_name(name)
