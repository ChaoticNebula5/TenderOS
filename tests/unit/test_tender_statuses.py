"""PR 51 (decision 0147): the lists PR 51 writes in more than one place
hold the same values.

A bid's five statuses live in the tender model (and ck_tender_status), the
API's request schema and client.ts; the run's steps in core/enums.py
RUN_STEPS (and ck_workflow_run_step) and client.ts; the bid list's states
in the repository, the route's query parameter and client.ts; the outcome's
kinds, failure codes and phase labels in domain/bid_progress.py, the API's
response schema and client.ts. Python values are compared directly;
client.ts's unions are read from the file.
"""

import inspect
import re
import typing
from pathlib import Path

from sqlalchemy import CheckConstraint
from tenderos_api.routes import organizations
from tenderos_api.schemas.tenders import BidOutcome, BidPhase, RunFailureReason, TenderStatus
from tenderos_backend.core.enums import RUN_STEPS
from tenderos_backend.db.models.compliance import COMPLIANCE_ENTRY_STATUSES, ComplianceEntry
from tenderos_backend.db.models.tender import (
    CLOSED_TENDER_STATUSES,
    OPEN_TENDER_STATUSES,
    TENDER_STATUSES,
)
from tenderos_backend.db.repositories.tenders import BID_LIST_STATES
from tenderos_backend.domain.bid_progress import PHASE_LABELS, OutcomeKind, ReasonCode

CLIENT_TS = Path(__file__).resolve().parent.parent.parent / "apps/web/src/api/client.ts"


def _client_union(name: str) -> tuple[str, ...]:
    """The string members of `export type <name> = "a" | "b";` in client.ts."""
    match = re.search(
        rf"^export type {name} =(.*?);", CLIENT_TS.read_text(encoding="utf-8"), re.M | re.S
    )
    assert match is not None, f"client.ts has no type {name}"
    return tuple(re.findall(r'"([^"]+)"', match.group(1)))


def _client_field_union(interface: str, field: str) -> tuple[str, ...]:
    """The string members of `<field>: "a" | "b";` inside `interface <name>`."""
    body = re.search(
        rf"^export interface {interface} \{{(.*?)^\}}",
        CLIENT_TS.read_text(encoding="utf-8"),
        re.M | re.S,
    )
    assert body is not None, f"client.ts has no interface {interface}"
    line = re.search(rf"^\s*{field}: (.*?);", body.group(1), re.M | re.S)
    assert line is not None, f"{interface} has no field {field}"
    return tuple(re.findall(r'"([^"]+)"', line.group(1)))


def test_open_and_closed_split_the_five_statuses():
    assert OPEN_TENDER_STATUSES == ("created",)
    assert set(OPEN_TENDER_STATUSES).isdisjoint(CLOSED_TENDER_STATUSES)
    assert set(OPEN_TENDER_STATUSES) | set(CLOSED_TENDER_STATUSES) == set(TENDER_STATUSES)
    assert len(TENDER_STATUSES) == 5


def test_the_api_and_client_take_the_same_statuses():
    assert typing.get_args(TenderStatus) == TENDER_STATUSES
    assert _client_union("TenderStatus") == TENDER_STATUSES


def test_the_client_knows_every_step():
    assert set(_client_union("RunStep")) == set(RUN_STEPS)


def test_the_route_and_client_take_the_same_states():
    state = inspect.signature(organizations.list_tenders).parameters["state"]
    assert typing.get_args(state.annotation) == BID_LIST_STATES
    assert state.default.default == "open"
    assert _client_union("BidListState") == BID_LIST_STATES


def test_the_client_knows_every_outcome_and_failure_code():
    assert _client_field_union("BidOutcome", "kind") == typing.get_args(OutcomeKind)
    assert _client_union("RunFailureCode") == typing.get_args(ReasonCode)


def test_the_compliance_tally_lists_exactly_the_statuses_an_entry_may_hold():
    # COMPLIANCE_ENTRY_STATUSES (the tally's keys, PR 51) beside the CHECK's
    # own written-out list.
    [check] = [
        c
        for c in ComplianceEntry.__table__.constraints
        if isinstance(c, CheckConstraint) and c.name == "ck_compliance_entry_status"
    ]
    assert re.findall(r"'([^']+)'", str(check.sqltext)) == list(COMPLIANCE_ENTRY_STATUSES)


def test_the_api_serves_every_outcome_failure_code_and_phase():
    def literal(model, field: str) -> tuple:
        return typing.get_args(model.model_fields[field].annotation)

    assert literal(BidOutcome, "kind") == typing.get_args(OutcomeKind)
    assert literal(RunFailureReason, "code") == typing.get_args(ReasonCode)
    assert literal(BidPhase, "number") == tuple(PHASE_LABELS)
    assert literal(BidPhase, "label") == tuple(PHASE_LABELS.values())
    assert _client_field_union("BidPhase", "label") == tuple(PHASE_LABELS.values())
