from datetime import date, datetime
from decimal import Decimal
from typing import Annotated
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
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
from tenderos_backend.core.ist import ist_date, to_ist

from tenderos_api.schemas.money import Money

# PR 50 (item 66's B4, decision 0146): the rules are core/bid_facts.py's;
# these types put them on the request and tell OpenAPI (and so client.ts)
# what a client sends.
TenderNumber = Annotated[str, AfterValidator(normalize_tender_number)]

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

    name: str
    client_name: str | None = None
    tender_number: TenderNumber | None = None
    estimated_value: EstimatedValue | None = None
    submission_due_at: DueInput | None = None


class TenderUpdateRequest(BaseModel):
    """PATCH: a field not sent is left alone. client_name, tender_number,
    estimated_value and submission_due_at sent as null are cleared (the
    route reads model_fields_set); name and status cannot be cleared, and
    null for them means no change."""

    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    client_name: str | None = None
    tender_number: TenderNumber | None = None
    estimated_value: EstimatedValue | None = None
    submission_due_at: DueInput | None = None
    status: str | None = None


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
