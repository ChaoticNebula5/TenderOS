"""D3's projection algorithm (steps 3-9). Step 1 (read tender + state_version)
and step 2 (create the graph_projection_runs row) happen in
domain/services/graph_service.py before this is called; steps 10-11 (verify
counts, mark the run completed) happen there afterward. This file owns only
the actual graph write - reading from Postgres via UnitOfWork, writing to
Neo4j via the cypher/ modules.

Tenant safety (the reason this file exists as written, not some other way):
shared knowledge nodes (Employee/Certification/Project/Capability) are only
ever MERGE'd, never deleted here - cleanup.delete_tender_scoped_subgraph's
own label filter structurally cannot match them (they carry no tender_id
property). Only the 7 tender-scoped labels get deleted-and-recreated each
run. USED_IN is MERGE'd every run including selected=false rows - never
produced by a delete.

Reachable-shared-node scoping: rather than MERGE every knowledge item in the
whole organization on every single tender's projection (correct under MERGE's
idempotency, but wastefully re-touching unrelated tenders' unrelated data
every run), this walks outward from what THIS tender's own rows actually
reference: tender_knowledge_selections, evidence source knowledge items,
human-selected role match candidates, and claim-named employees - plus, for
any certification pulled in that way, its holder employee (needed for HOLDS
to resolve both endpoints).
"""

import uuid
from collections.abc import Mapping

from neo4j import AsyncSession as Neo4jSession

from tenderos_backend.core.ist import ist_date
from tenderos_backend.db.models.knowledge import (
    Capability,
    Certification,
    Employee,
    KnowledgeItem,
    PastProject,
)
from tenderos_backend.db.models.proposal import ProposalClaim
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.graph_projection import queries
from tenderos_backend.graph_projection.cypher import cleanup, nodes, relationships

# D1 (Build Guide :1848-1863) defines graph nodes for only four of the seven
# knowledge item types. These three have no node label, so they are not
# projected - by spec, not by omission. The proof that names one carries the
# item's status and last day on its own Evidence node instead, because the
# readers judge every library item by those two and today. Any type outside
# both sets is a schema change this file has not been taught about and fails
# loudly.
_UNPROJECTED_ITEM_TYPES = frozenset({"company_document", "client_reference", "partner"})


class ProjectionIntegrityError(Exception):
    """A row this tender references could not be resolved to a complete
    knowledge item. Raised instead of skipping it: an incomplete projection
    is worse than a failed one, because check_freshness would otherwise
    serve a graph that silently lacks a node (and every impact preview and
    contradiction check built on it). graph_service.project_tender marks the
    run failed and re-raises, so a failure here is never read as fresh.
    """

    def __init__(self, knowledge_item_id: uuid.UUID, problem: str) -> None:
        self.knowledge_item_id = knowledge_item_id
        super().__init__(f"knowledge_item {knowledge_item_id}: {problem}")


def _sorted_rows[Row: Mapping[str, object]](rows: list[Row], *keys: str) -> list[Row]:
    """The same fixed order in every projection, for statements that touch shared
    nodes (phase 4 plan item 49).

    Two tenders can write one Employee at once, and MERGE locks as it goes, so
    two statements meeting the same keys in opposite orders deadlock (40 of 60
    statements measured, against 0 of 60 in one order). reachable_ids is a set,
    so these rows have no order of their own. Tender-scoped statements don't
    need this: the per-tender lock means nobody else writes those nodes.
    """
    return sorted(rows, key=lambda row: tuple(str(row[key]) for key in keys))


