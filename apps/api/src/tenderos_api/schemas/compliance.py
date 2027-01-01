from collections.abc import Mapping
from datetime import datetime
from typing import Annotated, Self
from uuid import UUID

from pydantic import (
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)
from tenderos_backend.agents.schemas.compliance import ComplianceStatus
from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.domain.compliance_look import (
    ComplianceBlock,
    ComplianceNeedsLook,
    LoweredBecause,
)
from tenderos_backend.domain.services.closed_answers import as_read
from tenderos_backend.domain.services.compliance_answers import AnswerNow, DecisionKind
from tenderos_backend.domain.services.compliance_service import LeftOutBecause

from tenderos_api.schemas.sources import EvidenceSourceFields

# The longest reason a person gives for a changed answer, counted without the
# spaces around it. The same as a review's note (gate_service.NOTE_MAX_CHARS).
REASON_MAX_CHARS = 2000
# The most answers one request confirms.
CONFIRM_MAX_ANSWERS = 500


class LastDecisionResponse(BaseModel):
    """What a person last did to the answer in effect: who, and when.
    "confirmed" and "confirmed_with_others" approved it as it stands,
    "changed" gave another answer or reason, "took_tenderos_answer" gave up
    a person's answer for TenderOS's. display_name is null for a person who
    no longer has an account."""

    what: DecisionKind
    user_id: UUID
    display_name: str | None
    at: datetime


class MoneyPaperRead(BaseModel):
    """A company paper that not every member may open, and that one of an
    entry's answers was written after reading. Named to every member,
    whether or not it closes the answer to them: a name is no secret, and a
    bid manager can so be told why an architect did not confirm it. None of
    the paper's own words is here.

    `in_effect`: read for the answer in effect. `read_for_latest`: read for
    TenderOS's latest answer. `cited` and `cited_by_latest`: that answer also
    names it as its proof."""

    model_config = ConfigDict(from_attributes=True)

    document_id: UUID
    name: str
    kind: str
    in_effect: bool
    read_for_latest: bool
    cited: bool
    cited_by_latest: bool


class ComplianceResponse(BaseModel):
    """One answer as this member may read it. An answer written after reading
    a paper they may not open is closed to them, cited or not: its text comes
    back null, the flag says why, and money_papers names the papers
    (domain/services/closed_answers.py)."""

    id: UUID
    requirement_id: UUID
    status: str
    # Null when answer_closed.
    reasoning_summary: str | None
    # Plan item 121: the analysis's own last answer, and whose decision
    # status and reasoning_summary are ('analysis' or 'reviewer'). A
    # reviewer's decision that is not approved was reopened by a changed
    # analysis answer.
    automated_status: str
    # Null when latest_closed.
    automated_reasoning_summary: str | None
    # Migration 068: why automated_status is lower than the model proposed,
    # which automated_reasoning_summary cannot say: that sentence is for the
    # answer it proposed. Null: it was not lowered, or it is from before 068.
    automated_lowered_because: LoweredBecause | None
    # What TenderOS's latest answer asks the client. Served whenever it asks,
    # also after a person answered otherwise. Null: it asks nothing, it is
    # from before 068, or question_closed.
    question: str | None
    # Migration 069: the money papers read for it, the same for every member,
    # and what they close to this one: the answer in effect, TenderOS's
    # latest, and its question. A person who may not read the answer in
    # effect may not confirm it, one who may not read the latest may not take
    # it, and changing an answer needs both (403 ANSWER_RESTRICTED).
    money_papers: list[MoneyPaperRead]
    answer_closed: bool
    latest_closed: bool
    question_closed: bool
    decided_by: str
    confidence: float | None
    human_approved: bool
    # Whether the answer needs a person, and why; null when it does not. The
    # review's counts go by the same rule (domain/compliance_look.py).
    needs_look: ComplianceNeedsLook | None
    # What the answer blocks the sign-off with, by the readiness report's own
    # names; empty when nothing. An answer can need nobody and block.
    blocks: list[ComplianceBlock]
    # Null: the answer in effect is TenderOS's and nobody has approved it.
    last_decision: LastDecisionResponse | None
    # Plan item 127: when the requirement's words changed after this
    # decision was made; null otherwise. Cleared by an approve or override.
    requirement_changed_at: datetime | None
    # PR 56 (D6): whether automated_status is the analysis's answer for the
    # wording the requirement has now, so the screen can say "analysed,
    # approve it" instead of "analyse it again", and offer that answer. False
    # until new words have been analysed, also once a person has answered
    # them. An answer from before the wording was recorded reads true until
    # requirement_changed_at is set.
    analysis_for_current_wording: bool
    last_evaluated_at: datetime
    # Which answer this is: a person's act on it sends this back exactly as
    # it came (ShownAnswer).
    updated_at: datetime

    @classmethod
    def from_answer(
        cls, answer: AnswerNow, names: Mapping[UUID, str], *, access: TextAccess
    ) -> "ComplianceResponse":
        """`names` holds the display name of whoever facts.last_decision
        names, when they still have an account. `access` is what the caller
        may read (redaction.reader_for)."""
        entry, facts = answer.entry, answer.facts
        read = as_read(entry, facts.papers, facts.question, access=access)
        decision = facts.last_decision
        return cls(
            id=entry.id,
            requirement_id=entry.requirement_id,
            status=entry.status,
            reasoning_summary=read.reasoning_summary,
            automated_status=entry.automated_status,
            automated_reasoning_summary=read.automated_reasoning_summary,
            # The two codes the database holds to the same lists.
            automated_lowered_because=entry.automated_lowered_because,  # type: ignore[arg-type]
            question=read.question,
            money_papers=[MoneyPaperRead.model_validate(paper) for paper in read.money_papers],
            answer_closed=read.answer_closed,
            latest_closed=read.latest_closed,
            question_closed=read.question_closed,
            decided_by=entry.decided_by,
            confidence=entry.confidence,
            human_approved=entry.human_approved,
            needs_look=facts.needs_look,
            blocks=facts.blocks,
            last_decision=None
            if decision is None
            else LastDecisionResponse(
                what=decision.what,
                user_id=decision.user_id,
                display_name=names.get(decision.user_id),
                at=decision.at,
            ),
            requirement_changed_at=entry.requirement_changed_at,
            analysis_for_current_wording=facts.analysis_for_current_wording,
            last_evaluated_at=entry.last_evaluated_at,
            updated_at=entry.updated_at,
        )


