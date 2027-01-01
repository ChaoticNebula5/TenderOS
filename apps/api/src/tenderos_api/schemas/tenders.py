from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    PlainValidator,
    WithJsonSchema,
    computed_field,
)
from tenderos_backend.core.bid_facts import (
    ESTIMATED_VALUE_PATTERN,
    Due,
    normalize_tender_number,
    parse_due,
    parse_estimated_value,
)
from tenderos_backend.core.bid_name import normalize_bid_name, normalize_client_name
from tenderos_backend.core.ist import ist_date, to_ist

from tenderos_api.schemas.gates import (
    CommercialApprovalSummary,
    ComplianceReviewSummary,
    CostBudgetSummary,
    FindingResolutionSummary,
    GateDecider,
    RequirementReviewSummary,
    ResourceSelectionSummary,
)
from tenderos_api.schemas.money import Money
from tenderos_api.schemas.readiness import ReadinessCounts

# PR 51 (decision 0147): a bid's status. db/models/tender.py TENDER_STATUSES
# and ck_tender_status hold the same five (tests/unit/test_tender_statuses.py);
# "created" is open, the other four are closed.
TenderStatus = Literal["created", "submitted", "withdrawn", "won", "lost"]

# PR 50 (item 66's B4, decision 0146): the rules are core/bid_facts.py's;
# these types put them on the request and tell OpenAPI (and so client.ts)
# what a client sends.
TenderNumber = Annotated[str, AfterValidator(normalize_tender_number)]

# The bid's name and its client's (core/bid_name.py): trimmed, up to 300
# characters, no control character. A blank client is null; a blank name is
# refused. On requests only: a response serves an older name as it is stored.
BidName = Annotated[str, AfterValidator(normalize_bid_name)]
ClientName = Annotated[str | None, AfterValidator(normalize_client_name)]

EstimatedValue = Annotated[
    Decimal,
    PlainValidator(parse_estimated_value),
    WithJsonSchema(
        {
            "type": "string",
            "pattern": ESTIMATED_VALUE_PATTERN,
            "description": "INR, as a string of digits with at most two decimal places.",
            "examples": ["1500000.00"],
        }
    ),
]

DueInput = Annotated[
    Due,
    PlainValidator(parse_due),
    WithJsonSchema(
        {
            "type": "string",
            "description": (
                "A date and time with its offset (2027-03-31T15:00:00+05:30), or a date "
                "alone (2027-03-31: due at the end of that day in IST, due_time_set false). "
                "A date and time without an offset is refused."
            ),
            "examples": ["2027-03-31T15:00:00+05:30", "2027-03-31"],
        }
    ),
]

# A due time in a response: always written in IST (+05:30).
DueInIst = Annotated[datetime, PlainSerializer(to_ist, return_type=datetime)]


class TenderCreateRequest(BaseModel):
    # PR 50: an unknown field is refused, so a client still sending the
    # removed submission_date learns it instead of losing its date silently.
    model_config = ConfigDict(extra="forbid")

    name: BidName
    client_name: ClientName = None
    tender_number: TenderNumber | None = None
    estimated_value: EstimatedValue | None = None
    submission_due_at: DueInput | None = None


class TenderUpdateRequest(BaseModel):
    """PATCH: a field not sent is left alone. client_name, tender_number,
    estimated_value and submission_due_at sent as null are cleared (the
    route reads model_fields_set), and so is a client_name sent blank; name
    and status cannot be cleared, and null for them means no change. The
    name rule is for a name that is sent: a bid stored with a longer or a
    blank one can still have its other fields changed."""

    model_config = ConfigDict(extra="forbid")

    name: BidName | None = None
    client_name: ClientName = None
    tender_number: TenderNumber | None = None
    estimated_value: EstimatedValue | None = None
    submission_due_at: DueInput | None = None
    # PR 51: one of the five statuses, else 422 (ck_tender_status backs it).
    status: TenderStatus | None = None


class TenderResponse(BaseModel):
    id: UUID
    organization_id: UUID
    name: str
    client_name: str | None
    # PR 50. Defaults: creating a bid replays the body stored before PR 50
    # added them.
    tender_number: str | None = None
    estimated_value: Money | None = None
    submission_due_at: DueInIst | None = None
    # False: the due was given as a date alone; show "time not set".
    due_time_set: bool = False
    status: str
    state_version: int
    created_by: UUID | None
    # PR 49: the creator's display name (tenderos_api.user_names). A default,
    # because creating a bid replays the body stored before PR 49 added it.
    created_by_name: str | None = None
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}

    @computed_field  # type: ignore[prop-decorator]
    @property
    def submission_due_date(self) -> date | None:
        """The due's IST calendar date, so no screen does time-zone
        arithmetic (PR 50)."""
        return ist_date(self.submission_due_at) if self.submission_due_at else None


