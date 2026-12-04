import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol

from tenderos_backend.agents.llm.client import LLMClient
from tenderos_backend.agents.proposal.draft_section import GroundedFactRef, draft_section
from tenderos_backend.agents.schemas.proposal import ProposalClaimDraft, ProposalSectionDraft
from tenderos_backend.core.evidence_validity import today_utc
from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.db.models.compliance import EvidenceLink
from tenderos_backend.db.models.proposal import ProposalClaim, ProposalSection
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services.commercial_service import pricing_finding_evidence_fingerprint

# Compliance statuses PRD 8.4/E4 treat as an actual affirmative compliance
# position - anything else (non_compliant, evidence_unavailable,
# clarification_required) is not a position a claim_type='compliance' claim
# may agree with, regardless of how much evidence backs the claim's wording.
_AFFIRMATIVE_COMPLIANCE_STATUSES = frozenset({"fully_compliant", "partially_compliant"})


class TenderNotFoundError(Exception):
    pass


class ProposalSectionNotFoundError(Exception):
    pass


class ProposalClaimNotFoundError(Exception):
    pass


def _fingerprint(*parts: str) -> str:
    return sha256_hex("|".join(parts).encode("utf-8"))


# ----------------------------------------------------------------------
# Section templates (build-list item "section templates" - unspecified by
# either the PRD or the Build Guide; six templates chosen here, each tied to
# requirements.category or a specialist's own approved output, skipped
# entirely when it has zero underlying approved facts to ground against -
# see KNOWN_LIMITATIONS.md "[B9] Section templates are an interpretation,
# not a locked list" for the scope this leaves out.
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class SectionTemplate:
    name: str
    guidance: str
    always_on: bool = False


SECTION_TEMPLATES: tuple[SectionTemplate, ...] = (
    SectionTemplate(
        "Company Overview",
        "General introduction to the company's suitability for this tender, written "
        "narratively. Do not assert specific company capabilities, certifications, "
        "or client references unless they appear in AVAILABLE FACTS.",
        always_on=True,
    ),
    SectionTemplate(
        "Relevant Experience",
        "Describe the company's relevant past delivery experience against this "
        "tender's experience-related requirements.",
    ),
    SectionTemplate(
        "Technical Approach",
        "Describe the proposed technical approach addressing this tender's technical requirements.",
    ),
    SectionTemplate(
        "Proposed Team",
        "Introduce the team members selected for this tender's staffing roles.",
    ),
    SectionTemplate(
        "Compliance and Eligibility",
        "Summarize the company's compliance and eligibility position against this "
        "tender's eligibility, legal, and security requirements.",
    ),
    SectionTemplate(
        "Commercial Summary",
        "Summarize the commercial position for this tender, including the status "
        "of any pricing validation already carried out.",
    ),
)

# category sets keyed by section name, for the five compliance-sourced
# templates ("Proposed Team" and "Company Overview" are handled separately
# below - team facts come from role_matches, not compliance_entries, and
# Company Overview is deliberately not data-gated at all).
_COMPLIANCE_CATEGORIES_BY_SECTION: dict[str, frozenset[str]] = {
    "Relevant Experience": frozenset({"experience"}),
    "Technical Approach": frozenset({"technical"}),
    "Compliance and Eligibility": frozenset({"eligibility", "legal", "security"}),
    "Commercial Summary": frozenset({"commercial"}),
}


# ----------------------------------------------------------------------
# Grounded context builder (PRD 10.11 / 12.6 - draws only on facts already
# approved by a human elsewhere in the product: approved compliance_entries,
# selected role_matches, resolved pricing_findings. No fresh retrieval
# happens here.)
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class PreparedFact:
    """One already-approved fact offered to draft_section, carrying both
    the label the LLM sees and the real row(s) it resolves to - the single
    object both draft_section's prompt-building and this module's own
    materialize_claim_links key off of, mirroring PreparedEvidence's role in
    compliance_service.py. Exactly one of the three *_id fields is set for
    any given fact (a requirement fact, an evidence fact, or an employee
    fact never overlap) except a pricing-finding-derived fact, which sets
    none of them - see _facts_from_pricing's own docstring for why.
    """

    label: str
    kind: str  # "requirement" | "evidence" | "employee"
    excerpt: str
    requirement_id: uuid.UUID | None = None
    evidence_link_id: uuid.UUID | None = None
    employee_knowledge_item_id: uuid.UUID | None = None


def to_llm_facts(prepared: list[PreparedFact]) -> list[GroundedFactRef]:
    return [GroundedFactRef(label=p.label, kind=p.kind, excerpt=p.excerpt) for p in prepared]


