"""domain/team_claims.py (PR 62, D2): whether a sentence about a person says
only what their record and selection hold.

The cases are the plan's table: the sentences from the review, the role
phrase, the tokenizer (casefolding, both apostrophes, a Devanagari name with
vowel signs, an NFD name against its NFC record), numbers, missing titles
and names, two people, the full-name scan, every joining word and one word
that asserts, and evidence excerpts. Pure: no database.
"""

import re
import unicodedata
import uuid

import pytest
from tenderos_backend.domain.team_claims import (
    JOINING_WORDS,
    REASON_NOT_ON_BID,
    REASON_NOT_SELECTED,
    TeamPerson,
    check_team_claim,
    sentence_words,
)

ASHA = uuid.UUID(int=1)
RAVI = uuid.UUID(int=2)
NOT_SELECTED = uuid.UUID(int=3)


def _asha(**overrides) -> TeamPerson:
    fields: dict = {
        "knowledge_item_id": ASHA,
        "name": "Asha Rao",
        "title": "Senior Architect",
        "selected_roles": ("Technical Lead",),
        "counts": True,
    }
    fields.update(overrides)
    return TeamPerson(**fields)


def _ravi(**overrides) -> TeamPerson:
    fields: dict = {
        "knowledge_item_id": RAVI,
        "name": "Ravi Kumar",
        "title": "Business Analyst",
        "selected_roles": ("Project Manager",),
        "counts": True,
    }
    fields.update(overrides)
    return TeamPerson(**fields)


def _bid(*people: TeamPerson) -> dict[uuid.UUID, TeamPerson]:
    return {person.knowledge_item_id: person for person in people}


def _check(text: str, cited=(ASHA,), people=None, excerpts=()):
    return check_team_claim(
        text,
        cited=list(cited),
        people_on_bid=people if people is not None else _bid(_asha(), _ravi()),
        evidence_excerpts=list(excerpts),
    )


# ---------------------------------------------------------------- the review


def test_name_title_and_role_after_serve_as_is_backed():
    check = _check("Asha Rao, Senior Architect, will serve as Technical Lead.")

    assert check.record_checked
    assert check.failing_people == ()
    assert check.unbacked_words == ()


def test_will_lead_as_fails_on_the_verb_lead():
    # The review's own first example, accepted as failing: "lead" as a verb
    # is not the role phrase, which comes after "as".
    check = _check("Asha Rao, Senior Architect, will lead as Technical Lead.")

    assert check.unbacked_words == ("lead",)


def test_a_claim_beyond_the_record_names_the_words_nothing_backs():
    check = _check("Asha has delivered 20 SSO projects.")

    assert check.unbacked_words == ("delivered", "20", "sso", "projects")


# ---------------------------------------------------------------- role phrase


@pytest.mark.parametrize(
    "text",
    [
        "Asha Rao is proposed as Technical Lead.",
        "Asha Rao will serve as the Technical Lead.",
        "Asha Rao will serve as our Technical Lead.",
        "Asha Rao is proposed for the role of Technical Lead.",
        "For the Technical Lead role, we propose Asha Rao.",
        "Asha Rao will serve as a Technical Lead.",
        "Asha Rao will serve as an Technical Lead.",
    ],
)
def test_the_whole_role_name_after_as_for_or_of_is_backed(text):
    assert _check(text).unbacked_words == ()


def test_a_role_s_qualification_word_does_not_describe_the_person():
    asha = _asha(selected_roles=("Certified Network Engineer",))

    check = _check("Asha Rao is a certified network engineer.", people=_bid(asha))

    assert check.unbacked_words == ("certified", "network", "engineer")


def test_the_same_role_after_as_is_backed():
    asha = _asha(selected_roles=("Certified Network Engineer",))

    check = _check("Asha Rao will serve as Certified Network Engineer.", people=_bid(asha))

    assert check.unbacked_words == ()


def test_part_of_a_role_name_is_not_the_role():
    check = _check("Asha Rao will serve as Technical.")

    assert check.unbacked_words == ("technical",)


def test_role_words_out_of_order_are_not_the_role():
    check = _check("Asha Rao will serve as Lead Technical.")

    assert check.unbacked_words == ("lead", "technical")