class ShownAnswer(BaseModel):
    """Every act on an answer names the answer the person saw: its
    updated_at, as their page read it. Another time by now answers 409
    COMPLIANCE_ENTRY_CHANGED and nothing is written.

    It holds microseconds, and the comparison is exact, so a client sends the
    text back as it came and never through a date of its own."""

    updated_at: AwareDatetime


class PatchComplianceRequest(ShownAnswer):
    """G7's PATCH /compliance/{compliance_id} - a human override: another
    status with its reason, or another reason alone. The route sets
    human_approved=True and audits any change (PR 52: an override that
    changes nothing writes no row).

    The reason is trimmed. A blank one, or another status with none, answers
    422 COMPLIANCE_REASON_REQUIRED; neither a reason nor another status, 422
    COMPLIANCE_NOTHING_TO_CHANGE."""

    status: ComplianceStatus | None = None
    reasoning_summary: (
        Annotated[str, StringConstraints(strip_whitespace=True, max_length=REASON_MAX_CHARS)] | None
    ) = None


class ApproveComplianceRequest(ShownAnswer):
    """G7's POST /compliance/{compliance_id}/approve: the answer as it is."""


class TakeTenderosAnswerRequest(ShownAnswer):
    """POST /compliance/{compliance_id}/take-tenderos-answer: TenderOS's
    answer in place of the person's. The one time names both: a check moves
    it too."""


class ConfirmComplianceItem(ShownAnswer):
    id: UUID


class ConfirmComplianceRequest(BaseModel):
    """POST /tenders/{tender_id}/compliance/confirm: the met answers a person
    confirms together, each as their page read it."""

    entries: list[ConfirmComplianceItem] = Field(min_length=1, max_length=CONFIRM_MAX_ANSWERS)

    @model_validator(mode="after")
    def _each_once(self) -> Self:
        if len({entry.id for entry in self.entries}) != len(self.entries):
            raise ValueError("an answer is listed twice")
        return self


class LeftOutAnswer(BaseModel):
    """An answer that was not confirmed, and why. "gone" does not say which
    of its cases it is: no such answer on this bid, or one whose requirement
    is set aside."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID = Field(validation_alias="compliance_entry_id")
    reason: LeftOutBecause


class ConfirmComplianceResponse(BaseModel):
    """What was confirmed, as the list serves each now, and what was not."""

    confirmed: list[ComplianceResponse]
    left_out: list[LeftOutAnswer]


class EvidenceTraceResponse(EvidenceSourceFields):
    """One evidence link on the compliance trace. PR 53: the fields are the
    shared set (schemas/sources.py), the same the claim trace serves, so it
    gains the sheet, the page count, the document's kind, the item's
    valid_until, a past project's facts and the need-to-know flags."""


class ComplianceTraceResponse(BaseModel):
    requirement_id: UUID
    requirement_text: str
    compliance_entry_id: UUID
    status: str
    reasoning_summary: str | None
    human_approved: bool
    # What the answer in effect (status, reasoning_summary) rests on. An
    # earlier answer's proof is not here once a later one stopped citing it.
    evidence: list[EvidenceTraceResponse] = Field(default_factory=list)
    automated_status: str
    automated_reasoning_summary: str | None
    decided_by: str
    # What TenderOS's latest answer (automated_status) cites. The same as
    # evidence unless decided_by is 'reviewer' and TenderOS has answered
    # since: then the person's proof and the new one can be read side by
    # side. The same fields, by the same role rules.
    automated_evidence: list[EvidenceTraceResponse] = Field(default_factory=list)
    # Migration 069, as ComplianceResponse's: the money papers read for it,
    # and which of the two sentences above is null because of one.
    money_papers: list[MoneyPaperRead]
    answer_closed: bool
    latest_closed: bool
    # The entry's updated_at, as ComplianceResponse's: the same time means
    # that this proof and the answer in the list are the same answer.
    updated_at: datetime
