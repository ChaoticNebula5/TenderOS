"""Whether a proposal sentence about a person says only what their record and
their selection on the bid hold (PR 62, D2 option C).

A team sentence is checked against stored facts, never accepted on a label:
"Asha Rao, Senior Architect, will serve as Technical Lead" is backed by her
record and her selection, while "Asha has delivered 20 SSO projects", citing
the same person, is not. The rule:

1. **The people.** The employees the claim cites, plus every person on the
   bid whose full name, of two or more words, is in the sentence (the name's
   words, contiguous and in order). A name in the prose counts as a
   citation, whatever the claim cites and whatever its type, so "Asha Rao
   led the migration" citing only a piece of evidence is checked as hers. A
   one-word name is found only by citation (MIN_SCANNED_NAME_WORDS).
2. **Each person must be selected and count now.** Human-selected for one
   of the bid's roles in scope, and counting by core/evidence_validity
   (active, in date, profile verified; an archived person never counts).
3. **One person per record-checked sentence.** With two or more people the
   vocabulary would be a union, so "Asha will serve as Project Manager, and
   Ravi as Technical Lead" would pass with the roles swapped. Such a
   sentence is not checked against the record (record_checked is False) and
   grounds only as any other claim does, on cited evidence that counts.
4. **The words.** With one person, every word of the sentence must be one of:
   - a word of the person's name or current title, anywhere;
   - a word of a role they are selected for, but only inside the whole role
     name, contiguous and in order, immediately after "as", "for" or "of",
     with any run of "the", "our", "a", "an" between. So the role
     "Certified Network Engineer" does not make "Asha Rao is a certified
     network engineer" pass: the role's qualification word would describe
     the person;
   - a word of a cited evidence excerpt that counts now;
   - a joining word (JOINING_WORDS). It holds no word that asserts anything
     and no number, so "20" must come from the record or the evidence.

The tokenizer (sentence_words) is NFKC, then casefold, then maximal runs of
characters whose Unicode category starts with L, M or N, with a possessive
's after ' or ’ dropped. Not the regular expression \\w, which splits
'अनुराग' at its vowel signs (category Mc and Mn) and turns an NFD 'José'
into 'jose'. The same function splits the sentence and every vocabulary
source, so a name is compared with itself in one form.

Pure: no database, no clock. proposal_service reads the people and the
excerpts and passes the TeamCheck into enforce_claim_grounding.
"""

import unicodedata
import uuid
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass

from tenderos_backend.core.evidence_validity import REASON_UNVERIFIED

# Words that join a sentence about a person without asserting anything about
# them. Every one was read for that: no adjective, no verb of achievement or
# skill, no number. A natural phrasing outside the list grades unsupported,
# which is the outcome before PR 62, so a missing word is a false negative,
# never a false grounding. Widened only by a decision, never to pass a case.
JOINING_WORDS: frozenset[str] = frozenset(
    {
        "a",
        "an",
        "and",
        "as",
        "at",
        "be",
        "for",
        "has",
        "have",
        "in",
        "introduce",
        "is",
        "member",
        "members",
        "of",
        "on",
        "our",
        "propose",
        "proposed",
        "role",
        "roles",
        "selected",
        "serve",
        "serves",
        "team",
        "the",
        "this",
        "to",
        "we",
        "will",
    }
)

# A role phrase is the whole role name right after one of these...
ROLE_LEAD_WORDS: frozenset[str] = frozenset({"as", "for", "of"})
# ...with any run of these between.
ROLE_FILLER_WORDS: frozenset[str] = frozenset({"the", "our", "a", "an"})

_APOSTROPHES = frozenset({"'", "’"})

# The full-name scan reads names of at least this many words. A one-word name
# is often an ordinary word ("Will", "Grace", "Mark"): scanned, a person named
# Will would match every "we will" sentence, fail it as not selected and be
# linked to it. A one-word name is found only by citation.
MIN_SCANNED_NAME_WORDS = 2

# Why a person does not back a sentence, beside core/evidence_validity's
# reasons (missing, expired, withdrawn, unverified).
REASON_NOT_ON_BID = "not_on_bid"
REASON_NOT_SELECTED = "not_selected"


def _is_word_character(character: str) -> bool:
    return unicodedata.category(character)[0] in "LMN"


def sentence_words(text: str) -> list[str]:
    """The words of `text`, normalized: NFKC, casefolded, each a maximal run
    of letters, marks and numbers. A possessive 's (after ' or ’, followed by
    a non-word character or the end) is dropped; any other apostrophe only
    separates words."""
    normalized = unicodedata.normalize("NFKC", text).casefold()
    words: list[str] = []
    current: list[str] = []
    index = 0
    length = len(normalized)
    while index < length:
        character = normalized[index]
        if _is_word_character(character):
            current.append(character)
            index += 1
            continue
        if current:
            words.append("".join(current))
            current = []
            if (
                character in _APOSTROPHES
                and index + 1 < length
                and normalized[index + 1] == "s"
                and (index + 2 == length or not _is_word_character(normalized[index + 2]))
            ):
                index += 2
                continue
        index += 1
    if current:
        words.append("".join(current))
    return words