def test_a_role_the_person_is_not_selected_for_is_not_backed():
    check = _check("Asha Rao will serve as Project Manager.")

    assert check.unbacked_words == ("project", "manager")


# ---------------------------------------------------------------- tokenizer


def test_casefolding_and_punctuation():
    assert sentence_words("ASHA RAO, Senior-Architect!") == ["asha", "rao", "senior", "architect"]
    assert _check("ASHA RAO WILL SERVE AS TECHNICAL LEAD").unbacked_words == ()


@pytest.mark.parametrize("apostrophe", ["'", "’"])
def test_a_possessive_after_either_apostrophe_is_dropped(apostrophe):
    assert sentence_words(f"Rao{apostrophe}s role") == ["rao", "role"]
    check = _check(f"Asha Rao{apostrophe}s role is Technical Lead.")
    # "is" is a joining word, but the role after "is" is not a role phrase.
    assert check.unbacked_words == ("technical", "lead")
    in_role_phrase = _check(f"Asha Rao{apostrophe}s role: for the role of Technical Lead.")
    assert in_role_phrase.unbacked_words == ()


def test_an_apostrophe_inside_a_name_separates_but_matches_itself():
    person = _asha(name="Siobhan O'Brien")

    assert sentence_words("O’Brien") == ["o", "brien"]
    check = _check("Siobhan O'Brien will serve as Technical Lead.", people=_bid(person))
    assert check.unbacked_words == ()


def test_a_devanagari_name_with_vowel_signs_is_one_word():
    # अनुराग holds two vowel signs (U+0941 Mn, U+093E Mc). \w splits it,
    # which is why the tokenizer reads Unicode categories instead.
    name = "अनुराग शर्मा"
    assert re.findall(r"\w+", "अनुराग") == ["अन", "र", "ग"]
    assert sentence_words(name) == ["अनुराग", "शर्मा"]

    person = _asha(name=name)
    check = _check(f"{name} will serve as Technical Lead.", people=_bid(person))
    assert check.unbacked_words == ()
    assert _check("अनुराग will serve as Technical Lead.", cited=(), people=_bid(person)).people == ()


def test_an_nfd_accented_name_matches_its_nfc_record():
    record = unicodedata.normalize("NFC", "José Núñez")
    written = unicodedata.normalize("NFD", "José Núñez")
    assert record != written
    assert sentence_words(written) == ["josé", "núñez"]

    person = _asha(name=record)
    check = _check(f"{written} will serve as Technical Lead.", cited=(), people=_bid(person))
    assert check.people == (ASHA,)
    assert check.unbacked_words == ()


# ---------------------------------------------------------------- numbers, gaps


def test_a_number_in_the_title_is_backed_and_one_not_in_it_is_not():
    people = _bid(_asha(title="Level 3 Engineer"))

    same = _check("Asha Rao, Level 3 Engineer, will serve as Technical Lead.", people=people)
    other = _check("Asha Rao, Level 4 Engineer, will serve as Technical Lead.", people=people)
    assert same.unbacked_words == ()
    assert other.unbacked_words == ("4",)


def test_a_person_with_no_title_is_backed_by_name_and_role():
    people = _bid(_asha(title=None))

    plain = _check("Asha Rao will serve as Technical Lead.", people=people)
    titled = _check("Asha Rao, Senior Architect, will serve as Technical Lead.", people=people)
    assert plain.unbacked_words == ()
    assert titled.unbacked_words == ("senior", "architect")


def test_a_person_with_no_usable_name_is_never_found_by_name_but_can_be_cited():
    people = _bid(_asha(name="   "))

    scanned = _check("Senior Architect will serve as Technical Lead.", cited=(), people=people)
    assert scanned.people == ()
    cited = _check("Our Senior Architect will serve as Technical Lead.", people=people)
    assert cited.people == (ASHA,)
    assert cited.unbacked_words == ()


def test_a_cited_person_not_named_is_checked_by_their_record():
    check = _check("Our Senior Architect will serve as Technical Lead.")

    assert check.people == (ASHA,)
    assert check.unbacked_words == ()


# ---------------------------------------------------------------- people


