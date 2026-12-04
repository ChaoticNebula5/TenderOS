"""PR 53 (decision 0149): core/contact_masking.py, the text function that
hides contact details in a resume's text for a role without
view_personal_details.

The two lists are the ones the pattern was measured with before it was
built: every way of writing an Indian phone number it must find, and the
look-alikes resume text is full of that it must leave (year ranges, dates,
amounts, codes). Over the 2,498 resume chunks of the development data it
finds nothing, and those chunks hold no contact line.

A stored email is hidden as written, whatever the case, even where the
pattern would not call it an address. A stored professional location is not
hidden at all (user, 2026-12-04): it is a city, and experience is full of
cities.
"""

import re

import pytest
from tenderos_backend.core.contact_masking import MARKER, mask_contact_details

MUST_FIND = [
    "+91 98765 43210",
    "+91-9876543210",
    "+919876543210",
    "(+91) 98765 43210",
    "+91 (0) 98765 43210",
    "91 98765 43210",
    "919876543210",
    "09876543210",
    "9876543210",
    "98765 43210",
    "98765-43210",
    "987 654 3210",
    "987-654-3210",
    "9876 543 210",
    "022-2345 6789",
    "022 23456789",
    "(022) 2345 6789",
    "(022) 23456789",
    "(22) 2345 6789",
    "+91 22 2345 6789",
    "+91-22-23456789",
    "+91 (22) 2345 6789",
    "080-23456789",
    "0124-4567890",
    "0124 456 7890",
    "(0124) 4567890",
    "+91 124 456 7890",
    "011-23456789",
    "(011) 2345 6789",
    "04842 345678",
    "Mobile: +91 98765 43210.",
    "Ph:9876543210,",
    "Tel (022) 2345 6789;",
]

MUST_NOT_FIND = [
    "2019 - 2023",
    "2019-2023",
    "2015 to 2019",
    "01-04-2019",
    "2019-04-01",
    "01/04/2019 to 31/03/2021",
    "Jan 2019 - Mar 2023",
    "ISO 9001:2015",
    "ISO 27001-2013",
    "Rs 9876543210",
    "INR 9876543210",
    "₹9876543210",
    "9876543210.50",
    "1,20,00,000",
    "12,40,000",
    "EMP-000123",
    "REQ-014",
    "45000000",
    "123456789012",
    "22 2345 6789",
    "15 years",
    "2018 2019 2020 2021",
    "NH-48 km 120 to 185",
    "PMP 1234567",
    "400001",
    "Pin 560001",
    "12.9716, 77.5946",
    "2019-20 2020-21",
    "1234 5678 9012",
    "5 5000 5000",
    "K9876543210",
    "98765432101",
]


def test_the_lists_are_the_measured_ones():
    assert (len(MUST_FIND), len(MUST_NOT_FIND)) == (33, 32)


@pytest.mark.parametrize("sample", MUST_FIND)
def test_a_phone_number_is_hidden_however_it_is_written(sample):
    masked, changed = mask_contact_details(sample, [])
    assert changed is True
    assert MARKER in masked
    assert not re.search(r"\d{3}", masked), "part of the number is still readable"


@pytest.mark.parametrize("sample", MUST_NOT_FIND)
def test_a_look_alike_is_left_as_written(sample):
    assert mask_contact_details(sample, []) == (sample, False)


@pytest.mark.parametrize(
    "address",
    ["asha.rao@example.com", "a_b+tag@mail.example.co.in", "ASHA@EXAMPLE.ORG"],
)
def test_an_email_address_is_hidden_by_pattern(address):
    masked, changed = mask_contact_details(f"Reach me at {address} for references.", [])
    assert (masked, changed) == (f"Reach me at {MARKER} for references.", True)


def test_a_stored_email_is_hidden_whatever_the_case():
    text = "Contact: R.Iyer@Example.COM. Led the Pune ring road design."
    masked, changed = mask_contact_details(text, ["r.iyer@example.com"])
    assert (masked, changed) == (f"Contact: {MARKER}. Led the Pune ring road design.", True)


def test_a_stored_email_is_hidden_where_the_pattern_would_not_find_it():
    """The stored value is matched as written, not through the pattern: an
    intranet address with no top-level domain is not an address to the
    pattern, and is still the employee's contact."""
    text = "Internal: R.IYER@corp-intranet (desk 4)."
    assert mask_contact_details(text, []) == (text, False), "the pattern alone leaves it"
    masked, changed = mask_contact_details(text, ["r.iyer@corp-intranet"])
    assert (masked, changed) == (f"Internal: {MARKER} (desk 4).", True)


def test_a_stored_email_the_pattern_also_finds_becomes_one_marker():
    masked, _ = mask_contact_details("asha.rao@example.com", ["asha.rao@example.com"])
    assert masked == MARKER


def test_a_stored_email_inside_a_longer_address_becomes_one_marker():
    """The stored value and the pattern's longer find overlap: one marker,
    and nothing of either left."""
    masked, _ = mask_contact_details("x.asha.rao@example.com.au", ["asha.rao@example.com"])
    assert masked == MARKER


def test_several_details_in_one_text_are_each_hidden():
    text = "Asha Rao, asha.rao@example.com, +91 98765 43210 / (022) 2345 6789, Mumbai."
    masked, changed = mask_contact_details(text, [])
    assert changed is True
    assert masked == f"Asha Rao, {MARKER}, {MARKER} / {MARKER}, Mumbai."


def test_a_blank_stored_value_hides_nothing():
    text = "Twelve years on metro rail projects."
    assert mask_contact_details(text, ["", "   "]) == (text, False)


def test_a_city_is_not_a_contact_detail():
    """The stored location is not passed in and not masked: the same city
    names are project facts in the experience reviewers check."""
    text = "Based in Pune. Site engineer, Pune ring road, 2019 - 2023; Mumbai Metro Line 3."
    assert mask_contact_details(text, ["asha.rao@example.com"]) == (text, False)


def test_experience_around_a_contact_line_is_untouched():
    text = (
        "Project manager, NH-48 widening (km 120 to 185), 2015 to 2019. "
        "Mobile 98765-43210. ISO 9001:2015 lead auditor, Rs 12,40,000 budget."
    )
    masked, changed = mask_contact_details(text, [])
    assert changed is True
    assert masked == (
        "Project manager, NH-48 widening (km 120 to 185), 2015 to 2019. "
        f"Mobile {MARKER}. ISO 9001:2015 lead auditor, Rs 12,40,000 budget."
    )