async def _prepare_evidence_facts(
    uow: UnitOfWork,
    links: list[EvidenceLink],
    seen_evidence_ids: set[uuid.UUID],
    start_index: int,
) -> list[PreparedFact]:
    """The one place that turns a candidate list of real EvidenceLink rows
    into citable PreparedFacts - shared by _facts_from_compliance (evidence
    attached to approved compliance_entries), _facts_from_team (evidence
    attached to selected role_matches), and get_proposal_trace's
    currently_in_scope_evidence (same filter, re-run at view time via
    _build_grounded_context instead of a second copy of this logic). One
    source for "what counts as offerable evidence" - see
    KNOWN_LIMITATIONS.md's "a reader trusts a column its writer never keeps
    current" standing pattern for why this isn't duplicated per caller.
    `seen_evidence_ids` is mutated in place so callers share one dedup set
    across multiple calls (e.g. per compliance entry, per role match).

    Plan items 89 and 91: a link's stored verified/validity_status are set
    when an evaluation cites it, and nothing rewrites them when its item is
    archived, its date passes or its profile review changes. So a link with
    a knowledge item is offered only if that item counts now
    (core/evidence_validity.py), read for every link at once; the stored
    values are not read for it. Document excerpts have no knowledge item and
    keep their stored values. Async and given the uow for that read, so no
    caller can skip it.
    """
    live = await uow.knowledge.item_validity(
        (link.knowledge_item_id for link in links if link.knowledge_item_id is not None),
        today_utc(),
    )
    prepared: list[PreparedFact] = []
    for link in links:
        # Re-filtered here, not trusted from the caller's own decision-time
        # signals.
        if link.knowledge_item_id is not None:
            if not live[link.knowledge_item_id].counts:
                continue
        elif not (link.verified and link.validity_status == "valid"):
            continue
        if link.id in seen_evidence_ids:
            continue
        seen_evidence_ids.add(link.id)
        prepared.append(
            PreparedFact(
                label=f"evidence_{start_index + len(prepared)}",
                kind="evidence",
                excerpt=link.excerpt or "(no excerpt available)",
                evidence_link_id=link.id,
            )
        )
    return prepared


async def _facts_from_compliance(
    uow: UnitOfWork, tender_id: uuid.UUID, categories: frozenset[str]
) -> list[PreparedFact]:
    entries = await uow.compliance.list_compliance_entries_for_tender(tender_id)
    prepared: list[PreparedFact] = []
    seen_evidence_ids: set[uuid.UUID] = set()
    req_i = 0
    ev_i = 0
    for entry in entries:
        if not entry.human_approved:
            continue
        requirement = await uow.requirements.get(entry.requirement_id)
        if requirement is None or requirement.category not in categories:
            continue

        req_i += 1
        prepared.append(
            PreparedFact(
                label=f"requirement_{req_i}",
                kind="requirement",
                excerpt=requirement.requirement_text,
                requirement_id=requirement.id,
            )
        )

        links = await uow.compliance.list_evidence_for_compliance_entry(entry.id)
        new_evidence = await _prepare_evidence_facts(
            uow, links, seen_evidence_ids, start_index=ev_i + 1
        )
        prepared.extend(new_evidence)
        ev_i += len(new_evidence)
    return prepared


async def _facts_from_team(uow: UnitOfWork, tender_id: uuid.UUID) -> list[PreparedFact]:
    roles = await uow.talent.list_role_requirements_for_tender(tender_id)
    prepared: list[PreparedFact] = []
    seen_evidence_ids: set[uuid.UUID] = set()
    emp_i = 0
    ev_i = 0
    for role in roles:
        matches = await uow.talent.list_role_matches_for_role(role.id)
        # Plan item 86, option C: an employee removed from the roster after
        # being selected is not offered to the drafter, and neither is the
        # evidence attached to that match (it is offered because of the
        # selection). The red team and readiness say why the role is short.
        archived = await uow.knowledge.archived_item_ids(
            m.employee_knowledge_item_id for m in matches if m.human_selected
        )
        for match in matches:
            if not match.human_selected:
                continue
            if match.employee_knowledge_item_id in archived:
                continue
            employee = await uow.knowledge.get_employee(match.employee_knowledge_item_id)
            emp_i += 1
            title = employee.current_title if employee else "role unspecified"
            prepared.append(
                PreparedFact(
                    label=f"employee_{emp_i}",
                    kind="employee",
                    excerpt=f"{title}, selected for role: {role.role_name}",
                    employee_knowledge_item_id=match.employee_knowledge_item_id,
                )
            )
            link_rows = await uow.talent.list_evidence_for_role_match(match.id)
            links = []
            for link_row in link_rows:
                if link_row.evidence_link_id in seen_evidence_ids:
                    continue
                link = await uow.compliance.get_evidence_link(link_row.evidence_link_id)
                if link is not None:
                    links.append(link)
            new_evidence = await _prepare_evidence_facts(
                uow, links, seen_evidence_ids, start_index=ev_i + 1
            )
            prepared.extend(new_evidence)
            ev_i += len(new_evidence)
    return prepared


