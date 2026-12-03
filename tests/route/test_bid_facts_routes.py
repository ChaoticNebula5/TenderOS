"""Bid facts through the API (PR 50, item 66's B4, decision 0146): the tender
number, the estimated value and the due time on create, read and PATCH; and
a pricing sheet's total on the pricing read.

core/bid_facts.py's edges are tests/unit/test_bid_facts.py's; these check
what a client sends and gets back.
"""

import uuid
from decimal import Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import commercial_service, document_service

FIXTURES_DIR = Path(__file__).resolve().parent.parent.parent / "data" / "synthetic" / "tender_a"

ALL_FACTS = {
    "name": "Facts Bid",
    "client_name": "Facts Client",
    "tender_number": "  GEM/2027/B/1234567 ",
    "estimated_value": "1500000.00",
    "submission_due_at": "2027-03-31T15:00:00+05:30",
}


def _create(client: TestClient, headers: dict, org_id: str, body: dict):
    return client.post(f"/organizations/{org_id}/tenders", json=body, headers=headers)


def test_a_bid_is_created_with_its_facts_and_reads_them_back(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    created = _create(client, headers, org_id, ALL_FACTS)
    assert created.status_code == 201, created.text
    for body in (
        created.json(),
        client.get(f"/tenders/{created.json()['id']}", headers=headers).json(),
    ):
        assert body["tender_number"] == "GEM/2027/B/1234567", "trimmed"
        assert body["estimated_value"] == "1500000.00", "a decimal string, never a float"
        assert body["submission_due_at"] == "2027-03-31T15:00:00+05:30"
        assert body["submission_due_date"] == "2027-03-31"
        assert body["due_time_set"] is True
        assert "submission_date" not in body


@pytest.mark.parametrize(
    ("sent", "due_at", "due_date", "time_set"),
    [
        # A date alone: the end of that IST day, its time not set.
        ("2027-03-31", "2027-03-31T23:59:59+05:30", "2027-03-31", False),
        # Any offset is the same instant, written back in IST.
        ("2027-03-31T09:30:00Z", "2027-03-31T15:00:00+05:30", "2027-03-31", True),
        # 02:00 IST on 1 April is 31 March in UTC: the due date is 1 April.
        ("2027-03-31T20:30:00Z", "2027-04-01T02:00:00+05:30", "2027-04-01", True),
    ],
)
def test_the_due_is_written_in_ist_with_its_ist_date(
    client: TestClient, register_actor, sent, due_at, due_date, time_set
):
    headers, _, org_id = register_actor()
    body = _create(client, headers, org_id, {"name": "Due Bid", "submission_due_at": sent}).json()
    assert (body["submission_due_at"], body["submission_due_date"], body["due_time_set"]) == (
        due_at,
        due_date,
        time_set,
    )


@pytest.mark.parametrize(
    ("field", "value", "message"),
    [
        ("submission_due_at", "2027-03-31T15:00:00", "offset"),
        ("estimated_value", 1500000.5, "as a string"),
        ("estimated_value", "1e3", "exponent"),
        ("estimated_value", "1500000.005", "two decimal places"),
        ("estimated_value", "-1", "sign"),
        ("tender_number", "   ", "blank"),
        ("submission_date", "2027-03-31", "Extra inputs are not permitted"),
    ],
)
def test_a_fact_that_breaks_its_rule_is_refused(
    client: TestClient, register_actor, field, value, message
):
    headers, _, org_id = register_actor()
    created = _create(client, headers, org_id, {"name": "Refused Bid", field: value})
    assert created.status_code == 422, created.text
    assert message in created.text
    tender = _create(client, headers, org_id, {"name": "Patched Bid"}).json()
    patched = client.patch(f"/tenders/{tender['id']}", json={field: value}, headers=headers)
    assert patched.status_code == 422, patched.text


def test_the_largest_estimate_round_trips_exactly(client: TestClient, register_actor):
    # As a float, 99999999999999.99 is 100000000000000.0.
    headers, _, org_id = register_actor()
    body = _create(
        client, headers, org_id, {"name": "Big Bid", "estimated_value": "99999999999999.99"}
    ).json()
    assert body["estimated_value"] == "99999999999999.99"
    read = client.get(f"/tenders/{body['id']}", headers=headers).json()
    assert Decimal(read["estimated_value"]) == Decimal("99999999999999.99")


@pytest.mark.parametrize(
    ("sent", "written"),
    [("1500000.5", "1500000.50"), (1500000, "1500000.00")],
)
def test_the_create_response_and_a_read_write_the_estimate_alike(
    client: TestClient, register_actor, sent, written
):
    # The create response is written from the parsed value in memory, a read
    # from the numeric(16,2) column; both must give two places.
    headers, _, org_id = register_actor()
    created = _create(client, headers, org_id, {"name": "Scale Bid", "estimated_value": sent})
    assert created.status_code == 201, created.text
    assert created.json()["estimated_value"] == written
    read = client.get(f"/tenders/{created.json()['id']}", headers=headers).json()
    assert read["estimated_value"] == written


CLEARED = {
    "client_name": {"client_name": None},
    "tender_number": {"tender_number": None},
    "estimated_value": {"estimated_value": None},
    "submission_due_at": {
        "submission_due_at": None,
        "submission_due_date": None,
        "due_time_set": False,
    },
}


@pytest.mark.parametrize("field", sorted(CLEARED))
def test_patch_null_clears_that_field_alone(client: TestClient, register_actor, field):
    headers, _, org_id = register_actor()
    before = _create(client, headers, org_id, ALL_FACTS).json()

    response = client.patch(f"/tenders/{before['id']}", json={field: None}, headers=headers)

    assert response.status_code == 200, response.text
    after = response.json()
    expected = {**before, **CLEARED[field]}
    for key in ("updated_at", "state_version"):
        expected.pop(key), after.pop(key)
    assert after == expected


def test_patch_leaves_alone_what_it_does_not_send(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    before = _create(client, headers, org_id, ALL_FACTS).json()
    url = f"/tenders/{before['id']}"

    for body in ({}, {"name": None, "status": None}):
        after = client.patch(url, json=body, headers=headers).json()
        assert {k: v for k, v in after.items() if k != "updated_at"} == {
            k: v for k, v in before.items() if k != "updated_at"
        }, body

    after = client.patch(url, json={"estimated_value": "2500000.5"}, headers=headers).json()
    assert after["estimated_value"] == "2500000.50"
    assert after["tender_number"] == before["tender_number"]
    assert after["submission_due_at"] == before["submission_due_at"]


# --- The pricing read ----------------------------------------------------


async def _ingest(org_id: str, tender_id: str, filename: str) -> list[str]:
    document, _ = await document_service.create_document(
        tender_id=uuid.UUID(tender_id),
        organization_id=uuid.UUID(org_id),
        actor_user_id=uuid.uuid4(),
        filename=filename,
        content=(FIXTURES_DIR / filename).read_bytes(),
        mime_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )
    pricing_documents = await commercial_service.ingest_pricing_workbook(
        document.id, uuid.UUID(tender_id)
    )
    return [str(p.id) for p in pricing_documents]


@pytest.mark.asyncio
async def test_the_pricing_read_serves_each_sheets_total_to_pricing_roles_only(
    client: TestClient, register_actor, add_member_with_role
):
    admin_headers, _, org_id = register_actor()
    tender = _create(client, admin_headers, org_id, {"name": "Priced Bid"}).json()
    [first] = await _ingest(org_id, tender["id"], "pricing_schedule_1.xlsx")
    [second] = await _ingest(org_id, tender["id"], "pricing_schedule_2.xlsx")

    reviewer_email = f"{uuid.uuid4()}@example.com"
    reviewer_headers, _, _ = register_actor(email=reviewer_email)
    add_member_with_role(admin_headers, org_id, reviewer_email, "commercial_reviewer")
    writer_email = f"{uuid.uuid4()}@example.com"
    writer_headers, _, _ = register_actor(email=writer_email)
    add_member_with_role(admin_headers, org_id, writer_email, "proposal_writer")

    url = f"/tenders/{tender['id']}/pricing-documents"
    response = client.get(url, headers=reviewer_headers)
    assert response.status_code == 200, response.text
    by_id = {d["id"]: d for d in response.json()}
    # Schedule 1's Total row holds a number (a seeded wrong total), its
    # lines are in USD and EUR; schedule 2's =SUM covers a line that cannot
    # be resolved, so it has no total. No unit is ever read from a workbook.
    assert {k: by_id[first][k] for k in ("grand_total", "grand_total_source", "currency")} == {
        "grand_total": "44820",
        "grand_total_source": "cell",
        "currency": None,
    }
    assert {k: by_id[second][k] for k in ("grand_total", "grand_total_source", "currency")} == {
        "grand_total": None,
        "grand_total_source": None,
        "currency": "USD",
    }
    assert {d["amount_unit"] for d in response.json()} == {None}

    assert client.get(url, headers=writer_headers).status_code == 403
    assert "grand_total" not in client.get(f"/tenders/{tender['id']}", headers=writer_headers).text


@pytest.mark.asyncio
async def test_a_pricing_finding_names_its_sheet(client: TestClient, register_actor):
    headers, _, org_id = register_actor()
    tender = _create(client, headers, org_id, {"name": "Findings Bid"}).json()
    [sheet] = await _ingest(org_id, tender["id"], "pricing_schedule_1.xlsx")
    async with UnitOfWork() as uow:
        own = await uow.commercial.create_pricing_finding(
            tender_id=uuid.UUID(tender["id"]),
            finding_type="wrong_total",
            note="Grand total mismatch.",
            content_fingerprint=uuid.uuid4().hex,
            severity="critical",
            pricing_document_id=uuid.UUID(sheet),
        )
        cross = await uow.commercial.create_pricing_finding(
            tender_id=uuid.UUID(tender["id"]),
            finding_type="cross_doc_mismatch",
            note="Two sheets price the same item differently.",
            content_fingerprint=uuid.uuid4().hex,
            severity="major",
        )
        await uow.commit()

    findings = client.get(f"/tenders/{tender['id']}/pricing-findings", headers=headers).json()

    by_id = {f["id"]: f for f in findings}
    assert by_id[str(own.id)]["pricing_document_id"] == sheet
    assert by_id[str(cross.id)]["pricing_document_id"] is None, "its sheets are item_a/b_ref"
