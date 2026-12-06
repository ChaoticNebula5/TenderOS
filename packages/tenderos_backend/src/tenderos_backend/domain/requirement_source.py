"""A requirement's source mark: why it is set, and when it stays (PR 57).

A requirement is read from a place in a document: its primary source. When
that source is in a state a person has not looked at, the requirement is
marked (requirements.source_marked_at and source_mark_reason), readiness
holds the bid, and a person confirms, edits or sets the requirement aside.

The reasons are states of the source, true or false now. None of them
names what somebody did: migration 059 marked requirements whose document
nobody had touched, and a sentence built on an event's name would be false
of them. What a person did to a document is in the bid's history.

One requirement can have more than one cause at once (its text gone from
the file, and its document given a kind that is not read). It has one mark.
`settle` is the whole rule for what an automatic writer may do to it:

- no automatic writer clears a mark because of its own event. It asks what
  holds now, and the mark stays while any cause holds;
- a requirement that is not marked is marked only when a cause begins, so
  a requirement a person has confirmed is not marked again by a writer
  that merely passed by;
- only a person's confirm, edit or set aside clears a mark whatever holds
  (requirement_service.patch_requirement, which does not call this).

Every automatic writer goes through requirement_service.settle_source_marks,
the one caller of `settle` (tests/unit/test_source_mark_writers.py).

Pure: no database, no clock. The caller reads the source's state and
writes the answer.
"""

from tenderos_backend.core.document_kinds import REQUIREMENT_SOURCES

# The source's document has a newer version.
REPLACED = "replaced"
# The source's document is of a kind requirement extraction does not read,
# whether a person set that kind or it was guessed from the file name.
NOT_A_SOURCE = "not_a_source"
# The file, as it now reads, no longer holds the source's text.
TEXT_GONE = "text_gone"

# Widest first: a replaced document covers every requirement on it, and so
# does its kind; missing text covers one. When a mark's own cause has ended
# and others hold, the mark takes the first of them here, so readiness's one
# blocker per document names the cause that explains the most.
#
# The schema stores only the reasons it can read from the source
# (db/models/requirement.SOURCE_MARK_REASONS): not_a_source since migration
# 059. The other two become readable, and storable, with the columns that
# say a document is superseded and a chunk retired.
SOURCE_MARK_REASONS: tuple[str, ...] = (REPLACED, NOT_A_SOURCE, TEXT_GONE)


def causes_holding(doc_type: str, *, superseded: bool, retired: bool) -> tuple[str, ...]:
    """The reasons true of a source now, in SOURCE_MARK_REASONS' order.

    `doc_type` is the kind of the document the source is on; `superseded`
    whether that document has a newer version; `retired` whether the
    source's own text is no longer in the file."""
    holding = {
        REPLACED: superseded,
        NOT_A_SOURCE: doc_type not in REQUIREMENT_SOURCES,
        TEXT_GONE: retired,
    }
    return tuple(reason for reason in SOURCE_MARK_REASONS if holding[reason])


def settle(stored: str | None, holding: tuple[str, ...], began: str | None) -> str | None:
    """The reason a requirement's mark should hold after an automatic
    writer's event, or None for no mark.

    `stored` is the reason it holds now (None: not marked). `holding` is
    causes_holding() for its source as it is now. `began` is the cause the
    writer's own event started, or None when the event could only have
    ended one (a kind set back, a retired text produced again).
    """
    if stored is not None:
        if stored in holding:
            # Its own cause still holds: left exactly as it is, whatever
            # else began or ended.
            return stored
        # Its own cause has ended. The mark stays under another cause that
        # still holds, and goes only when none does.
        return holding[0] if holding else None
    # Not marked: by nobody yet, or cleared by a person. Only a cause that
    # begins marks it.
    if began is not None and began in holding:
        return began
    return None
