"""Where a located claim is after a person edits its section (PR 58, D8.3).

Every claim drafted after PR 58 is one whole sentence of its section, with a
span of code points into the section's text. When a person edits the text,
each located claim either keeps its place (moved if text before it changed)
or is cleared: its place is no longer known, and the claim reads "not
checked since the edit" until the next redraft.

The rule is linear in the length of the text, so it runs on the event loop
under the section's lock at the 20,000 code point cap in a few milliseconds
(the plan's D8.4 measured it). For the old text O and the new text N:

1. P is the length of the longest common prefix, and Q the longest common
   suffix, limited so that P + Q never exceeds either text's length (the
   two never overlap, even when text is inserted into a repeated run).
2. A claim [s, e) with text T has a candidate position in N:
   - if e <= P, it lies in the unchanged start: the candidate is s;
   - else if s >= len(O) - Q, it lies in the unchanged end: the candidate is
     s shifted by the length change;
   - else it lies in or across the changed middle: the candidate is where T
     is in N, but only when T occurs exactly once in O and exactly once in
     N. Two occurrences are ambiguous, and the rule never guesses.
3. The claim keeps the candidate p only if N[p:p+len(T)] == T and the claim
   is bounded in N: the code point before it is the start of the text or
   whitespace, and the one after it is the end of the text or whitespace.
   Every claim is a whole sentence joined by whitespace, so an untouched
   claim is always bounded; an edit that touches its edge ("27001." made
   "270015.") leaves every code point of the claim in place but clears it.
4. Otherwise the claim is cleared.

Pure: no database, no clock. The caller passes the live located claims and
writes back what this returns; claims in any other state are not its
business.
"""

from collections.abc import Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class LocatedClaim:
    """A live located claim as stored: its span and its text."""

    span_start: int
    span_end: int
    claim_text: str


def common_prefix_length(old: str, new: str) -> int:
    """The length of the longest common prefix, by binary search on slice
    equality, so every comparison runs in C."""
    low, high = 0, min(len(old), len(new))
    while low < high:
        middle = (low + high + 1) // 2
        if old[:middle] == new[:middle]:
            low = middle
        else:
            high = middle - 1
    return low


def common_suffix_length(old: str, new: str, limit: int) -> int:
    """The length of the longest common suffix, at most `limit`."""
    low, high = 0, min(limit, len(old), len(new))
    while low < high:
        middle = (low + high + 1) // 2
        if old[len(old) - middle :] == new[len(new) - middle :]:
            low = middle
        else:
            high = middle - 1
    return low


def _occurs_once(text: str, needle: str) -> bool:
    """True when `needle` occurs exactly once in `text`, overlapping
    occurrences counted ("aa" occurs twice in "aaa")."""
    first = text.find(needle)
    return first != -1 and text.find(needle, first + 1) == -1


def _bounded(text: str, start: int, end: int) -> bool:
    before_ok = start == 0 or text[start - 1].isspace()
    after_ok = end == len(text) or text[end].isspace()
    return before_ok and after_ok


def relocate_claims(old: str, new: str, claims: Sequence[LocatedClaim]) -> list[int | None]:
    """For each claim, in order, its new span start in `new`, or None when
    it is cleared. The new span end is the start plus the claim's length."""
    prefix = common_prefix_length(old, new)
    suffix = common_suffix_length(old, new, min(len(old), len(new)) - prefix)
    shift = len(new) - len(old)
    # The once-checks per distinct text, so many claims with one text cost
    # one search, not one each.
    unique: dict[str, int | None] = {}

    result: list[int | None] = []
    for claim in claims:
        text = claim.claim_text
        if claim.span_end <= prefix:
            candidate: int | None = claim.span_start
        elif claim.span_start >= len(old) - suffix:
            candidate = claim.span_start + shift
        else:
            if text not in unique:
                unique[text] = (
                    new.find(text) if _occurs_once(old, text) and _occurs_once(new, text) else None
                )
            candidate = unique[text]
        if (
            candidate is not None
            and candidate >= 0
            and new[candidate : candidate + len(text)] == text
            and _bounded(new, candidate, candidate + len(text))
        ):
            result.append(candidate)
        else:
            result.append(None)
    return result