async def _facts_from_pricing(
    uow: UnitOfWork, tender_id: uuid.UUID, start_index: int
) -> list[PreparedFact]:
    """B16 Group 6: resolved pricing_findings CAN now become real, citable
    claim evidence for most findings - commercial_service.py's own
    _ground_pricing_finding materializes a real document_excerpt
    EvidenceLink at resolve time (Option C; see KNOWN_LIMITATIONS.md's
    [B9] entry for the full history and the two options rejected in
    favor of it). Looked up here by the same deterministic fingerprint
    scheme (pricing_finding_evidence_fingerprint), not a second,
    independently-maintained copy of it.

    cross_doc_mismatch gets up to two PreparedFacts (suffixes "a"/"b" -
    _ground_pricing_finding creates one evidence link per document,
    symmetric, neither side privileged), every other finding type gets
    at most one. A finding with no evidence link yet - one that predates
    this fix, or hit _ground_pricing_finding's own documented "neither
    ref nor pricing_document_id" defensive gap - still gets offered with
    evidence_link_id left unset, exactly B9's original behavior for
    every finding. Strictly additive: nothing this function used to
    offer stops being offered.
    """
    findings = await uow.commercial.list_pricing_findings_for_tender(tender_id)
    prepared: list[PreparedFact] = []
    i = start_index
    for finding in (f for f in findings if f.resolved):
        suffixes: list[str | None] = (
            ["a", "b"] if finding.finding_type == "cross_doc_mismatch" else [None]
        )
        evidence_link_ids: list[uuid.UUID] = []
        for suffix in suffixes:
            fingerprint = pricing_finding_evidence_fingerprint(finding.id, suffix)
            link = await uow.compliance.get_evidence_link_by_fingerprint(tender_id, fingerprint)
            # Same re-check _prepare_evidence_facts does for every other
            # evidence path. A pricing link is a document excerpt: nothing
            # rewrites its stored values after resolve time (plan item 88
            # corrected "it can expire"), so this guards a row written
            # invalid, and any future writer. Missing here would let such a
            # link be cited as if eligible, even though the identical
            # evidence flowing through _facts_from_compliance/_facts_from_team
            # would correctly be excluded.
            if link is not None and link.verified and link.validity_status == "valid":
                evidence_link_ids.append(link.id)

        excerpt = f"Resolved pricing finding ({finding.finding_type}): {finding.note}"
        if not evidence_link_ids:
            prepared.append(PreparedFact(label=f"evidence_{i}", kind="evidence", excerpt=excerpt))
            i += 1
            continue

        for evidence_link_id in evidence_link_ids:
            prepared.append(
                PreparedFact(
                    label=f"evidence_{i}",
                    kind="evidence",
                    excerpt=excerpt,
                    evidence_link_id=evidence_link_id,
                )
            )
            i += 1
    return prepared


async def _build_grounded_context(
    uow: UnitOfWork, tender_id: uuid.UUID, template: SectionTemplate
) -> list[PreparedFact]:
    if template.name == "Company Overview":
        return []
    if template.name == "Proposed Team":
        return await _facts_from_team(uow, tender_id)
    if template.name == "Commercial Summary":
        compliance_facts = await _facts_from_compliance(
            uow, tender_id, _COMPLIANCE_CATEGORIES_BY_SECTION[template.name]
        )
        pricing_facts = await _facts_from_pricing(
            uow, tender_id, start_index=len(compliance_facts) + 1
        )
        return compliance_facts + pricing_facts
    return await _facts_from_compliance(
        uow, tender_id, _COMPLIANCE_CATEGORIES_BY_SECTION[template.name]
    )


async def _compliance_status_by_requirement(
    uow: UnitOfWork, tender_id: uuid.UUID
) -> dict[uuid.UUID, str]:
    entries = await uow.compliance.list_compliance_entries_for_tender(tender_id)
    return {entry.requirement_id: entry.status for entry in entries if entry.human_approved}


# ----------------------------------------------------------------------
# Deterministic claim-grounding enforcement (PRD 8.5 / E7 - the claim
# invariant B9's build list names, the third installment of the same
# write-time-downgrade pattern as enforce_evidence_sufficiency (B7) and
# enforce_gap_visibility (B8A))
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class GroundingResult:
    status: str
    reason: str


class GroundableClaim(Protocol):
    """What enforce_claim_grounding actually reads off its first argument -
    is_factual and claim_type, nothing else. Both ProposalClaimDraft
    (draft-time, agents/schemas/proposal.py, whose own claim_type is a
    narrower Literal[...] than plain str) and the persisted ProposalClaim
    row (reground_claim, below, plain str) carry these two fields with the
    same meaning, so both satisfy this structurally without either needing
    to know about the other. Declared as read-only properties, not plain
    attributes - Protocol attribute matching is invariant by default, which
    would reject ProposalClaimDraft's narrower Literal claim_type against a
    plain str field even though every Literal member is a str; read-only
    members check covariantly instead, matching how this function actually
    uses them (read-only, never assigned). Narrower than typing the
    parameter as ProposalClaimDraft, which would be accidentally coupling
    this function to a shape it never actually depends on beyond these two
    fields."""

    @property
    def is_factual(self) -> bool: ...
    @property
    def claim_type(self) -> str: ...


