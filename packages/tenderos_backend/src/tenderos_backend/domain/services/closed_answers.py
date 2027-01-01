"""What a member may read of a compliance answer, and which answers they may
act on: what was read is closed.

A sentence can only hold what its writer was given. So an answer written
after reading a paper is closed to whoever may not open that paper, cited or
not, and no sentence is searched for figures. The papers were stored with the
answer (compliance_entry_papers); the kind of each is the one it has now, so
a corrected kind closes or opens every answer written from it at once.

Closed is the sentence, a person's own reason (whoever wrote it could read
the papers) and the question for the client. Open to every member: met or not
met, the proof's name, whether it counts, and the names of the papers.

One rule for the reads and for the acts, `closing_papers`: nobody confirms,
takes or changes an answer they cannot read.
"""

import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from typing import Literal

from tenderos_backend.core.document_kinds import TextAccess, opens_to_every_member
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.compliance_look import needs_look

# Which of an entry's two answers a question is about: the one in effect, or
# TenderOS's latest.
AnswersAskedOf = Literal["in_effect", "latest", "both"]


@dataclass(frozen=True)
class PaperRead:
    """A company paper one answer was written after reading, as it is now.

    `in_effect` and `cited`: read for the answer in effect, and among its
    proof. `read_for_latest` and `cited_by_latest`: the same for TenderOS's
    latest answer."""

    document_id: uuid.UUID
    name: str
    kind: str
    in_effect: bool
    read_for_latest: bool
    cited: bool
    cited_by_latest: bool


@dataclass(frozen=True)
class Closed:
    """Which of an entry's two answers are closed to one member."""

    answer: bool
    latest: bool


@dataclass(frozen=True)
class AnswerAsRead:
    """The texts of an answer as one member may read them, and why one is
    missing. A text that is None with its flag False was never written."""

    reasoning_summary: str | None
    automated_reasoning_summary: str | None
    question: str | None
    # The papers read for it that not every member may open, whoever asks.
    money_papers: list[PaperRead]
    answer_closed: bool
    latest_closed: bool
    # There is a question, and it was left out.
    question_closed: bool


async def papers_read(
    uow: UnitOfWork, compliance_entry_ids: Collection[uuid.UUID]
) -> dict[uuid.UUID, list[PaperRead]]:
    """The company papers each of these answers was written after reading, by
    name. One statement however many answers, and one more when any was."""
    rows = await uow.compliance_papers.papers_of(compliance_entry_ids)
    with_papers = [entry_id for entry_id, papers in rows.items() if papers]
    cited = await uow.compliance.list_cited_documents(with_papers) if with_papers else {}
    read: dict[uuid.UUID, list[PaperRead]] = {}
    for entry_id, papers in rows.items():
        read[entry_id] = []
        for paper in papers:
            place = cited.get((entry_id, paper.document_id))
            read[entry_id].append(
                PaperRead(
                    document_id=paper.document_id,
                    name=paper.name,
                    kind=paper.kind,
                    in_effect=paper.in_effect,
                    read_for_latest=paper.read_for_latest,
                    cited=place is not None and place.in_effect,
                    cited_by_latest=place is not None and place.by_latest,
                )
            )
    return read


def may_open(paper: PaperRead, access: TextAccess) -> bool:
    """Whether this member reads the paper as written. A kind they would get
    with something hidden is not one of those: nothing hides it in a
    sentence."""
    return access.rule_for(paper.kind, synthetic=False, on_bid=False)[0] == "full"


def closing_papers(
    papers: Sequence[PaperRead], access: TextAccess, *, answers: AnswersAskedOf
) -> list[PaperRead]:
    """The papers that close the answer in effect, TenderOS's latest, or
    either of them to this member."""
    return [
        paper
        for paper in papers
        if (
            (answers != "latest" and paper.in_effect)
            or (answers != "in_effect" and paper.read_for_latest)
        )
        and not may_open(paper, access)
    ]


def closed_to(papers: Sequence[PaperRead], access: TextAccess) -> Closed:
    """Which of the two answers this member may not read."""
    return Closed(
        answer=bool(closing_papers(papers, access, answers="in_effect")),
        latest=bool(closing_papers(papers, access, answers="latest")),
    )


async def closed_that_need_a_person(
    uow: UnitOfWork, tender_ids: Collection[uuid.UUID], *, access: TextAccess
) -> dict[uuid.UUID, int]:
    """How many of each bid's answers need a person (compliance_look) and
    are closed to this member, in either of the two answers, since choosing
    between them takes both. What the list of answers says one by one, for
    the reads that say it in a number. One statement however many bids.

    It is this member's own, and only as they are now. So it is served beside
    what is true at the moment and never stored: not in the counts of a
    review, which everybody is shown, and not in a decision's answer, which
    can be given again to the same person in another role."""
    counts = dict.fromkeys(tender_ids, 0)
    if not counts:
        return counts
    for requirement, entry in await uow.compliance_papers.answers_closed_by_a_paper(
        list(counts), open_kinds=access.full
    ):
        if needs_look(requirement, entry) is not None:
            counts[requirement.tender_id] += 1
    return counts


def as_read(
    entry: ComplianceEntry,
    papers: Sequence[PaperRead],
    question: str | None,
    *,
    access: TextAccess,
) -> AnswerAsRead:
    """The entry's texts for this member. The one place that takes them off
    the row to be served (tests/unit/test_closed_answer_readers.py). The
    question is TenderOS's latest answer's, so it closes with that one."""
    closed = closed_to(papers, access)
    return AnswerAsRead(
        reasoning_summary=None if closed.answer else entry.reasoning_summary,
        automated_reasoning_summary=(None if closed.latest else entry.automated_reasoning_summary),
        question=None if closed.latest else question,
        money_papers=[paper for paper in papers if not opens_to_every_member(paper.kind)],
        answer_closed=closed.answer,
        latest_closed=closed.latest,
        question_closed=closed.latest and question is not None,
    )