async def project_tender(
    uow: UnitOfWork, neo4j_session: Neo4jSession, tender_id: uuid.UUID
) -> tuple[int, int]:
    tender = await uow.tenders.get(tender_id)
    if tender is None:
        raise ValueError(f"Tender {tender_id} not found")
    tid = str(tender_id)
    org_id = str(tender.organization_id)

    # ------------------------------------------------------------------
    # Gather every tender-scoped row up front (all reads happen before any
    # write, so a read failure never leaves a half-written graph).
    # ------------------------------------------------------------------
    # Plan item 97: live requirements only. A rejected requirement is out of
    # scope for the bid, and so are its compliance entry (the listing leaves
    # it out) and a role whose every source is rejected (likewise), so no
    # graph check or impact walk reaches them. The edges into it are filtered
    # below by requirement_by_id. Claims stay: a claim is text in the
    # proposal, so only its ADDRESSES edge to the rejected requirement goes.
    requirements = await uow.requirements.list_for_tender(tender_id)
    evidence_links = await uow.compliance.list_evidence_links_for_tender(tender_id)
    compliance_entries = await uow.compliance.list_compliance_entries_for_tender(tender_id)
    role_requirements = await uow.talent.list_role_requirements_for_tender(tender_id)
    role_matches_by_role = {
        rr.id: await uow.talent.list_role_matches_for_role(rr.id) for rr in role_requirements
    }
    role_sources_by_role = {
        rr.id: await uow.talent.list_sources_for_role(rr.id) for rr in role_requirements
    }
    sections = await uow.proposal.list_proposal_sections_for_tender(tender_id)
    # PR 58 (D7): every section row is projected, but only current claims
    # (the latest version's, not retired); an earlier version's section has
    # none. KnowledgeRepository's reach lookup uses the same clause.
    claims_by_section: dict[uuid.UUID, list[ProposalClaim]] = {s.id: [] for s in sections}
    for claim in await uow.proposal.list_current_claims_for_tender(tender_id):
        claims_by_section[claim.section_id].append(claim)
    all_claims = [c for claims in claims_by_section.values() for c in claims]
    claim_evidence_by_claim = {
        c.id: await uow.proposal.list_evidence_for_claim(c.id) for c in all_claims
    }
    claim_requirements_by_claim = {
        c.id: await uow.proposal.list_requirements_for_claim(c.id) for c in all_claims
    }
    claim_employees_by_claim = {
        c.id: await uow.proposal.list_employees_for_claim(c.id) for c in all_claims
    }
    compliance_evidence_by_entry = {
        entry.id: await uow.compliance.list_evidence_for_compliance_entry(entry.id)
        for entry in compliance_entries
    }
    selections = await uow.knowledge.list_selections_for_tender(tender_id)

    # ------------------------------------------------------------------
    # Reachable shared knowledge_item_id set.
    # ------------------------------------------------------------------
    reachable_ids: set[uuid.UUID] = {s.knowledge_item_id for s in selections}
    reachable_ids.update(
        ev.knowledge_item_id for ev in evidence_links if ev.knowledge_item_id is not None
    )
    for matches in role_matches_by_role.values():
        reachable_ids.update(m.employee_knowledge_item_id for m in matches if m.human_selected)
    for links in claim_employees_by_claim.values():
        reachable_ids.update(link.employee_knowledge_item_id for link in links)

    # Resolve each reachable id to its knowledge_item + typed child row, and
    # pull in certification holders as a second pass (needed for HOLDS).
    # B17 Phase 0b: one typed map per projected type (was a single
    # dict[uuid, tuple[str, object, object]]), and every unresolvable
    # reference raises ProjectionIntegrityError with its id instead of being
    # skipped. All of this runs before the first Neo4j write below, so a
    # failure here leaves the graph untouched.
    employees: dict[uuid.UUID, tuple[KnowledgeItem, Employee]] = {}
    certifications: dict[uuid.UUID, tuple[KnowledgeItem, Certification]] = {}
    projects: dict[uuid.UUID, tuple[KnowledgeItem, PastProject]] = {}
    capabilities: dict[uuid.UUID, tuple[KnowledgeItem, Capability]] = {}
    items_without_a_node: dict[uuid.UUID, KnowledgeItem] = {}
    for kid in reachable_ids:
        item = await uow.knowledge.get_knowledge_item(kid)
        if item is None:
            raise ProjectionIntegrityError(kid, f"referenced by tender {tid} but does not exist")
        if item.item_type == "employee":
            employee = await uow.knowledge.get_employee(kid)
            if employee is None:
                raise ProjectionIntegrityError(kid, "item_type 'employee' but no employees row")
            employees[kid] = (item, employee)
        elif item.item_type == "certification":
            certification = await uow.knowledge.get_certification(kid)
            if certification is None:
                raise ProjectionIntegrityError(
                    kid, "item_type 'certification' but no certifications row"
                )
            certifications[kid] = (item, certification)
        elif item.item_type == "past_project":
            project = await uow.knowledge.get_past_project(kid)
            if project is None:
                raise ProjectionIntegrityError(
                    kid, "item_type 'past_project' but no past_projects row"
                )
            projects[kid] = (item, project)
        elif item.item_type == "capability":
            capability = await uow.knowledge.get_capability(kid)
            if capability is None:
                raise ProjectionIntegrityError(
                    kid, "item_type 'capability' but no capabilities row"
                )
            capabilities[kid] = (item, capability)
        elif item.item_type in _UNPROJECTED_ITEM_TYPES:
            items_without_a_node[kid] = item
        else:
            raise ProjectionIntegrityError(kid, f"unknown item_type {item.item_type!r}")

    holder_ids = {
        cert.holder_employee_item_id
        for _item, cert in certifications.values()
        if cert.holder_employee_item_id is not None
    }
    for hid in holder_ids - employees.keys():
        holder_item = await uow.knowledge.get_knowledge_item(hid)
        if holder_item is None:
            raise ProjectionIntegrityError(hid, "certification holder does not exist")
        if holder_item.item_type != "employee":
            raise ProjectionIntegrityError(
                hid, f"certification holder has item_type {holder_item.item_type!r}"
            )
        holder = await uow.knowledge.get_employee(hid)
        if holder is None:
            raise ProjectionIntegrityError(hid, "certification holder has no employees row")
        employees[hid] = (holder_item, holder)

    projected_ids = employees.keys() | certifications.keys() | projects.keys() | capabilities.keys()

    # ------------------------------------------------------------------
    # Step 3-4: MERGE shared nodes + organization-scoped relationships.
    # ------------------------------------------------------------------
    # status/valid_from/valid_until live on the parent KnowledgeItem row
    # for all 4 shared types (Part C), not just certifications - D7's
    # evidence-coverage check ("knowledge item active", "validity
    # dates") needs these uniformly on whichever fact type backs a given
    # evidence link, not only when that fact happens to be a
    # certification.
    def base(kid: uuid.UUID, item: KnowledgeItem) -> dict[str, object]:
        return {
            "knowledge_item_id": str(kid),
            "organization_id": str(item.organization_id),
            "status": item.status,
            "valid_from": item.valid_from,
            "valid_until": item.valid_until,
        }

    employee_rows = [
        base(kid, item)
        | {
            "name": employee.name,
            "current_title": employee.current_title,
            "eligible_for_bid": employee.eligible_for_bid,
            "profile_review_status": employee.profile_review_status,
            "availability_status": employee.availability_status,
        }
        for kid, (item, employee) in employees.items()
    ]
    certification_rows = [
        base(kid, item)
        | {"title": item.title, "issuer": cert.issuer, "credential_id": cert.credential_id}
        for kid, (item, cert) in certifications.items()
    ]
    project_rows = [
        base(kid, item)
        | {
            "title": item.title,
            "client_name": project.client_name,
            "start_date": project.start_date,
            "end_date": project.end_date,
        }
        for kid, (item, project) in projects.items()
    ]
    capability_rows = [
        base(kid, item) | {"title": item.title, "category": capability.category}
        for kid, (item, capability) in capabilities.items()
    ]

    await nodes.merge_employee_nodes(
        neo4j_session, _sorted_rows(employee_rows, "knowledge_item_id")
    )
    await nodes.merge_certification_nodes(
        neo4j_session, _sorted_rows(certification_rows, "knowledge_item_id")
    )
    await nodes.merge_project_nodes(neo4j_session, _sorted_rows(project_rows, "knowledge_item_id"))
    await nodes.merge_capability_nodes(
        neo4j_session, _sorted_rows(capability_rows, "knowledge_item_id")
    )

    holds_rows = [
        {
            "employee_id": str(cert.holder_employee_item_id),
            "certification_id": str(kid),
            "props": {},
        }
        for kid, (_item, cert) in certifications.items()
        if cert.holder_employee_item_id is not None
    ]
    await relationships.merge_holds(
        neo4j_session, _sorted_rows(holds_rows, "employee_id", "certification_id")
    )

    org_relationships = await uow.knowledge.list_relationships_for_org(
        tender.organization_id, verified_only=True
    )
    worked_on_rows: list[dict[str, object]] = []
    demonstrates_rows: list[dict[str, object]] = []
    for rel in org_relationships:
        if (
            rel.source_knowledge_item_id not in projected_ids
            or rel.target_knowledge_item_id not in projected_ids
        ):
            continue
        props = {"confidence": rel.confidence, "verified": rel.verified}
        row: dict[str, object] = {
            "employee_id" if rel.relationship_type == "WORKED_ON" else "project_id": str(
                rel.source_knowledge_item_id
            ),
            "project_id" if rel.relationship_type == "WORKED_ON" else "capability_id": str(
                rel.target_knowledge_item_id
            ),
            "props": props,
        }
        (worked_on_rows if rel.relationship_type == "WORKED_ON" else demonstrates_rows).append(row)
    await relationships.merge_worked_on(
        neo4j_session, _sorted_rows(worked_on_rows, "employee_id", "project_id")
    )
    await relationships.merge_demonstrates(
        neo4j_session, _sorted_rows(demonstrates_rows, "project_id", "capability_id")
    )

    # ------------------------------------------------------------------
    # Step 5: delete this tender's own tender-scoped subgraph.
    # ------------------------------------------------------------------
    await cleanup.delete_tender_scoped_subgraph(neo4j_session, tid)

    # ------------------------------------------------------------------
    # Step 6: recreate tender-scoped nodes.
    # ------------------------------------------------------------------
    await nodes.merge_tender_nodes(
        neo4j_session,
        [
            {
                "id": tid,
                "tender_id": tid,
                "organization_id": org_id,
                "name": tender.name,
                "status": tender.status,
                "state_version": tender.state_version,
                # D6's expired-certification contradiction check compares
                # cert.valid_until against tender.submission_date - missing
                # this property meant that check could never fire, caught
                # live by test_expired_certification_contradiction_found.
                # PR 50 (decision 0146): the due time's IST calendar date,
                # never its UTC date (a bid due at 02:00 IST is due that IST
                # day), still a Date, so the Cypher compares two dates.
                "submission_date": (
                    ist_date(tender.submission_due_at) if tender.submission_due_at else None
                ),
            }
        ],
    )
    await nodes.merge_requirement_nodes(
        neo4j_session,
        [
            {
                "id": str(r.id),
                "tender_id": tid,
                "display_code": r.display_code,
                "category": r.category,
                "mandatory": r.mandatory,
                "verified": r.verified,
            }
            for r in requirements
        ],
    )
    evidence_rows: list[dict[str, object]] = []
    for ev in evidence_links:
        # Null for proof with no item, and for proof whose item has a node of
        # its own: that node holds them (evidence_validity.EVIDENCE_COUNTS_CYPHER).
        named = ev.knowledge_item_id and items_without_a_node.get(ev.knowledge_item_id)
        evidence_rows.append(
            {
                "id": str(ev.id),
                "tender_id": tid,
                "source_kind": ev.source_kind,
                "verified": ev.verified,
                "validity_status": ev.validity_status,
                "confidence": ev.confidence,
                "item_status": named.status if named else None,
                "item_valid_until": named.valid_until if named else None,
            }
        )
    await nodes.merge_evidence_nodes(neo4j_session, evidence_rows)
    requirement_by_id = {r.id: r for r in requirements}
    compliance_rows = []
    for entry in compliance_entries:
        requirement = requirement_by_id.get(entry.requirement_id)
        if requirement is None:
            continue
        compliance_rows.append(
            {
                "id": str(entry.id),
                "tender_id": tid,
                "status": entry.status,
                "human_approved": entry.human_approved,
                "confidence": entry.confidence,
            }
        )
    await nodes.merge_compliance_nodes(neo4j_session, compliance_rows)
    await nodes.merge_role_nodes(
        neo4j_session,
        [
            {
                "id": str(rr.id),
                "tender_id": tid,
                "role_name": rr.role_name,
                "min_experience_years": (
                    float(rr.min_experience_years) if rr.min_experience_years is not None else None
                ),
            }
            for rr in role_requirements
        ],
    )
    await nodes.merge_proposal_section_nodes(
        neo4j_session,
        [
            {
                "id": str(s.id),
                "tender_id": tid,
                "section_name": s.section_name,
                "status": s.status,
                "version": s.version,
            }
            for s in sections
        ],
    )
    await nodes.merge_proposal_claim_nodes(
        neo4j_session,
        [
            {
                "id": str(c.id),
                "tender_id": tid,
                "claim_type": c.claim_type,
                "is_factual": c.is_factual,
                "claim_kind": c.claim_kind,
                "grounding_status": c.grounding_status,
            }
            for c in all_claims
        ],
    )

    # ------------------------------------------------------------------
    # Step 7: recreate tender-specific relationships.
    # ------------------------------------------------------------------
    await relationships.merge_satisfies(
        neo4j_session,
        [
            {"role_id": str(role_id), "requirement_id": str(src.requirement_id)}
            for role_id, sources in role_sources_by_role.items()
            for src in sources
            if src.requirement_id in requirement_by_id
        ],
    )
    provides_rows = [
        {"knowledge_item_id": str(ev.knowledge_item_id), "evidence_id": str(ev.id)}
        for ev in evidence_links
        if ev.knowledge_item_id is not None
    ]
    await relationships.merge_provides(
        neo4j_session, _sorted_rows(provides_rows, "knowledge_item_id", "evidence_id")
    )
    await relationships.merge_supports(
        neo4j_session,
        [
            # list_evidence_for_compliance_entry returns EvidenceLink rows
            # directly (already joined through compliance_evidence), unlike
            # list_evidence_for_claim which returns the junction row itself
            # - so `link` here IS the evidence link; .id, not
            # .evidence_link_id. Only what the answer in effect rests on has
            # an edge: not what an earlier answer cited, nor what only
            # TenderOS's latest cites under a person's.
            {"evidence_id": str(link.id), "compliance_id": str(entry_id)}
            for entry_id, links in compliance_evidence_by_entry.items()
            for link in links
        ],
    )
    await relationships.merge_decides(
        neo4j_session,
        [
            {"compliance_id": str(entry.id), "requirement_id": str(entry.requirement_id)}
            for entry in compliance_entries
            if entry.requirement_id in requirement_by_id
        ],
    )
    await relationships.merge_cited_in(
        neo4j_session,
        [
            {"evidence_id": str(link.evidence_link_id), "claim_id": str(claim_id)}
            for claim_id, links in claim_evidence_by_claim.items()
            for link in links
        ],
    )
    await relationships.merge_addresses(
        neo4j_session,
        [
            {"claim_id": str(claim_id), "requirement_id": str(link.requirement_id)}
            for claim_id, links in claim_requirements_by_claim.items()
            for link in links
            if link.requirement_id in requirement_by_id
        ],
    )
    named_in_rows: list[dict[str, object]] = [
        {"employee_id": str(link.employee_knowledge_item_id), "claim_id": str(claim_id)}
        for claim_id, links in claim_employees_by_claim.items()
        for link in links
    ]
    await relationships.merge_named_in(
        neo4j_session, _sorted_rows(named_in_rows, "employee_id", "claim_id")
    )
    await relationships.merge_part_of(
        neo4j_session,
        [
            {"claim_id": str(c.id), "section_id": str(s.id)}
            for s in sections
            for c in claims_by_section[s.id]
        ],
    )
    fills_rows = [
        {"employee_id": str(m.employee_knowledge_item_id), "role_id": str(role_id), "props": {}}
        for role_id, matches in role_matches_by_role.items()
        for m in matches
        if m.human_selected
    ]
    await relationships.merge_fills(
        neo4j_session, _sorted_rows(fills_rows, "employee_id", "role_id")
    )

    # ------------------------------------------------------------------
    # Step 8: MERGE persistent USED_IN, including selected=false.
    # ------------------------------------------------------------------
    used_in_rows = [
        {
            "knowledge_item_id": str(sel.knowledge_item_id),
            "tender_id": tid,
            "props": {
                "selected": sel.selected,
                "selected_at": sel.selected_at,
                "deselected_at": sel.deselected_at,
            },
        }
        for sel in selections
        if sel.knowledge_item_id in projected_ids
    ]
    await relationships.merge_used_in(
        neo4j_session, _sorted_rows(used_in_rows, "knowledge_item_id")
    )

    # ------------------------------------------------------------------
    # Step 9: mark this projection complete - major finding #8's fix. The
    # genuinely LAST write of the whole sequence, not merely the last one
    # added - a crash anywhere above (including inside merge_used_in
    # itself) leaves this never called, and check_freshness's own Neo4j-
    # side check (queries.is_projection_complete) reads that as damaged,
    # not fresh. See nodes.mark_projection_complete's own docstring.
    # ------------------------------------------------------------------
    await nodes.mark_projection_complete(neo4j_session, tid)

    # ------------------------------------------------------------------
    # Step 10: verify basic projection counts - read the ACTUAL post-write
    # state back from Neo4j rather than trusting that the MERGE calls above
    # wrote what was intended. This is what makes node_count/
    # relationship_count a fact about Neo4j, not an echo of Python-side
    # input sizes.
    # ------------------------------------------------------------------
    return await queries.count_tender_subgraph(neo4j_session, tid)