def test_two_cited_people_are_not_record_checked_even_with_roles_swapped():
    check = _check(
        "Asha will serve as Project Manager, and Ravi as Technical Lead.", cited=(ASHA, RAVI)
    )

    assert check.people == (ASHA, RAVI)
    assert not check.record_checked
    assert check.unbacked_words == ()


def test_a_person_not_selected_fails():
    person = TeamPerson(NOT_SELECTED, "Mira Sen", "Analyst", (), True)

    check = _check("Mira Sen will serve as Analyst.", cited=(NOT_SELECTED,), people=_bid(person))

    assert check.failing_people == ((NOT_SELECTED, REASON_NOT_SELECTED),)


def test_a_person_who_does_not_count_fails_with_the_reason():
    asha = _asha(counts=False, not_counting_reason="withdrawn")

    check = _check("Asha Rao will serve as Technical Lead.", people=_bid(asha))

    assert check.failing_people == ((ASHA, "withdrawn"),)


def test_a_cited_person_not_on_the_bid_fails():
    check = _check("Asha Rao will serve as Technical Lead.", people=_bid(_ravi()))

    assert check.failing_people == ((ASHA, REASON_NOT_ON_BID),)


# ---------------------------------------------------------------- the name scan


def test_a_full_name_in_the_prose_is_checked_as_if_cited():
    check = _check("Asha Rao led the migration.", cited=())

    assert check.people == (ASHA,)
    assert check.named_only == (ASHA,)
    assert check.unbacked_words == ("led", "migration")


def test_the_name_scan_finds_a_person_who_is_not_selected():
    person = TeamPerson(NOT_SELECTED, "Mira Sen", "Analyst", (), True)

    check = _check("Mira Sen will serve as Analyst.", cited=(), people=_bid(_asha(), person))

    assert check.failing_people == ((NOT_SELECTED, REASON_NOT_SELECTED),)


def test_a_name_s_words_apart_or_out_of_order_do_not_match():
    assert _check("Asha and Rao will serve.", cited=()).people == ()
    assert _check("Rao Asha will serve as Technical Lead.", cited=()).people == ()


def test_a_second_person_named_in_the_prose_makes_two():
    check = _check("Asha Rao will serve as Technical Lead with Ravi Kumar.")

    assert check.people == (ASHA, RAVI)
    assert check.named_only == (RAVI,)
    assert not check.record_checked


def test_a_one_word_name_is_not_scanned_but_is_checked_when_cited():
    # "Will" is an ordinary word: scanned, this person would be in every
    # "we will" sentence, failing it as not selected.
    will = TeamPerson(NOT_SELECTED, "Will", "Analyst", (), True)
    people = _bid(_asha(), will)

    scanned = _check("We will deliver the migration on time.", cited=(), people=people)
    assert scanned.people == ()
    cited = _check("Will will serve as Analyst.", cited=(NOT_SELECTED,), people=people)
    assert cited.failing_people == ((NOT_SELECTED, REASON_NOT_SELECTED),)


def test_no_cited_and_no_named_person_means_the_check_does_not_apply():
    check = _check("We will deliver on time.", cited=())

    assert check.people == ()
    assert not check.record_checked


# ---------------------------------------------------------------- vocabulary


def test_every_joining_word_is_backed_and_holds_no_number():
    sentence = "Asha Rao " + " ".join(sorted(JOINING_WORDS))

    assert _check(sentence).unbacked_words == ()
    assert not any(character.isdigit() for word in JOINING_WORDS for character in word)


@pytest.mark.parametrize("word", ["experienced", "certified", "delivered", "leads", "expert"])
def test_a_word_that_asserts_is_not_a_joining_word(word):
    assert _check(f"Asha Rao is {word}.").unbacked_words == (word,)


def test_a_counting_excerpt_s_words_are_backed():
    excerpt = "Led network engineering on three prior telecom migrations."

    check = _check("Asha Rao led three telecom migrations.", excerpts=[excerpt])

    assert check.unbacked_words == ()


def test_without_the_excerpt_the_same_words_are_not_backed():
    # The caller passes only excerpts that count now: a failing excerpt is
    # simply not passed, so its words back nothing.
    check = _check("Asha Rao led three telecom migrations.", excerpts=[])

    assert check.unbacked_words == ("led", "three", "telecom", "migrations")
