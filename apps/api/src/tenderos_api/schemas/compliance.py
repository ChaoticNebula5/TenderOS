from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field
from tenderos_backend.agents.schemas.compliance import ComplianceStatus
from tenderos_backend.db.models.compliance import ComplianceEntry

from tenderos_api.schemas.sources import EvidenceSourceFields


class ComplianceResponse(BaseModel):
    id: UUID
    requirement_id: UUID
    status: str
    reasoning_summary: str | None
    # Plan item 121: the analysis's own last answer, and whose decision
    # status and reasoning_summary are ('analysis' or 'reviewer'). A
    # reviewer's decision that is not approved was reopened by a changed
    # analysis answer.
    automated_status: str
    automated_reasoning_summary: str | None
    decided_by: str
    confidence: float | None
    human_approved: bool
    # Plan item 127: when the requirement's words changed after this
    # decision was made; null otherwise. Cleared by an approve or override.
    requirement_changed_at: datetime | None
    # PR 56 (D6): whether automated_status is the analysis's answer for the
    # wording the requirement has now. True for an entry that is not marked
    # (requirement_changed_at null). For a marked one: true once the new
    # wording has been analysed, so the screen can say "analysed, approve
    # it" instead of "analyse it again"; false until then, and for an
    # answer from before the wording was recorded.
    analysis_for_current_wording: bool
    last_evaluated_at: datetime
    updated_at: datetime

    @classmethod
    def from_entry(
        cls, entry: ComplianceEntry, analysis_for_current_wording: bool
    ) -> "ComplianceResponse":
        return cls(
            id=entry.id,
            requirement_id=entry.requirement_id,
            status=entry.status,
            reasoning_summary=entry.reasoning_summary,
            automated_status=entry.automated_status,
            automated_reasoning_summary=entry.automated_reasoning_summary,
            decided_by=entry.decided_by,
            confidence=entry.confidence,
            human_approved=entry.human_approved,
            requirement_changed_at=entry.requirement_changed_at,
            analysis_for_current_wording=analysis_for_current_wording,
            last_evaluated_at=entry.last_evaluated_at,
            updated_at=entry.updated_at,
        )


class PatchComplianceRequest(BaseModel):
    """G7's PATCH /compliance/{compliance_id} - a human override. Both
    fields optional (a reviewer may edit just the status, just the
    reasoning, or both) but at least one edit is expected; the route itself
    still always sets human_approved=True and audits any change, even of
    one field (PR 52: an override that changes nothing writes no row).
    """

    status: ComplianceStatus | None = None
    reasoning_summary: str | None = None


class ApproveComplianceRequest(BaseModel):
    """G7's POST /compliance/{compliance_id}/approve (plan item 59, Q4): the
    status the screen showed, which is what the person approves. Required;
    a different current status answers 409 COMPLIANCE_ENTRY_CHANGED."""

    status: ComplianceStatus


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