# claim_kind (KNOWN_LIMITATIONS.md's [B9/B16] entry) is deliberately NOT a
# parameter here and enforce_claim_grounding needs no change for it: a
# commitment claim is still is_factual=true and goes through exactly the
# same unsupported/grounded/needs_review logic as any other factual claim
# below - that IS the design decision ("keep commitments visible rather
# than exempt them"), not a gap in this function. claim_kind only changes
# which bucket a citation-correctness measurement counts a claim into
# afterward; it has no business inside a function that decides whether one
# specific claim is currently grounded.
# TODO(human): implement enforce_claim_grounding.
#
# Steps (plain-English, not code):
#   1. If `claim.is_factual` is False: the claim is narrative, not a
#      checkable assertion - return GroundingResult(status="not_required",
#      reason=...). This is the ONLY thing allowed to produce
#      "not_required". Do not let which section the claim came from
#      influence this - a factual claim in "Company Overview" (the one
#      template with no pre-gated approved data behind it) must be judged
#      by exactly the same rule as a factual claim anywhere else. That's
#      the specific edge case this function has to get right: it would be
#      easy to accidentally treat "Company Overview" as inherently
#      narrative and skip real enforcement for it, which is exactly the
#      gap an ungrounded factual claim would slip through.
#   2. If `claim.is_factual` is True and `resolved_evidence_link_ids` is
#      empty: return GroundingResult(status="unsupported", reason=...).
#      E7's own rule: an unsupported factual claim stays VISIBLE with this
#      status, it is never silently dropped or downgraded to
#      "not_required" instead.
#   3. If `claim.claim_type == "compliance"` and `resolved_requirement_ids`
#      is non-empty: look up each resolved requirement's status in
#      `compliance_status_by_requirement` (a dict; a requirement_id missing
#      from it means no approved compliance decision exists for it yet -
#      treat that the same as a non-affirmative status, not as "no
#      opinion"). If ANY resolved requirement's status is not in
#      `_AFFIRMATIVE_COMPLIANCE_STATUSES` (imported at module level -
#      {"fully_compliant", "partially_compliant"}), the claim is asserting
#      a compliance position the tender's own approved decision doesn't
#      actually hold - return GroundingResult(status="needs_review",
#      reason=...) explaining which requirement's compliance status
#      disagrees, REGARDLESS of how much evidence the claim cites. This is
#      the "compliance position mismatch flagged" test - a claim cannot be
#      "grounded" just because it cites real evidence if what it's
#      actually claiming contradicts the tender's own recorded decision.
#   4. Otherwise (factual, has evidence, and no compliance-position
#      conflict): return GroundingResult(status="grounded", reason=...)
#      naming how many evidence items backed it.
#
# What's already available to use:
#   - `claim: ProposalClaimDraft` - has .is_factual (bool), .claim_type
#     (one of "capability"/"experience"/"team"/"compliance"/"commercial"/
#     "other"), .claim_text.
#   - `resolved_requirement_ids: list[uuid.UUID]` - the claim's
#     requirement_refs labels already resolved to real requirement rows
#     (unresolvable labels already dropped by the caller).
#   - `resolved_evidence_link_ids: list[uuid.UUID]` - same, for
#     evidence_refs.
#   - `compliance_status_by_requirement: dict[uuid.UUID, str]` - every
#     requirement in this tender with an approved compliance_entries row,
#     mapped to that entry's .status.
#   - `_AFFIRMATIVE_COMPLIANCE_STATUSES` - the frozenset defined above this
#     function.
#
# Why this is worth writing by hand: this is the one place PRD 8.5's
# invariant (a factual claim in a proposal never counts as grounded without
# valid evidence behind it) and E7's compliance-position rule stop
# being something the model might get right and become a fact about what
# proposal_claims.grounding_status actually persists. Get step 1 wrong and
# an entire section of the proposal (Company Overview) becomes an
# unenforced back door for ungrounded claims; get step 3 wrong and a
# well-evidenced claim can still assert something the tender's own
# compliance record disagrees with, undetected.
def enforce_claim_grounding(
    claim: GroundableClaim,
    resolved_requirement_ids: list[uuid.UUID],
    resolved_evidence_link_ids: list[uuid.UUID],
    compliance_status_by_requirement: dict[uuid.UUID, str],
) -> GroundingResult:
    if not claim.is_factual:
        return GroundingResult(
            status="not_required",
            reason="Narrative claims do not require factual evidence.",
        )
    if not resolved_evidence_link_ids:
        return GroundingResult(
            status="unsupported",
            reason="Factual claim has no resolved supporting evidence.",
        )
    if claim.claim_type == "compliance" and resolved_requirement_ids:
        for requirement_id in resolved_requirement_ids:
            requirement_status = compliance_status_by_requirement.get(requirement_id)

            if requirement_status not in _AFFIRMATIVE_COMPLIANCE_STATUSES:
                return GroundingResult(
                    status="needs_review",
                    reason=(
                        f"Compliance claim references requirement {requirement_id} "
                        f"with non-affirmative status {requirement_status!r}."
                    ),
                )
    return GroundingResult(
        status="grounded",
        reason=(
            f"{len(resolved_evidence_link_ids)} number of evidence items support the audit record."
        ),
    )


# ----------------------------------------------------------------------
# Persistence (E7: "Persist section and claims transactionally")
# ----------------------------------------------------------------------


async def materialize_claim_links(
    prepared: list[PreparedFact], claim: ProposalClaimDraft
) -> tuple[list[uuid.UUID], list[uuid.UUID], list[uuid.UUID]]:
    """Resolves the LLM's cited labels back to real ids, skipping any label
    that isn't in this section's own prepared fact list - a label from
    another section's context (or an invented one) never resolves, the same
    "skip rather than fabricate" posture materialize_evidence already
    established. This is also why "evidence from another organization" is
    structurally rejected: prepared is built fresh per section from only
    this tender's own already-approved rows, so there is no real id a
    cross-org label could ever resolve to.
    """
    by_label = {p.label: p for p in prepared}
    requirement_ids: list[uuid.UUID] = []
    for label in claim.requirement_refs:
        fact = by_label.get(label)
        if fact is not None and fact.requirement_id is not None:
            requirement_ids.append(fact.requirement_id)
    evidence_ids: list[uuid.UUID] = []
    for label in claim.evidence_refs:
        fact = by_label.get(label)
        if fact is not None and fact.evidence_link_id is not None:
            evidence_ids.append(fact.evidence_link_id)
    employee_ids: list[uuid.UUID] = []
    for label in claim.employee_refs:
        fact = by_label.get(label)
        if fact is not None and fact.employee_knowledge_item_id is not None:
            employee_ids.append(fact.employee_knowledge_item_id)
    return requirement_ids, evidence_ids, employee_ids