@dataclass(frozen=True)
class TeamPerson:
    """One person on the bid as the check reads them now: anyone with a role
    match on the bid, selected or not, so a name in the prose is found even
    for someone not selected (and then fails)."""

    knowledge_item_id: uuid.UUID
    name: str
    title: str | None
    # The role names they are human-selected for on the bid's roles in scope.
    selected_roles: tuple[str, ...]
    # core/evidence_validity's counts for their knowledge item, and its
    # reason when they do not count.
    counts: bool
    not_counting_reason: str | None = None


@dataclass(frozen=True)
class TeamCheck:
    """The check's result for one claim. `people` is the cited people in
    citation order, then those found only by name in sentence order. No
    people means the check does not apply and the claim grounds as any
    other does."""

    people: tuple[uuid.UUID, ...] = ()
    # The people found by the full-name scan and not cited: the caller links
    # them to the claim, so the graph and the trace see them as cited.
    named_only: tuple[uuid.UUID, ...] = ()
    # Each person who is not on the bid, not selected or does not count now,
    # with the reason.
    failing_people: tuple[tuple[uuid.UUID, str], ...] = ()
    # True when the sentence has exactly one person and its words were
    # checked against their record.
    record_checked: bool = False
    # The sentence's words nothing backed, each once, in sentence order.
    unbacked_words: tuple[str, ...] = ()


NO_PEOPLE = TeamCheck()


def _named_people(words: Sequence[str], people_on_bid: Iterable[TeamPerson]) -> list[uuid.UUID]:
    """The people whose full name is in the words, by where it first starts,
    then by knowledge item id. A name of fewer than MIN_SCANNED_NAME_WORDS
    words matches nothing: such a person is checked only when cited."""
    found: list[tuple[int, str, uuid.UUID]] = []
    for person in people_on_bid:
        name = sentence_words(person.name)
        width = len(name)
        if width < MIN_SCANNED_NAME_WORDS:
            continue
        for start in range(len(words) - width + 1):
            if list(words[start : start + width]) == name:
                found.append((start, str(person.knowledge_item_id), person.knowledge_item_id))
                break
    found.sort()
    return [item_id for _, _, item_id in found]


def _role_phrase_positions(words: Sequence[str], role: Sequence[str]) -> set[int]:
    """The positions of every occurrence of the whole role name that follows
    a lead word, with filler words allowed between."""
    width = len(role)
    positions: set[int] = set()
    if width == 0:
        return positions
    for start in range(len(words) - width + 1):
        if list(words[start : start + width]) != list(role):
            continue
        before = start - 1
        while before >= 0 and words[before] in ROLE_FILLER_WORDS:
            before -= 1
        if before >= 0 and words[before] in ROLE_LEAD_WORDS:
            positions.update(range(start, start + width))
    return positions


def _unbacked_words(
    words: Sequence[str], people: Sequence[TeamPerson], evidence_excerpts: Iterable[str]
) -> tuple[str, ...]:
    anywhere: set[str] = set(JOINING_WORDS)
    for person in people:
        anywhere.update(sentence_words(person.name))
        anywhere.update(sentence_words(person.title or ""))
    for excerpt in evidence_excerpts:
        anywhere.update(sentence_words(excerpt))
    in_role_phrase: set[int] = set()
    for person in people:
        for role in person.selected_roles:
            in_role_phrase |= _role_phrase_positions(words, sentence_words(role))
    unbacked: list[str] = []
    for position, word in enumerate(words):
        if word in anywhere or position in in_role_phrase:
            continue
        if word not in unbacked:
            unbacked.append(word)
    return tuple(unbacked)


def check_team_claim(
    text: str,
    *,
    cited: Sequence[uuid.UUID],
    people_on_bid: Mapping[uuid.UUID, TeamPerson],
    evidence_excerpts: Sequence[str],
) -> TeamCheck:
    """The check for one claim's text. `cited` is the employees the claim
    cites (resolved knowledge item ids), `people_on_bid` everyone with a role
    match on the bid by knowledge item id, and `evidence_excerpts` the
    excerpts of the claim's cited evidence that counts now."""
    words = sentence_words(text)
    cited_once = list(dict.fromkeys(cited))
    named_only = [
        item_id
        for item_id in _named_people(words, people_on_bid.values())
        if item_id not in cited_once
    ]
    people = [*cited_once, *named_only]
    if not people:
        return NO_PEOPLE

    failing: list[tuple[uuid.UUID, str]] = []
    for item_id in people:
        person = people_on_bid.get(item_id)
        if person is None:
            failing.append((item_id, REASON_NOT_ON_BID))
        elif not person.selected_roles:
            failing.append((item_id, REASON_NOT_SELECTED))
        elif not person.counts:
            failing.append((item_id, person.not_counting_reason or REASON_UNVERIFIED))

    if len(people) != 1:
        return TeamCheck(
            people=tuple(people), named_only=tuple(named_only), failing_people=tuple(failing)
        )

    records = [people_on_bid[item_id] for item_id in people if item_id in people_on_bid]
    return TeamCheck(
        people=tuple(people),
        named_only=tuple(named_only),
        failing_people=tuple(failing),
        record_checked=True,
        unbacked_words=_unbacked_words(words, records, evidence_excerpts),
    )