# ---------------------------------------------------------------------------
# PR 51 (item 66's B3, decision 0147): the bid list Home polls, and the same
# item for one bid (GET /tenders/{tender_id}). Built by
# domain/services/bid_list_service.py; the phase and the outcome come from
# domain/bid_progress.py, so no screen works either out for itself.


class BidPhase(BaseModel):
    number: Literal[1, 2, 3]
    label: Literal["The tender", "Our response", "Submission"]


class ExtractionProgress(BaseModel):
    """Requirement extraction's batches answered out of batches to answer.
    Done equals total while the mandatory requirements are being checked,
    with the run still at extracting_requirements."""

    done: int
    total: int


class BidRunSummary(BaseModel):
    """The bid's latest run."""

    id: UUID
    status: str
    step: str | None
    revision_count: int
    max_revisions: int
    # PR 59 (B10): the run's reviews sent back so far (its gates in
    # changes_requested) and the limit it started with (max_send_backs).
    send_back_count: int
    max_send_backs: int
    started_at: datetime | None
    completed_at: datetime | None
    extraction: ExtractionProgress | None


class BidDocumentCounts(BaseModel):
    """Every document on the bid, by parse status."""

    total: int
    parsed: int
    failed: int


class FinalReadinessCounts(BaseModel):
    """The final review's snapshot without its blocker list (the Readiness
    page shows that)."""

    ready: bool
    blocker_count: int
    counts: ReadinessCounts | None


class _OpenGateBase(BaseModel):
    """The latest run's pending review: its snapshot counts from when it
    opened (the review page shows live counts beside them), the people who
    may decide it and whether the caller may."""

    gate_id: UUID
    requested_at: datetime
    deciders: list[GateDecider]
    can_decide: bool


class OpenRequirementReview(_OpenGateBase):
    gate_type: Literal["requirement_review"]
    summary: RequirementReviewSummary


class OpenComplianceReview(_OpenGateBase):
    gate_type: Literal["compliance_review"]
    summary: ComplianceReviewSummary
    # Not the snapshot's: how many answers need a person now and are closed
    # to the caller (LiveComplianceReviewSummary).
    closed_needs_judgement_count: int


class OpenResourceSelection(_OpenGateBase):
    gate_type: Literal["resource_selection"]
    summary: ResourceSelectionSummary


class OpenCommercialApproval(_OpenGateBase):
    gate_type: Literal["commercial_approval"]
    summary: CommercialApprovalSummary


class OpenFindingResolution(_OpenGateBase):
    gate_type: Literal["finding_resolution"]
    summary: FindingResolutionSummary


class OpenCostBudget(_OpenGateBase):
    gate_type: Literal["cost_budget"]
    summary: CostBudgetSummary


class OpenFinalReadiness(_OpenGateBase):
    gate_type: Literal["final_readiness"]
    summary: FinalReadinessCounts


BidOpenGate = Annotated[
    OpenRequirementReview
    | OpenComplianceReview
    | OpenResourceSelection
    | OpenCommercialApproval
    | OpenFindingResolution
    | OpenCostBudget
    | OpenFinalReadiness,
    Field(discriminator="gate_type"),
]


class RunFailureReason(BaseModel):
    """A fixed code and its plain message ("Timed out taking requirements").
    Never an exception's text."""

    code: Literal[
        "TIMED_OUT",
        "WORKER_LOST",
        "NEXT_STEP_NOT_STARTED",
        "AI_PROVIDER_FAILED",
        "AI_ANSWER_UNREADABLE",
        "UNEXPECTED_ERROR",
    ]
    message: str


class BidOutcome(BaseModel):
    """How the latest run ended. gate_type and the decider: the final review
    for signed_off, the review that asked for changes, or the one a reviewer
    stopped the bid at. reason: only for failed."""

    kind: Literal["signed_off", "changes_requested", "cancelled", "stopped", "failed"]
    gate_type: str | None = None
    decided_by: UUID | None = None
    decided_by_name: str | None = None
    decided_at: datetime | None = None
    reason: RunFailureReason | None = None


class BidListItemResponse(TenderResponse):
    """A TenderResponse with where the bid is: every TenderResponse field
    keeps its meaning. run, open_gate and outcome are null when there is no
    run, no review waiting, or a run still active."""

    phase: BidPhase
    documents: BidDocumentCounts
    run: BidRunSummary | None
    open_gate: BidOpenGate | None
    outcome: BidOutcome | None