async def persist_section_and_claims(
    tender_id: uuid.UUID,
    section_name: str,
    draft: ProposalSectionDraft,
    prepared: list[PreparedFact],
    compliance_status_by_requirement: dict[uuid.UUID, str],
) -> ProposalSection:
    """Transactional per E7. Idempotent at the claim level via
    proposal_claims' own UNIQUE(section_id, content_fingerprint) - a retry
    that reproduces the same claim text reuses the existing row. Section
    versioning: reuse the latest version in place while it is still
    'draft' (an automated retry, nothing human-touched yet); once a
    section's latest version has moved to 'review'/'approved', a re-draft
    creates version+1 instead, leaving the reviewed/approved row untouched -
    the "auditable before/after" half of E7's own versioning rule. Bumps
    tenders.state_version once when this call changed the graph: a section
    created (or a new version), a claim created or regrounded, or a claim
    link added (plan item 95, which added the section and link cases); not on
    a pure no-op retry, and not for a draft's rewritten content.
    """
    async with UnitOfWork() as uow:
        tender = await uow.tenders.get(tender_id)
        if tender is None:
            raise TenderNotFoundError()

        # graph_changed (plan item 95): a new section node (version 1, or a
        # new version after review) or a new or regrounded claim or claim
        # link. Rewriting a draft section's content is not projected.
        graph_changed = False
        existing_section = await uow.proposal.get_latest_proposal_section(tender_id, section_name)
        rewritten = None
        if existing_section is not None and existing_section.status == "draft":
            # Plan item 59: rewritten only while still a draft, judged by the
            # UPDATE itself. A person's edit that moved it to review after the
            # read above makes this None, and the re-draft becomes a new
            # version below, as for a section already in review: the edit
            # stays, the earlier version.
            rewritten = await uow.proposal.rewrite_draft_section(existing_section.id, draft.content)
        if rewritten is not None:
            section = rewritten
        elif existing_section is None:
            section = await uow.proposal.create_proposal_section(
                tender_id=tender_id, section_name=section_name, content=draft.content, version=1
            )
            graph_changed = True
        else:
            section = await uow.proposal.create_proposal_section(
                tender_id=tender_id,
                section_name=section_name,
                content=draft.content,
                version=existing_section.version + 1,
            )
            graph_changed = True

        for claim_draft in draft.claims:
            requirement_ids, evidence_ids, employee_ids = await materialize_claim_links(
                prepared, claim_draft
            )

            fingerprint = _fingerprint(
                str(section.id), claim_draft.claim_text, claim_draft.claim_type
            )
            existing_claim = await uow.proposal.get_proposal_claim_by_fingerprint(
                section.id, fingerprint
            )
            claim: ProposalClaim
            if existing_claim is None:
                # A new claim is grounded on this draft's own facts: the
                # evidence the run gathered for the section when it began.
                grounding = enforce_claim_grounding(
                    claim_draft, requirement_ids, evidence_ids, compliance_status_by_requirement
                )
                claim = await uow.proposal.create_proposal_claim(
                    section_id=section.id,
                    claim_text=claim_draft.claim_text,
                    claim_type=claim_draft.claim_type,
                    is_factual=claim_draft.is_factual,
                    claim_kind=claim_draft.claim_kind,
                    grounding_status=grounding.status,
                    content_fingerprint=fingerprint,
                )
                graph_changed = True
            else:
                # Plan item 59, D7: the claim is read again locked, so a
                # regrounding committing meanwhile is waited for, not lost.
                # An existing claim is reached only through the in-place
                # rewrite above, which holds the section's lock, so claims are
                # taken in the draft's order after the section and before the
                # bump below; a regrounding holds one claim per transaction.
                locked = await uow.proposal.get_proposal_claim_for_update(existing_claim.id)
                if locked is None:
                    raise ProposalClaimNotFoundError()
                claim = locked
                # Plan item 59, D8 (PR 22): is_factual is not in the
                # fingerprint, so a draft that now calls a stored narrative
                # claim factual must not be grounded as narrative. The flag
                # is the stored value or the draft's: narrative to factual,
                # never back, so a claim once factual keeps asking for
                # evidence. It is on the claim's graph node, so a change
                # bumps. The other columns the key leaves out change nothing
                # a claim must prove (claim_kind, grounding_status, recomputed
                # below, and identity).
                if claim_draft.is_factual and not claim.is_factual:
                    claim = await uow.proposal.update_proposal_claim(claim.id, is_factual=True)
                    graph_changed = True

            for requirement_id in requirement_ids:
                if await uow.proposal.link_claim_requirement(claim.id, requirement_id):
                    graph_changed = True
            for evidence_link_id in evidence_ids:
                if await uow.proposal.link_claim_evidence(claim.id, evidence_link_id):
                    graph_changed = True
            for employee_id in employee_ids:
                if await uow.proposal.link_claim_employee(claim.id, employee_id):
                    graph_changed = True

            if existing_claim is not None:
                # D7: an existing claim is regrounded here, under its lock and
                # after this draft's citations became its links, from the
                # evidence and compliance as they are now: reground_claim's
                # computation. This draft's facts were gathered when its run
                # began, so its own answer could be older than a regrounding
                # that committed meanwhile; this way the last writer also
                # grounded last.
                grounding, _ = await _ground_persisted_claim(uow, claim, tender.id)
                if claim.grounding_status != grounding.status:
                    claim = await uow.proposal.update_proposal_claim(
                        claim.id, grounding_status=grounding.status
                    )
                    graph_changed = True

        if graph_changed:
            # Part C's State-version invariant: "proposal claim change" is
            # one of the listed graph-relevant mutations.
            await uow.tenders.bump_state_version(tender.id)
        await uow.commit()
        return section


