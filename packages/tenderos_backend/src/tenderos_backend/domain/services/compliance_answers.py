"""The compliance answers as the responses serve them: each row with what is
said of it beside its own columns.

An answer's row holds the two answers, the person's and TenderOS's. Whether
it needs a person, what it blocks, what it asks the client, who gave it and
which company papers it was written after reading are worked out here, for
one answer or for every answer of a bid, in the same number of statements.

A row and its papers come from one snapshot of the database (answers_now,
answers_of_bid). Read apart, a check that commits in between would pair the
old sentence with the new answer's papers, and a sentence written from the
accounts would be served as if none had been read.
"""

import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from tenderos_backend.db.models.audit import AuditEvent
from tenderos_backend.db.models.compliance import ComplianceEntry
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.compliance_look import (
    ComplianceBlock,
    ComplianceNeedsLook,
    blocks,
    needs_look,
)
from tenderos_backend.domain.services.closed_answers import PaperRead, papers_read
from tenderos_backend.domain.services.compliance_proof import proof_in_effect
from tenderos_backend.domain.services.compliance_service import (
    APPROVAL_ACTIONS,
    COMPLIANCE_APPROVE,
    COMPLIANCE_CONFIRM_MANY,
    COMPLIANCE_OVERRIDE,
    COMPLIANCE_TAKE,
    analysed_current_wording,
)

DecisionKind = Literal["confirmed", "confirmed_with_others", "changed", "took_tenderos_answer"]

# What each stored act is called when it is the last one.
_DECISION_KINDS: dict[str, DecisionKind] = {
    COMPLIANCE_APPROVE: "confirmed",
    COMPLIANCE_CONFIRM_MANY: "confirmed_with_others",
    COMPLIANCE_OVERRIDE: "changed",
    COMPLIANCE_TAKE: "took_tenderos_answer",
}


@dataclass(frozen=True)
class LastDecision:
    """What a person last did to the answer in effect, who and when."""

    what: DecisionKind
    user_id: uuid.UUID
    at: datetime


@dataclass(frozen=True)
class AnswerFacts:
    needs_look: ComplianceNeedsLook | None
    blocks: list[ComplianceBlock]
    # Whether TenderOS's answer is for the words the requirement has now.
    analysis_for_current_wording: bool
    # What TenderOS's latest answer asks the client, whatever its status and
    # whether or not a person has answered since. Null: nothing, or the
    # answer is from before migration 068. Whole: who may read it is
    # closed_answers.as_read's to say.
    question: str | None
    # Null: the answer in effect is TenderOS's and nobody has approved it.
    last_decision: LastDecision | None
    # The company papers it was written after reading, ordinary ones too.
    papers: list[PaperRead]


@dataclass(frozen=True)
class AnswerNow:
    """One answer with its facts, from one snapshot."""

    entry: ComplianceEntry
    facts: AnswerFacts


def _acts_behind(entry: ComplianceEntry) -> tuple[str, ...]:
    """The acts that can have given the answer in effect as it stands now.

    An approval does not outlive its answer: the row of one that TenderOS's
    next answer or a change of the words cleared is still there, and says
    nothing of the answer that stands now. A person's answer stands until
    they answer again, approved or not."""
    if entry.decided_by == "reviewer":
        # Theirs, and confirmed since if it was opened again and kept.
        return (
            (COMPLIANCE_OVERRIDE, COMPLIANCE_APPROVE)
            if entry.human_approved
            else (COMPLIANCE_OVERRIDE,)
        )
    return APPROVAL_ACTIONS if entry.human_approved else ()


def _last_decision(
    entry: ComplianceEntry, acts: dict[tuple[str, uuid.UUID], AuditEvent]
) -> LastDecision | None:
    """The newest of those acts. None when there is none, also for an answer
    approved before its act was recorded."""
    done = [acts[key] for action in _acts_behind(entry) if (key := (action, entry.id)) in acts]
    # id breaks a tie on time, as the read itself does per action.
    newest = max(done, key=lambda act: (act.created_at, act.id), default=None)
    if newest is None or newest.actor_type != "user":
        return None
    return LastDecision(
        what=_DECISION_KINDS[newest.action],
        user_id=uuid.UUID(newest.actor_id),
        at=newest.created_at,
    )


async def answers_of_bid(tender_id: uuid.UUID) -> list[AnswerNow]:
    """Every answer of the bid as it is now."""
    async with UnitOfWork(snapshot=True) as uow:
        entries = await uow.compliance.list_compliance_entries_for_tender(tender_id)
        facts = await facts_for(uow, entries)
    return [AnswerNow(entry, facts[entry.id]) for entry in entries]


async def answers_now(compliance_entry_ids: Collection[uuid.UUID]) -> list[AnswerNow]:
    """These answers of one bid as they are now, in the order asked. One that
    is gone (its requirement was joined into another) is left out."""
    async with UnitOfWork(snapshot=True) as uow:
        found = await uow.compliance.compliance_entries_by_ids(compliance_entry_ids)
        entries = [found[entry_id] for entry_id in compliance_entry_ids if entry_id in found]
        facts = await facts_for(uow, entries)
    return [AnswerNow(entry, facts[entry.id]) for entry in entries]


async def facts_for(
    uow: UnitOfWork, entries: Sequence[ComplianceEntry]
) -> dict[uuid.UUID, AnswerFacts]:
    """The facts of each of these answers of one bid, by its id. `uow` is the
    snapshot the entries were read in.

    Seven statements at most, however many answers: the requirements, the
    proof, its library items, the questions, the acts, the company papers
    read and, when there are any, which of them are cited. An answer whose
    requirement is gone by now (a merge) is one of a requirement that is set
    aside: it needs nobody and blocks nothing."""
    if not entries:
        return {}
    requirements = await uow.requirements.by_ids({e.requirement_id for e in entries})
    proof = await proof_in_effect(uow, [e.id for e in entries])
    papers = await papers_read(uow, [e.id for e in entries])
    questions = await uow.requirements.questions_by_id(
        {e.asked_clarification_id for e in entries if e.asked_clarification_id is not None}
    )
    tender_ids = {requirement.tender_id for requirement in requirements.values()}
    acts: dict[tuple[str, uuid.UUID], AuditEvent] = {}
    for tender_id in tender_ids:
        acts |= await uow.audit.latest_per_target(
            tender_id, _DECISION_KINDS, {e.id for e in entries}
        )
    facts = {}
    for entry in entries:
        requirement = requirements.get(entry.requirement_id)
        asked = entry.asked_clarification_id
        facts[entry.id] = AnswerFacts(
            needs_look=None if requirement is None else needs_look(requirement, entry),
            blocks=[]
            if requirement is None
            else blocks(requirement, entry, has_valid_proof=proof.has_valid(entry.id)),
            analysis_for_current_wording=analysed_current_wording(
                entry, None if requirement is None else requirement.requirement_text
            ),
            question=None if asked is None else questions.get(asked),
            last_decision=_last_decision(entry, acts),
            papers=papers[entry.id],
        )
    return facts
