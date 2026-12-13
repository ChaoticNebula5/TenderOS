"""PR 62 (D2.9): the graph's unsupported-grounded-claim check excuses a claim
grounded on one person's record and selection.

Such a claim has no evidence under it. It is excused only when exactly one
Employee is NAMED_IN it, that employee counts now (FACT_COUNTS_CYPHER) and
FILLS a Role of the claim's bid (the projector draws FILLS for human-selected
matches only), and none of its CITED_IN evidence fails. Built on real Neo4j
nodes under one test tender id each, in the shapes the projector writes, as
test_claim_check_live_facts.py does for evidence.
"""

import uuid
from datetime import date

import pytest
from tenderos_backend.graph_projection import queries
from tenderos_backend.graph_projection.driver import get_session as get_neo4j_session

pytestmark = pytest.mark.asyncio

TODAY = date(2026, 12, 13)
COUNTS = {"status": "active", "profile_review_status": "verified"}
UNVERIFIED = {"status": "active", "profile_review_status": "needs_review"}
ARCHIVED = {"status": "archived", "profile_review_status": "verified"}


async def _flagged(
    people: list[tuple[dict, str | None]],
    *,
    evidence: dict | None = None,
) -> bool:
    """Whether a grounded claim naming these people is flagged. Each person is
    (Employee properties, which bid's Role they FILL: "this", "other" or
    None). `evidence`, when given, is one cited Evidence's stored values."""
    tender_id = str(uuid.uuid4())
    other_tender = str(uuid.uuid4())
    async with get_neo4j_session() as session:
        try:
            await session.run(
                "CREATE (:ProposalClaim {id: $cid, tender_id: $tid, grounding_status: 'grounded'}) "
                "CREATE (:Role {id: $rid, tender_id: $tid}) "
                "CREATE (:Role {id: $orid, tender_id: $otid, pr62_tender: $tid})",
                cid=str(uuid.uuid4()),
                rid=str(uuid.uuid4()),
                orid=str(uuid.uuid4()),
                tid=tender_id,
                otid=other_tender,
            )
            for props, fills in people:
                # A null role tender matches no Role, so no FILLS is drawn.
                role_tender = {"this": tender_id, "other": other_tender, None: None}[fills]
                await session.run(
                    "MATCH (c:ProposalClaim {tender_id: $tid}) "
                    "CREATE (e:Employee) SET e = $props, e.pr62_tender = $tid "
                    "CREATE (e)-[:NAMED_IN]->(c) "
                    "WITH e OPTIONAL MATCH (r:Role {tender_id: $rtid}) "
                    "FOREACH (_ IN CASE WHEN r IS NULL THEN [] ELSE [1] END | "
                    "CREATE (e)-[:FILLS]->(r))",
                    tid=tender_id,
                    props=props,
                    rtid=role_tender,
                )
            if evidence is not None:
                await session.run(
                    "MATCH (c:ProposalClaim {tender_id: $tid}) "
                    "CREATE (v:Evidence {id: $eid, tender_id: $tid}) SET v += $evidence "
                    "CREATE (v)-[:CITED_IN]->(c)",
                    tid=tender_id,
                    eid=str(uuid.uuid4()),
                    evidence=evidence,
                )
            rows = await queries.find_unsupported_grounded_claim_contradictions(
                session, tender_id, today=TODAY
            )
        finally:
            await session.run(
                "MATCH (n) WHERE n.tender_id = $tid OR n.pr62_tender = $tid DETACH DELETE n",
                tid=tender_id,
            )
    return bool(rows)


STORED_VALID = {"verified": True, "validity_status": "valid"}
STORED_INVALID = {"verified": False, "validity_status": "expired"}


@pytest.mark.parametrize(
    ("people", "evidence", "flagged"),
    [
        ([(COUNTS, "this")], None, False),
        ([(COUNTS, None)], None, True),
        ([(COUNTS, "other")], None, True),
        ([(UNVERIFIED, "this")], None, True),
        ([(ARCHIVED, "this")], None, True),
        ([(COUNTS, "this"), (COUNTS, "this")], None, True),
        ([(COUNTS, "this")], STORED_INVALID, True),
        ([(COUNTS, "this")], STORED_VALID, False),
        ([], None, True),
        ([], STORED_VALID, False),
    ],
    ids=[
        "one person, counts, selected on this bid",
        "not selected (no FILLS)",
        "selected on another bid only",
        "profile not verified",
        "archived",
        "two people",
        "a failing cited evidence",
        "a valid cited evidence too",
        "no person, no evidence",
        "no person, valid evidence",
    ],
)
async def test_a_record_grounded_claim_is_excused_only_as_the_write_rule_grounds_it(
    people, evidence, flagged
):
    assert await _flagged(people, evidence=evidence) is flagged