# ----------------------------------------------------------------------
# Full per-tender drafting pipeline
# ----------------------------------------------------------------------


async def draft_proposal_for_tender(
    client: LLMClient,
    model: str,
    tender_id: uuid.UUID,
    workflow_run_id: uuid.UUID | None = None,
    task_id: uuid.UUID | None = None,
    operation_id: uuid.UUID | None = None,
) -> list[ProposalSection]:
    """The full pipeline: for every section template that has grounding
    data (or is always_on), build its grounded context, draft it, enforce
    the claim invariant, and persist. Mirrors evaluate_compliance_for_
    requirement / extract_and_persist_roles's own "one function assembles
    the whole call chain" shape.
    """
    async with UnitOfWork() as uow:
        compliance_status = await _compliance_status_by_requirement(uow, tender_id)

    sections: list[ProposalSection] = []
    for template in SECTION_TEMPLATES:
        async with UnitOfWork() as uow:
            prepared = await _build_grounded_context(uow, tender_id, template)

        if not prepared and not template.always_on:
            # Mirrors R2 §B2.2's own precedent (commercial analysis skipped
            # tender-wide when no supported pricing documents exist): no
            # underlying approved facts, no LLM call, no section row.
            continue

        facts = to_llm_facts(prepared)
        draft = await draft_section(
            client,
            model,
            template.name,
            template.guidance,
            facts,
            tender_id,
            workflow_run_id=workflow_run_id,
            task_id=task_id,
            operation_id=operation_id,
        )
        section = await persist_section_and_claims(
            tender_id, template.name, draft, prepared, compliance_status
        )
        sections.append(section)
    return sections


# ----------------------------------------------------------------------
# Human review / editing (G10)
# ----------------------------------------------------------------------


async def list_proposal_sections_for_tender(tender_id: uuid.UUID) -> list[ProposalSection]:
    async with UnitOfWork() as uow:
        return await uow.proposal.list_proposal_sections_for_tender(tender_id)


async def list_claims_for_section(section_id: uuid.UUID) -> list[ProposalClaim]:
    """B13 addition: the repository method (`list_proposal_claims_for_
    section`) has existed since B9, but nothing above it ever exposed a way
    to discover a section's claim ids - Part G's own G10 never documented a
    list-claims route, and get_proposal_trace needs a claim_id handed to it
    rather than discovering one. Screen 13 needs exactly this list to let a
    human click a claim into its trace (screen 16), so it's wired the rest
    of the way here rather than left as a repository-only capability.
    """
    async with UnitOfWork() as uow:
        return await uow.proposal.list_proposal_claims_for_section(section_id)


async def update_section_content(
    section_id: uuid.UUID, content: str, actor_user_id: uuid.UUID
) -> ProposalSection:
    """G10's PATCH /proposal/sections/{section_id} - a human directly
    editing drafted content. Always audited, mirrors override_compliance_
    entry's shape. Does not touch claims or grounding_status - editing the
    prose is not the same act as re-grounding it, and a human's edit is not
    itself a new LLM draft to re-run enforce_claim_grounding against.
    """
    async with UnitOfWork() as uow:
        # Plan item 59, D5: locked before "before" is taken. Lock order: the
        # section, then its bid's tender (the bump), as a re-draft's
        # persist_section_and_claims takes them.
        section = await uow.proposal.get_proposal_section_for_update(section_id)
        if section is None:
            raise ProposalSectionNotFoundError()
        tender = await uow.tenders.get(section.tender_id)
        if tender is None:
            raise TenderNotFoundError()

        before = {"content": section.content, "status": section.status}
        # PR 52 (migration 056): who last edited this row and when, the
        # one writer of both. A redraft is a new row with neither.
        updated = await uow.proposal.update_proposal_section(
            section_id,
            content=content,
            status="review",
            last_edited_by=actor_user_id,
            last_edited_at=datetime.now(UTC),
        )
        # The section's status is on its graph node; its content is not
        # (plan item 95). A first edit moves a draft to review.
        if before["status"] != updated.status:
            await uow.tenders.bump_state_version(tender.id)
        await uow.audit.create(
            organization_id=tender.organization_id,
            actor_type="user",
            actor_id=str(actor_user_id),
            action="proposal_section_edit",
            tender_id=tender.id,
            target_type="proposal_section",
            target_id=section_id,
            before=before,
            after={"content": updated.content, "status": updated.status},
        )
        await uow.commit()
        return updated


# ----------------------------------------------------------------------
# Traceability (G10: GET /proposal/claims/{claim_id}/trace)
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class ClaimEvidenceTraceEntry:
    evidence_link_id: uuid.UUID
    source_kind: str
    excerpt: str | None
    verified: bool
    validity_status: str
    knowledge_item_id: uuid.UUID | None
    knowledge_item_title: str | None
    document_id: uuid.UUID | None
    document_filename: str | None


