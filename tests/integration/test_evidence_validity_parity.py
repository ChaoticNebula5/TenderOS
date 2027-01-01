"""Plan items 89 and 91 (addition 1): the graph readers' Cypher fragments
agree with core/evidence_validity.py on every case of the shared table
(tests/evidence_validity_cases.py), on real Neo4j nodes: FACT_COUNTS_CYPHER
against evidence_validity(...).counts for a fact node (an Employee node for
the employee cases, a Certification node otherwise),
ITEM_ON_EVIDENCE_COUNTS_CYPHER for an item that has no node and is on the
Evidence node itself (a company document), and STORED_EVIDENCE_COUNTS_CYPHER
for evidence with no item at all (a document excerpt), the verified cases
included. And EVIDENCE_COUNTS_CYPHER asks the right one of the three for each
kind of evidence. Each test's nodes carry its own marker and are deleted
after it."""

import uuid
from typing import Any

import pytest
from evidence_validity_cases import CASES, TODAY, YESTERDAY, Case
from tenderos_backend.core.evidence_validity import (
    EVIDENCE_COUNTS_CYPHER,
    FACT_COUNTS_CYPHER,
    ITEM_ON_EVIDENCE_COUNTS_CYPHER,
    STORED_EVIDENCE_COUNTS_CYPHER,
    evidence_validity,
)
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session

pytestmark = pytest.mark.asyncio


async def _fact_counts(case: Case) -> bool:
    marker = uuid.uuid4().hex
    label = "Employee" if case.is_employee else "Certification"
    props = {"pr17_parity": marker, "status": case.status, "valid_until": case.valid_until}
    if case.profile_review_status is not None:
        props["profile_review_status"] = case.profile_review_status
    async with get_neo4j_session() as session:
        try:
            await session.run(f"CREATE (fact:{label}) SET fact = $props", props=props)
            result = await session.run(
                f"MATCH (fact {{pr17_parity: $marker}}) RETURN {FACT_COUNTS_CYPHER} AS counts",
                marker=marker,
                today=TODAY,
            )
            record = await result.single()
        finally:
            await session.run("MATCH (n {pr17_parity: $marker}) DELETE n", marker=marker)
    assert record is not None
    return record["counts"]


@pytest.mark.parametrize("case", CASES, ids=[c.id for c in CASES])
async def test_the_fact_fragment_agrees_with_the_function(case: Case):
    expected = evidence_validity(
        status=case.status,
        valid_until=case.valid_until,
        today=TODAY,
        is_employee=case.is_employee,
        profile_review_status=case.profile_review_status,
    ).counts
    assert expected is case.counts
    assert await _fact_counts(case) is expected


async def _evidence_counts(
    fragment: str, evidence: dict[str, Any], fact: dict[str, Any] | None = None
) -> bool:
    """What `fragment` says of an Evidence node with these properties, beside
    a fact node when there is one."""
    marker = uuid.uuid4().hex
    async with get_neo4j_session() as session:
        try:
            await session.run(
                "CREATE (evidence:Evidence) SET evidence = $props",
                props={"pr17_parity": marker, **evidence},
            )
            if fact is not None:
                await session.run(
                    "MATCH (evidence:Evidence {pr17_parity: $marker}) "
                    "CREATE (fact:Certification)-[:PROVIDES]->(evidence) SET fact = $props",
                    marker=marker,
                    props={"pr17_parity": marker, **fact},
                )
            result = await session.run(
                "MATCH (evidence:Evidence {pr17_parity: $marker}) "
                "OPTIONAL MATCH (fact)-[:PROVIDES]->(evidence) "
                f"RETURN {fragment} AS counts",
                marker=marker,
                today=TODAY,
            )
            record = await result.single()
        finally:
            await session.run("MATCH (n {pr17_parity: $marker}) DETACH DELETE n", marker=marker)
    assert record is not None
    return record["counts"]


@pytest.mark.parametrize(
    "case", [c for c in CASES if not c.is_employee], ids=[c.id for c in CASES if not c.is_employee]
)
async def test_an_item_on_the_evidence_is_judged_by_the_same_rule(case: Case):
    """The stored copy says the opposite on each, and is not asked."""
    props = {
        "item_status": case.status,
        "verified": not case.counts,
        "validity_status": "invalid" if case.counts else "valid",
    }
    if case.valid_until is not None:
        props["item_valid_until"] = case.valid_until
    assert await _evidence_counts(ITEM_ON_EVIDENCE_COUNTS_CYPHER, props) is case.counts
    assert await _evidence_counts(EVIDENCE_COUNTS_CYPHER, props) is case.counts


async def test_each_kind_of_evidence_is_judged_by_its_own_of_the_three():
    kept = {"verified": True, "validity_status": "valid"}
    assert await _evidence_counts(EVIDENCE_COUNTS_CYPHER, kept) is True, "no item: the copy"
    assert await _evidence_counts(EVIDENCE_COUNTS_CYPHER, {**kept, "verified": False}) is False
    # An item: the copy says it counts, and the item does not any more.
    assert (
        await _evidence_counts(EVIDENCE_COUNTS_CYPHER, {**kept, "item_status": "archived"}) is False
    )
    # A fact node: neither of the two on the Evidence node is asked.
    ran_out = {"status": "active", "valid_until": YESTERDAY}
    beside = {**kept, "item_status": "active"}
    assert await _evidence_counts(EVIDENCE_COUNTS_CYPHER, beside, ran_out) is False
    assert await _evidence_counts(EVIDENCE_COUNTS_CYPHER, beside, {"status": "active"}) is True


@pytest.mark.parametrize(
    ("verified", "validity_status", "counts"),
    [
        (True, "valid", True),
        (False, "valid", False),
        (True, "expired", False),
        (True, "invalid", False),
        (True, "unknown", False),
        (None, "valid", False),
        (True, None, False),
    ],
)
async def test_the_stored_copy_fragment_for_evidence_with_no_fact(
    verified, validity_status, counts
):
    marker = uuid.uuid4().hex
    props = {"pr17_parity": marker, "verified": verified, "validity_status": validity_status}
    async with get_neo4j_session() as session:
        try:
            await session.run(
                "CREATE (evidence:Evidence) SET evidence = $props",
                props={k: v for k, v in props.items() if v is not None},
            )
            result = await session.run(
                "MATCH (evidence:Evidence {pr17_parity: $marker}) "
                f"RETURN {STORED_EVIDENCE_COUNTS_CYPHER} AS counts",
                marker=marker,
            )
            record = await result.single()
        finally:
            await session.run("MATCH (n {pr17_parity: $marker}) DELETE n", marker=marker)
    assert record is not None and record["counts"] is counts