@dataclass(frozen=True)
class ProposalClaimTrace:
    claim_id: uuid.UUID
    claim_text: str
    claim_type: str
    is_factual: bool
    claim_kind: str
    grounding_status: str
    section_id: uuid.UUID
    section_name: str
    requirement_ids: list[uuid.UUID]
    employee_knowledge_item_ids: list[uuid.UUID]
    evidence: list[ClaimEvidenceTraceEntry]
    # Re-derived at view time from the claim's own section, reusing exactly
    # the same _build_grounded_context call the drafting node made (not a
    # second, potentially-diverging copy of its scoping logic) - what's
    # CURRENTLY in scope for this section, after whatever
    # approvals/validity changes happened since drafting ran. Not a record
    # of what was true when the model ran, and not filtered to a "relevant"
    # claim_type either - evidence_links.source_kind and
    # proposal_claims.claim_type are unrelated vocabularies with no mapping
    # between them (see KNOWN_LIMITATIONS.md). Excludes anything already in
    # `evidence` above, so cited and in-scope-but-uncited never overlap.
    currently_in_scope_evidence: list[ClaimEvidenceTraceEntry]
    # False for "Company Overview" (SECTION_TEMPLATES' one template that's
    # deliberately never data-gated - KNOWN_LIMITATIONS.md's "[B9] Section
    # templates are an interpretation" entry) and for any section name that
    # doesn't match a known template. Lets the drawer render "this section
    # isn't data-gated" instead of an unexplained empty list.
    section_is_data_gated: bool


async def _resolve_evidence_trace_entry(
    uow: UnitOfWork, evidence_link_id: uuid.UUID
) -> ClaimEvidenceTraceEntry | None:
    link = await uow.compliance.get_evidence_link(evidence_link_id)
    if link is None:
        return None
    knowledge_item = None
    if link.knowledge_item_id is not None:
        knowledge_item = await uow.knowledge.get_knowledge_item(link.knowledge_item_id)
    # Plan items 89 and 91: a link with a knowledge item shows that item
    # judged now (core/evidence_validity.py), the judgment readiness, the
    # evidence filter and the compliance trace make, so this view never says
    # Valid for a link readiness rejects. A document excerpt shows its stored
    # values.
    verified, validity_status = link.verified, link.validity_status
    if link.knowledge_item_id is not None:
        live = (await uow.knowledge.item_validity([link.knowledge_item_id], today_utc()))[
            link.knowledge_item_id
        ]
        verified, validity_status = live.verified, live.validity_status

    document_id = None
    document_filename = None
    if link.source_chunk_id is not None:
        chunk = await uow.documents.get_chunk(link.source_chunk_id)
        if chunk is not None:
            document_id = chunk.document_id
            document = await uow.documents.get(chunk.document_id)
            if document is not None:
                document_filename = document.filename

    return ClaimEvidenceTraceEntry(
        evidence_link_id=link.id,
        source_kind=link.source_kind,
        excerpt=link.excerpt,
        verified=verified,
        validity_status=validity_status,
        knowledge_item_id=link.knowledge_item_id,
        knowledge_item_title=knowledge_item.title if knowledge_item else None,
        document_id=document_id,
        document_filename=document_filename,
    )


async def get_proposal_trace(claim_id: uuid.UUID) -> ProposalClaimTrace:
    """B9's own build-list wording, walked literally: claim -> evidence ->
    source, plus the requirement(s) and employee(s) the claim cites. Same
    per-evidence-link resolution shape as get_compliance_trace.

    Also answers the question B9's own citation-correctness measurement
    couldn't: for an unsupported claim, was evidence thin, or did evidence
    exist and simply go uncited? currently_in_scope_evidence re-runs
    _build_grounded_context for the claim's own section - the exact
    function the drafting node called - rather than a parallel guess at
    what "available" should mean.
    """
    async with UnitOfWork() as uow:
        claim = await uow.proposal.get_proposal_claim(claim_id)
        if claim is None:
            raise ProposalClaimNotFoundError()
        section = await uow.proposal.get_proposal_section(claim.section_id)
        if section is None:
            raise ProposalSectionNotFoundError()

        requirement_links = await uow.proposal.list_requirements_for_claim(claim.id)
        employee_links = await uow.proposal.list_employees_for_claim(claim.id)
        evidence_links = await uow.proposal.list_evidence_for_claim(claim.id)

        cited_evidence_ids: set[uuid.UUID] = set()
        evidence_entries: list[ClaimEvidenceTraceEntry] = []
        for link_row in evidence_links:
            entry = await _resolve_evidence_trace_entry(uow, link_row.evidence_link_id)
            if entry is None:
                continue
            cited_evidence_ids.add(entry.evidence_link_id)
            evidence_entries.append(entry)

        template = next((t for t in SECTION_TEMPLATES if t.name == section.section_name), None)
        section_is_data_gated = template is not None and template.name != "Company Overview"
        currently_in_scope_entries: list[ClaimEvidenceTraceEntry] = []
        if template is not None:
            facts = await _build_grounded_context(uow, section.tender_id, template)
            in_scope_ids = {
                f.evidence_link_id
                for f in facts
                if f.kind == "evidence" and f.evidence_link_id is not None
            }
            for link_id in in_scope_ids - cited_evidence_ids:
                entry = await _resolve_evidence_trace_entry(uow, link_id)
                if entry is not None:
                    currently_in_scope_entries.append(entry)

    return ProposalClaimTrace(
        claim_id=claim.id,
        claim_text=claim.claim_text,
        claim_type=claim.claim_type,
        is_factual=claim.is_factual,
        claim_kind=claim.claim_kind,
        grounding_status=claim.grounding_status,
        section_id=section.id,
        section_name=section.section_name,
        requirement_ids=[r.requirement_id for r in requirement_links],
        employee_knowledge_item_ids=[e.employee_knowledge_item_id for e in employee_links],
        evidence=evidence_entries,
        currently_in_scope_evidence=currently_in_scope_entries,
        section_is_data_gated=section_is_data_gated,
    )


# ----------------------------------------------------------------------
# Reanalysis (B14): re-grounding an already-persisted claim
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class RegroundingResult:
    status: str
    reason: str
    evidence_link_ids_considered: list[uuid.UUID]


async def _ground_persisted_claim(
    uow: UnitOfWork, claim: ProposalClaim, tender_id: uuid.UUID
) -> tuple[GroundingResult, list[uuid.UUID]]:
    """A persisted claim grounded now: against every link it has, its
    evidence filtered by what counts today (_prepare_evidence_facts) and its
    requirements by their compliance status now. Returns the grounding and
    the evidence links it counted. The one computation both writers of
    grounding_status use for an existing claim: reground_claim, and a
    re-draft that finds the claim again (plan item 59, D7), so whichever of
    the two writes last under the claim's lock also grounded last."""
    requirement_links = await uow.proposal.list_requirements_for_claim(claim.id)
    resolved_requirement_ids = [r.requirement_id for r in requirement_links]

    linked_evidence = await uow.proposal.list_evidence_for_claim(claim.id)
    candidate_links: list[EvidenceLink] = []
    for link_row in linked_evidence:
        link = await uow.compliance.get_evidence_link(link_row.evidence_link_id)
        if link is not None:
            candidate_links.append(link)
    still_valid = await _prepare_evidence_facts(
        uow, candidate_links, seen_evidence_ids=set(), start_index=1
    )
    resolved_evidence_link_ids = [
        fact.evidence_link_id for fact in still_valid if fact.evidence_link_id is not None
    ]

    compliance_status = await _compliance_status_by_requirement(uow, tender_id)

    grounding = enforce_claim_grounding(
        claim, resolved_requirement_ids, resolved_evidence_link_ids, compliance_status
    )
    return grounding, resolved_evidence_link_ids


async def reground_claim(uow: UnitOfWork, claim_id: uuid.UUID) -> RegroundingResult:
    """Re-runs enforce_claim_grounding for an already-persisted claim against
    CURRENT evidence/compliance state, instead of the draft-time snapshot
    persist_section_and_claims used when the claim was first written.

    No ProposalClaimDraft reconstruction needed, and none is attempted:
    enforce_claim_grounding only ever reads .is_factual/.claim_type off its
    first argument (never claim_text/requirement_refs/evidence_refs, which
    belong to materialize_claim_links, a separate function called once, only
    at draft time) - both are real columns on the persisted ProposalClaim
    row already, copied across verbatim when the row was created. Passing
    the real row straight through is correct, not an approximation of a
    draft.

    What genuinely needs re-deriving is narrower: which of the claim's
    linked evidence is still verified/valid (_prepare_evidence_facts' own
    check, reused here rather than re-implemented, so there is exactly one
    place "what counts as offerable evidence" is decided - see that
    function's own docstring and KNOWN_LIMITATIONS.md's "a reader trusts a
    column its writer never keeps current" standing pattern for why a
    second copy of this filter would be a real risk, not a style
    preference), and each linked requirement's current compliance status
    (_compliance_status_by_requirement, the same function draft-time
    grounding already uses).

    Writes back grounding_status only when it actually changed, mirroring
    persist_section_and_claims's own materially_changed gate - a
    regrounding call against unchanged evidence is a no-op write, not a
    forced update. Bumps tenders.state_version when it writes (plan item 95:
    grounding_status is on the claim's graph node, and the graph's
    unsupported_grounded_claim check reads it); the reanalysis job re-projects
    after its regrounds, so its own graph ends current. Emits nothing itself:
    B14's reanalysis job (the caller) owns the outbox write, using
    evidence_link_ids_considered below to record what this call actually saw -
    the free instrument this project's own citation-correctness
    investigation has been missing since B9/B12.

    Plan item 59, D6: the claim is read locked, before its grounding_status
    is compared, so a second regrounding of it (another reanalysis job)
    waits for the first, reads its status and grounds against the evidence
    as it is after it. Lock order: the claim, then its bid's tender (the
    bump), as persist_section_and_claims takes them.
    """
    claim = await uow.proposal.get_proposal_claim_for_update(claim_id)
    if claim is None:
        raise ProposalClaimNotFoundError()
    section = await uow.proposal.get_proposal_section(claim.section_id)
    if section is None:
        raise ProposalSectionNotFoundError()

    grounding, resolved_evidence_link_ids = await _ground_persisted_claim(
        uow, claim, section.tender_id
    )

    if claim.grounding_status != grounding.status:
        await uow.proposal.update_proposal_claim(claim_id, grounding_status=grounding.status)
        await uow.tenders.bump_state_version(section.tender_id)

    return RegroundingResult(
        status=grounding.status,
        reason=grounding.reason,
        evidence_link_ids_considered=resolved_evidence_link_ids,
    )
