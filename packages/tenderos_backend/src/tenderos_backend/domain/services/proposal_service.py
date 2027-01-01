import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Protocol

from tenderos_backend.agents.llm.client import LLMClient
from tenderos_backend.agents.proposal.draft_section import GroundedFactRef, draft_section
from tenderos_backend.agents.schemas.proposal import (
    PositionedClaimDraft,
    ProposalClaimDraft,
    ProposalSectionDraft,
)
from tenderos_backend.core.document_kinds import TextAccess
from tenderos_backend.core.evidence_validity import REASON_MISSING, today_utc
from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.db.models.compliance import ComplianceEntry, EvidenceLink
from tenderos_backend.db.models.knowledge import Employee
from tenderos_backend.db.models.proposal import (
    CLAIM_POSITION_EDITED,
    CLAIM_POSITION_LOCATED,
    CLAIM_POSITION_NOT_LOCATED,
    ProposalClaim,
    ProposalSection,
)
from tenderos_backend.db.models.requirement import Requirement
from tenderos_backend.db.models.talent import RoleMatch
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.claim_positions import LocatedClaim, relocate_claims
from tenderos_backend.domain.services import operation_service
from tenderos_backend.domain.services.cited_sources import EvidenceSource, evidence_sources_in_uow
from tenderos_backend.domain.services.claim_regrounding import CLAIM_REGROUNDING_KIND
from tenderos_backend.domain.services.commercial_service import pricing_finding_evidence_fingerprint
from tenderos_backend.domain.team_claims import NO_PEOPLE, TeamCheck, TeamPerson, check_team_claim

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


class ClaimSpanMismatchError(Exception):
    """PR 58: a drafted claim's span does not slice its section's content to
    the claim's text. section_draft_from_answer makes that true by
    construction, so this is a bug, not a model error: persist refuses the
    whole section, writing nothing, rather than store a wrong position."""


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
        "Summarize the commercial position for this tender.",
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
# selected role_matches. Resolved pricing_findings were offered too until
# PR 58's D15: see _build_grounded_context. No fresh retrieval happens here.)
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class PreparedFact:
    """One already-approved fact offered to draft_section, carrying both
    the label the LLM sees and the real row(s) it resolves to - the single
    object both draft_section's prompt-building and this module's own
    materialize_claim_links key off of, mirroring PreparedEvidence's role in
    compliance_service.py. Exactly one of the three *_id fields is set for
    any given fact (a requirement fact, an evidence fact, or an employee
    fact never overlap).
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
    *,
    excluded_fingerprints: frozenset[str] = frozenset(),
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

    PR 58 (D15): a link whose fingerprint is in `excluded_fingerprints` is
    left out before any label is given, so the labels stay contiguous.
    _build_grounded_context passes every pricing finding's fingerprints;
    the other callers pass nothing and are unchanged.

    PR 58 (D17): the links are taken in content-fingerprint order, then id,
    not in the order the read returned them (it has no ORDER BY), so the
    labels, the prompt and its cache key do not move between two identical
    calls. The fingerprint is unique on a bid (uq_evidence_link_fingerprint).

    One of the company's money papers is offered by its name, never by its
    words (_money_paper_fact): every member reads the proposal, and few of
    them may open the accounts. A person who may can write the figure in.
    """
    live = await uow.knowledge.item_validity(
        (link.knowledge_item_id for link in links if link.knowledge_item_id is not None),
        today_utc(),
    )
    money_papers = await uow.compliance.money_papers_behind([link.id for link in links])
    prepared: list[PreparedFact] = []
    for link in sorted(links, key=lambda candidate: (candidate.content_fingerprint, candidate.id)):
        if link.content_fingerprint in excluded_fingerprints:
            continue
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
                excerpt=_money_paper_fact(money_papers[link.id])
                if link.id in money_papers
                else link.excerpt or "(no excerpt available)",
                evidence_link_id=link.id,
            )
        )
    return prepared


def _money_paper_fact(name: str) -> str:
    """What drafting is told of a money paper: that the company has it, and
    that it is proof of what stands before it in the list, where the builder
    puts each requirement ahead of its proof. It says that the words are
    missing, so the model has no gap to fill with a figure of its own. The
    name is a person's own words, and is fenced as untrusted content with the
    rest of the fact (draft_section._format_facts)."""
    return (
        f"{_collapsed(name)}. A document of the company's own, on file as proof of the "
        "requirement above. What it says is not given here."
    )


async def _facts_from_compliance(
    uow: UnitOfWork,
    tender_id: uuid.UUID,
    categories: frozenset[str],
    *,
    excluded_fingerprints: frozenset[str] = frozenset(),
) -> list[PreparedFact]:
    entries = await uow.compliance.list_compliance_entries_for_tender(tender_id)
    offered: list[tuple[Requirement, ComplianceEntry]] = []
    for entry in entries:
        if not entry.human_approved:
            continue
        requirement = await uow.requirements.get(entry.requirement_id)
        if requirement is None or requirement.category not in categories:
            continue
        # PR 58 (D16): a requirement whose source is marked is not offered,
        # whatever the reason, and neither is its entry's evidence. Its
        # source is in a state no person has looked at since (on the
        # development data, line items read from the bidder's own pricing
        # workbook before PR 47b, which the model stated as prices). A
        # person's confirm, edit or set aside clears the mark, so a confirmed
        # requirement is offered again. Drafting's only: this builder's one
        # production caller is _build_grounded_context.
        if requirement.source_marked_at is not None:
            continue
        offered.append((requirement, entry))

    # PR 58 (D17): in display-code order, then id, not in the order the read
    # returned the entries (it has no ORDER BY, and is shared, so it is not
    # changed there). Sorted after the filters and before any label, so the
    # labels run without a gap, and an evidence link two entries share goes
    # with the first in this order. Display codes sort as text, as every
    # other display-code read does (TEC-10 before TEC-2).
    offered.sort(key=lambda pair: (pair[0].display_code, pair[0].id, pair[1].id))

    prepared: list[PreparedFact] = []
    seen_evidence_ids: set[uuid.UUID] = set()
    req_i = 0
    ev_i = 0
    for requirement, entry in offered:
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
            uow,
            links,
            seen_evidence_ids,
            start_index=ev_i + 1,
            excluded_fingerprints=excluded_fingerprints,
        )
        prepared.extend(new_evidence)
        ev_i += len(new_evidence)
    return prepared


def _collapsed(text: str | None) -> str:
    """Whitespace runs as one space, the ends stripped; None as empty."""
    return " ".join((text or "").split())


def _team_fact_excerpt(employee: Employee | None, role_name: str) -> str:
    """PR 62 (D1): a selected person's fact as drafting reads it, the
    employee record's name first, then their current title, then the
    selection: "{name}, {title}, selected for role: {role}". Either part is
    left out when empty once its whitespace is collapsed, and with neither
    the person reads "Team member". No other change to the name (no
    title-casing, no transliteration): the excerpt is fenced as untrusted
    content in the prompt, so a name holding instruction-like text stays
    data. Before PR 62 the excerpt had no name and read "role unspecified"
    with no title, which read as if it were the role."""
    name = _collapsed(employee.name) if employee else ""
    title = _collapsed(employee.current_title) if employee else ""
    who = ", ".join(part for part in (name, title) if part) or "Team member"
    return f"{who}, selected for role: {role_name}"


async def _facts_from_team(
    uow: UnitOfWork,
    tender_id: uuid.UUID,
    *,
    excluded_fingerprints: frozenset[str] = frozenset(),
) -> list[PreparedFact]:
    # PR 58 (D17): roles in name order, then by their fingerprint (unique on
    # a bid, uq_role_requirement_fingerprint), then id; within a role, the
    # selected employees in name order, then by employee code, then by their
    # knowledge item's id (unique within a role, uq_role_match_candidate).
    # Not the reads' order: none of them has an ORDER BY. The match evidence
    # is ordered in _prepare_evidence_facts.
    roles = sorted(
        await uow.talent.list_role_requirements_for_tender(tender_id),
        key=lambda role: (role.role_name, role.content_fingerprint, role.id),
    )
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
        selected: list[tuple[RoleMatch, Employee | None]] = []
        for match in matches:
            if not match.human_selected:
                continue
            if match.employee_knowledge_item_id in archived:
                continue
            employee = await uow.knowledge.get_employee(match.employee_knowledge_item_id)
            selected.append((match, employee))
        selected.sort(
            key=lambda pair: (
                pair[1].name if pair[1] else "",
                (pair[1].employee_code or "") if pair[1] else "",
                pair[0].employee_knowledge_item_id,
            )
        )
        for match, employee in selected:
            emp_i += 1
            prepared.append(
                PreparedFact(
                    label=f"employee_{emp_i}",
                    kind="employee",
                    excerpt=_team_fact_excerpt(employee, role.role_name),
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
                uow,
                links,
                seen_evidence_ids,
                start_index=ev_i + 1,
                excluded_fingerprints=excluded_fingerprints,
            )
            prepared.extend(new_evidence)
            ev_i += len(new_evidence)
    return prepared


async def _pricing_finding_fingerprints(uow: UnitOfWork, tender_id: uuid.UUID) -> frozenset[str]:
    """PR 58 (D15): the fingerprint of every evidence link a pricing finding
    of this bid made or could make (commercial_service's own formula, one
    link per finding, or one per document for a cross-sheet finding), for
    every finding on the bid, counting or not."""
    finding_ids = await uow.commercial.list_every_pricing_finding_id_for_tender(tender_id)
    return frozenset(
        pricing_finding_evidence_fingerprint(finding_id, suffix)
        for finding_id in finding_ids
        for suffix in (None, "a", "b")
    )


async def _build_grounded_context(
    uow: UnitOfWork, tender_id: uuid.UUID, template: SectionTemplate
) -> list[PreparedFact]:
    """The facts one section's drafting is offered, and (through
    get_proposal_trace) what the claim trace lists as in scope for it.

    PR 58 (D15): no pricing finding, resolved or not, and no evidence link
    that is a pricing finding's (a synthetic chunk quoting its note). A
    finding is our own check of our own prices: v2's "write every fact you
    rely on as a sentence" made the model tell the buyer about them
    ("a currency mismatch ... was identified"). Commercial Summary is
    offered the bid's commercial requirements, like every other section's
    categories. Only drafting's context changes: the red team, readiness,
    the commercial gate and the pricing read still read every finding, and
    a claim that already cites a finding's link keeps it.

    PR 58 (D16): no requirement whose source is marked
    (_facts_from_compliance), for the same reason in another form: a fact
    no person has looked at since its source changed. Compliance, the red
    team and readiness still read the requirement and its entry.

    PR 58 (D17): every list is taken in a stable order (requirements by
    display code, evidence by fingerprint, roles and employees by name, each
    then by id), so the same bid gives the same labels, the same prompt and
    the same answer-cache key whatever order its rows were written in. The
    sorts are here, not in the shared reads, so no other agent's prompt moves.
    """
    if template.name == "Company Overview":
        return []
    excluded = await _pricing_finding_fingerprints(uow, tender_id)
    if template.name == "Proposed Team":
        return await _facts_from_team(uow, tender_id, excluded_fingerprints=excluded)
    return await _facts_from_compliance(
        uow,
        tender_id,
        _COMPLIANCE_CATEGORIES_BY_SECTION[template.name],
        excluded_fingerprints=excluded,
    )


async def _compliance_status_by_requirement(
    uow: UnitOfWork, tender_id: uuid.UUID
) -> dict[uuid.UUID, str]:
    entries = await uow.compliance.list_compliance_entries_for_tender(tender_id)
    return {entry.requirement_id: entry.status for entry in entries if entry.human_approved}


async def _team_people_in_uow(uow: UnitOfWork, tender_id: uuid.UUID) -> dict[uuid.UUID, TeamPerson]:
    """PR 62 (D2): everyone with a role match on the bid, as the team check
    reads them now: the employee record's name and current title, the roles
    in scope they are selected for, and whether their knowledge item counts
    today (core/evidence_validity: active, in date, profile verified; an
    archived person never counts). Two reads for the whole bid. The one
    reader of people for the check, at drafting, regrounding and the
    trace, so the three agree."""
    rows = await uow.talent.matches_with_people_for_tender(tender_id)
    selected_roles: dict[uuid.UUID, set[str]] = {}
    employees: dict[uuid.UUID, Employee | None] = {}
    for item_id, role_name, selected, employee in rows:
        roles = selected_roles.setdefault(item_id, set())
        if selected:
            roles.add(role_name)
        employees[item_id] = employee
    judged = await uow.knowledge.item_validity(selected_roles, today_utc())
    people: dict[uuid.UUID, TeamPerson] = {}
    for item_id, roles in selected_roles.items():
        employee = employees[item_id]
        validity = judged.get(item_id)
        counts = validity is not None and validity.counts
        people[item_id] = TeamPerson(
            knowledge_item_id=item_id,
            name=employee.name if employee else "",
            title=employee.current_title if employee else None,
            selected_roles=tuple(sorted(roles)),
            counts=counts,
            not_counting_reason=None
            if counts
            else (validity.reason if validity is not None else REASON_MISSING),
        )
    return people


async def _stored_excerpts(uow: UnitOfWork, links: list[EvidenceLink]) -> list[str]:
    """The stored excerpts of these evidence links, for the team check's
    vocabulary. The caller passes only links that count now (drafting's
    offered facts, regrounding's still-valid ones). A link with no excerpt
    gives nothing: the prompt's "(no excerpt available)" stand-in is not a
    fact. Nor does a money paper's: the model was never given it
    (_prepare_evidence_facts)."""
    money_papers = await uow.compliance.money_papers_behind([link.id for link in links])
    return [link.excerpt for link in links if link.excerpt and link.id not in money_papers]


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
#
# PR 62 (D2): `team` is domain/team_claims.check_team_claim's result for the
# claim, computed by the caller (it needs the bid's people and the cited
# evidence's excerpts, which this function, being pure, cannot read).
# Required and keyword-only, so no caller can ground a claim without having
# asked whether it is about a person. After the narrative branch:
#   - a claim with no person (none cited, none named) goes on as before;
#   - a claim whose person is not on the bid, not selected or does not count
#     now is unsupported, whatever evidence it cites;
#   - a claim with one person is backed by their record and selection when
#     every word is (record_checked, no unbacked words), with or without
#     evidence, and is unsupported otherwise: citing evidence does not let a
#     sentence say more about a person than the record and the evidence do;
#   - a claim with two or more people is not checked against the record and
#     goes on as before, so it needs cited evidence that counts.
# The compliance-position check then runs for every basis.
#
# PR 63: that check reads `compliance_status_by_requirement`, so a stored
# claim's answer moves when an entry's status or approval, a requirement's
# scope, or a merge or split changes. Each of those writes queues the bid's
# claim_regrounding operation (domain/services/claim_regrounding.py), which
# calls this again for every current factual claim citing a requirement;
# until then the sign-off is refused. Drafting passes a map read when its
# run began; persist_section_and_claims reads it again after its bump and
# queues the same operation when it changed. Nothing else it reads is a
# compliance write: a cited link's own validity changing still regrounds
# only through a reanalysis or a re-draft.
def enforce_claim_grounding(
    claim: GroundableClaim,
    resolved_requirement_ids: list[uuid.UUID],
    resolved_evidence_link_ids: list[uuid.UUID],
    compliance_status_by_requirement: dict[uuid.UUID, str],
    *,
    team: TeamCheck,
) -> GroundingResult:
    if not claim.is_factual:
        return GroundingResult(
            status="not_required",
            reason="Narrative claims do not require factual evidence.",
        )
    record_backed = False
    if team.people:
        if team.failing_people:
            reasons = ", ".join(sorted({reason for _, reason in team.failing_people}))
            return GroundingResult(
                status="unsupported",
                reason=(
                    f"{len(team.failing_people)} of the {len(team.people)} people this claim "
                    f"cites or names do not back it now ({reasons})."
                ),
            )
        if team.record_checked:
            if team.unbacked_words:
                return GroundingResult(
                    status="unsupported",
                    reason=(
                        f"{len(team.unbacked_words)} words of this claim are not in the "
                        "person's record, their selection on this bid or its cited evidence."
                    ),
                )
            record_backed = True
    if not record_backed and not resolved_evidence_link_ids:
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
    if record_backed:
        return GroundingResult(
            status="grounded",
            reason=(
                "Every word is backed by the named person's record, their selection on "
                f"this bid or {len(resolved_evidence_link_ids)} cited evidence items."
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


def _drafted_position(
    content: str, claim_draft: ProposalClaimDraft
) -> tuple[str, int | None, int | None]:
    """PR 58 (D1, D4): the position a drafted claim is stored with, as
    (position_status, span_start, span_end). A PositionedClaimDraft (every
    claim draft_section returns) is located, once its span is checked to
    slice the section's stored content to exactly its text, in code points.
    A plain ProposalClaimDraft gave no span: not_located."""
    if not isinstance(claim_draft, PositionedClaimDraft):
        return CLAIM_POSITION_NOT_LOCATED, None, None
    start, end = claim_draft.span_start, claim_draft.span_end
    if start < 0 or content[start:end] != claim_draft.claim_text:
        raise ClaimSpanMismatchError(
            f"a claim's span [{start}, {end}) does not slice its section's "
            f"content ({len(content)} code points) to the claim's text"
        )
    return CLAIM_POSITION_LOCATED, start, end


async def persist_section_and_claims(
    tender_id: uuid.UUID,
    section_name: str,
    draft: ProposalSectionDraft,
    prepared: list[PreparedFact],
    compliance_status_by_requirement: dict[uuid.UUID, str],
    in_place_only: bool = False,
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

    PR 58: each claim is stored with its place in the section's content
    (_drafted_position), and a claim already on the row is moved to its new
    place. A sentence the draft repeats word for word is one claim (one
    fingerprint), placed at its first occurrence (D1). After an in-place
    rewrite, every live claim of the row the draft no longer returns is
    retired (D6), and one it returns again is revived; either bumps, since
    the claim leaves or rejoins the graph. A move alone does not: a span is
    not on the graph. Lock order: the section (the rewrite's UPDATE), the
    draft's claims in draft order, the retired claims, then the bid, then
    (PR 63) the bid's claim_regrounding operation when one is requested.

    PR 63: after the bump, the answers are read again. When a new factual
    claim citing a requirement was grounded on `compliance_status_by_
    requirement` and the answers read now differ from it, a claim_regrounding
    check is requested in this transaction (see the comment at the bump).

    PR 59 (B10, D13): `in_place_only`, on a Final check send-back, never
    makes version + 1. When the section exists and could not be rewritten in
    place (a person edited or approved it, here judged by the conditional
    UPDATE, so an edit that landed while the send-back's drafting call ran
    is caught too), nothing is written and the person's section is returned
    as it is. A section with no row yet is still created at version 1:
    there is no person's work in it to keep.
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
        if in_place_only and existing_section is not None and rewritten is None:
            # D13: kept. Nothing has been written in this transaction. Read
            # again: an edit that beat the UPDATE above left the row read
            # before it saying 'draft'.
            await uow.session.refresh(existing_section)
            return existing_section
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

        # PR 62 (D2): the bid's people, read once for the whole section.
        people_on_bid = await _team_people_in_uow(uow, tender_id)

        # PR 58: the fingerprints this draft returns, for the first-occurrence
        # rule and for retiring the rest after an in-place rewrite.
        drafted_fingerprints: set[str] = set()
        # PR 63: whether a new factual claim citing a requirement was grounded
        # on the caller's map (the answers as the run read them when it began).
        grounded_on_given_answers = False
        for claim_draft in draft.claims:
            requirement_ids, evidence_ids, employee_ids = await materialize_claim_links(
                prepared, claim_draft
            )
            # PR 62 (D2): the team check on this draft's own citations. The
            # evidence ids are this section's offered facts, which counted
            # when the context was built.
            team = check_team_claim(
                claim_draft.claim_text,
                cited=employee_ids,
                people_on_bid=people_on_bid,
                evidence_excerpts=await _stored_excerpts(
                    uow, await uow.compliance.get_evidence_links(evidence_ids)
                ),
            )

            fingerprint = _fingerprint(
                str(section.id), claim_draft.claim_text, claim_draft.claim_type
            )
            first_occurrence = fingerprint not in drafted_fingerprints
            drafted_fingerprints.add(fingerprint)
            position_status, span_start, span_end = _drafted_position(section.content, claim_draft)
            existing_claim = await uow.proposal.get_proposal_claim_by_fingerprint(
                section.id, fingerprint
            )
            claim: ProposalClaim
            if existing_claim is None:
                # A new claim is grounded on this draft's own facts: the
                # evidence the run gathered for the section when it began.
                grounding = enforce_claim_grounding(
                    claim_draft,
                    requirement_ids,
                    evidence_ids,
                    compliance_status_by_requirement,
                    team=team,
                )
                if claim_draft.is_factual and requirement_ids:
                    grounded_on_given_answers = True
                claim = await uow.proposal.create_proposal_claim(
                    section_id=section.id,
                    claim_text=claim_draft.claim_text,
                    claim_type=claim_draft.claim_type,
                    is_factual=claim_draft.is_factual,
                    claim_kind=claim_draft.claim_kind,
                    grounding_status=grounding.status,
                    content_fingerprint=fingerprint,
                    position_status=position_status,
                    span_start=span_start,
                    span_end=span_end,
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
                # PR 58: the claim takes this draft's place for it, at its
                # first occurrence only (a repeat leaves the first place). A
                # retired claim returned again is revived (D6); it rejoins
                # the graph. The status, span and retired_at go in one
                # UPDATE, so the table's checks see them together.
                revived = claim.retired_at is not None
                moved = (claim.position_status, claim.span_start, claim.span_end) != (
                    position_status,
                    span_start,
                    span_end,
                )
                if first_occurrence and (revived or moved):
                    claim = await uow.proposal.update_proposal_claim(
                        claim.id,
                        position_status=position_status,
                        span_start=span_start,
                        span_end=span_end,
                        retired_at=None,
                    )
                    if revived:
                        graph_changed = True

            for requirement_id in requirement_ids:
                if await uow.proposal.link_claim_requirement(claim.id, requirement_id):
                    graph_changed = True
            for evidence_link_id in evidence_ids:
                if await uow.proposal.link_claim_evidence(claim.id, evidence_link_id):
                    graph_changed = True
            # PR 62 (D2, change 4): a person a factual claim names in full
            # counts as cited, so they are linked as cited: the graph's
            # NAMED_IN, the red team's archived and removed checks and the
            # trace then see them, and regrounding reads them as cited.
            named_only = list(team.named_only) if claim.is_factual else []
            for employee_id in [*employee_ids, *named_only]:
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

        if rewritten is not None:
            # PR 58 (D6): the in-place rewrite replaced the row's text, so a
            # live claim this draft did not return is no longer in it. Only
            # here: a new section or a new version starts with no claims of
            # its own, and an earlier version's claims stop being current by
            # being on an earlier version (D7, D10).
            if await uow.proposal.retire_claims_not_in(section.id, drafted_fingerprints):
                graph_changed = True

        if graph_changed:
            # Part C's State-version invariant: "proposal claim change" is
            # one of the listed graph-relevant mutations.
            await uow.tenders.bump_state_version(tender.id)
            # PR 63: the new claims above were grounded on the answers the
            # run read when it began. Read them again now, with the bid's
            # row held by the bump: every compliance write that bumped before
            # this one has committed (this bump waited for it), and every
            # later one waits here and queues its own check after this
            # commit. When they differ, an answer changed while the run
            # drafted, possibly after its check finished quiet, so a check
            # is requested here (bid, then operation row: the finish's
            # order). A claim found again is not re-checked here: it was
            # grounded just above on the answers as they are now, and the
            # job waits on its claim lock.
            if grounded_on_given_answers:
                answers_now = await _compliance_status_by_requirement(uow, tender.id)
                if answers_now != compliance_status_by_requirement:
                    await operation_service.request_operation_in(
                        uow, tender.organization_id, tender.id, CLAIM_REGROUNDING_KIND, None
                    )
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
    reviewer_note: str | None = None,
    before_each_call: Callable[[], Awaitable[None]] | None = None,
    in_place_only: bool = False,
) -> list[ProposalSection]:
    """The full pipeline: for every section template that has grounding
    data (or is always_on), build its grounded context, draft it, enforce
    the claim invariant, and persist. Mirrors evaluate_compliance_for_
    requirement / extract_and_persist_roles's own "one function assembles
    the whole call chain" shape.

    PR 59 (B10, D13): `reviewer_note` is a Final check send-back. A section
    whose latest version a person edited ('review') or approved ('approved')
    is kept as it is: no drafting call, no write (kept_sections lists it on
    the reopened Final check). Every other section is drafted with the note
    and written in place only (persist_section_and_claims' in_place_only),
    so a send-back never makes version + 1. The returned list holds the
    sections drafted, not the ones kept.

    PR 60 (D8): `in_place_only` is that same mode with no note: a sign-off
    redo picked at any step but Proposal redrafts on what the step changed,
    keeping what people edited or approved. A note implies it.

    PR 59 (D15): `before_each_call` is awaited before each section's
    drafting call. The drafting node passes its run check; whatever it
    raises passes through.
    """
    async with UnitOfWork() as uow:
        compliance_status = await _compliance_status_by_requirement(uow, tender_id)

    send_back = in_place_only or reviewer_note is not None
    sections: list[ProposalSection] = []
    for template in SECTION_TEMPLATES:
        if send_back:
            async with UnitOfWork() as uow:
                latest = await uow.proposal.get_latest_proposal_section(tender_id, template.name)
            if latest is not None and latest.status != "draft":
                continue
        async with UnitOfWork() as uow:
            prepared = await _build_grounded_context(uow, tender_id, template)

        if not prepared and not template.always_on:
            # Mirrors R2 §B2.2's own precedent (commercial analysis skipped
            # tender-wide when no supported pricing documents exist): no
            # underlying approved facts, no LLM call, no section row.
            continue

        facts = to_llm_facts(prepared)
        if before_each_call is not None:
            await before_each_call()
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
            reviewer_note=reviewer_note,
        )
        section = await persist_section_and_claims(
            tender_id,
            template.name,
            draft,
            prepared,
            compliance_status,
            in_place_only=send_back,
        )
        if send_back and section.status != "draft":
            # Edited while the drafting call ran: kept, as above.
            continue
        sections.append(section)
    return sections


# PR 59 (B10, D13): why a Final check send-back kept a section, by the
# status of its latest version. 'review' is the status a person's edit
# moves a draft to (update_section_content).
KEPT_SECTION_REASONS = {"review": "edited", "approved": "approved"}


async def kept_sections_in_uow(uow: UnitOfWork, tender_id: uuid.UUID) -> list[dict]:
    """The sections a Final check send-back keeps as they are, for the
    reopened Final check's payload: each section whose latest version a
    person edited or approved, as {section_id, title, reason}, in the
    templates' order. Read when the gate opens, from the rows themselves,
    so nothing about it travels in the checkpoint."""
    rows = await uow.proposal.list_proposal_sections_for_tender(tender_id)
    latest: dict[str, ProposalSection] = {}
    for row in rows:
        if row.section_name not in latest or row.version > latest[row.section_name].version:
            latest[row.section_name] = row
    order = {template.name: index for index, template in enumerate(SECTION_TEMPLATES)}
    kept = [s for s in latest.values() if s.status in KEPT_SECTION_REASONS]
    kept.sort(key=lambda s: (order.get(s.section_name, len(order)), s.section_name))
    return [
        {
            "section_id": str(s.id),
            "title": s.section_name,
            "reason": KEPT_SECTION_REASONS[s.status],
        }
        for s in kept
    ]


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


def _located(claim: ProposalClaim) -> LocatedClaim:
    """A live located claim row as the linear rule reads it.
    ck_proposal_claim_span_when_located gives every such row a span."""
    if claim.span_start is None or claim.span_end is None:
        raise ValueError("a live located claim has no span")
    return LocatedClaim(claim.span_start, claim.span_end, claim.claim_text)


async def update_section_content(
    section_id: uuid.UUID, content: str, actor_user_id: uuid.UUID
) -> ProposalSection:
    """G10's PATCH /proposal/sections/{section_id} - a human directly
    editing drafted content. Always audited, mirrors override_compliance_
    entry's shape. Does not touch claims or grounding_status - editing the
    prose is not the same act as re-grounding it, and a human's edit is not
    itself a new LLM draft to re-run enforce_claim_grounding against.

    PR 58 (D8):
    - Unchanged content on a section not in draft writes nothing (no
      content, audit row, last_edited_*, updated_at or bump) and returns the
      stored row. A draft saved unchanged still moves to review, every
      claim keeping its place.
    - Changed content moves each live located claim by the linear rule
      (domain/claim_positions.py) or clears it: span null, position_status
      'edited'. Its grounding and links are left as drafted ("not checked
      since the edit", D9).
    - Lock order: the section, its live located claims in id order, then
      the bid (the bump, only on a status change).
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

        # PR 58 (D8.1): compared with the locked stored row, as Python
        # strings. Leaving without a commit writes nothing; the row was read
        # in full under the lock, so it is returned as stored.
        if content == section.content and section.status != "draft":
            return section

        if content != section.content:
            # PR 58 (D8.3): the claims' rows are locked after the section's,
            # before anything is written.
            claims = await uow.proposal.lock_live_located_claims(section_id)
            new_starts = relocate_claims(
                section.content,
                content,
                [_located(claim) for claim in claims],
            )
            for claim, new_start in zip(claims, new_starts, strict=True):
                if new_start is None:
                    await uow.proposal.update_proposal_claim(
                        claim.id,
                        position_status=CLAIM_POSITION_EDITED,
                        span_start=None,
                        span_end=None,
                    )
                elif new_start != claim.span_start:
                    await uow.proposal.update_proposal_claim(
                        claim.id,
                        span_start=new_start,
                        span_end=new_start + len(claim.claim_text),
                    )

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
class ClaimPlace:
    """PR 58 (D11): where a claim is, for a finding that points at it. The
    span is in code points into its section row's content. For a retired
    claim the span is None and position_status is what the claim was when
    it was retired (D4), so a reader checks `retired` first. `current` is
    claim_is_current: not retired, and on the latest version of its
    section."""

    claim_id: uuid.UUID
    section_id: uuid.UUID
    section_name: str
    section_version: int
    span_start: int | None
    span_end: int | None
    position_status: str
    retired: bool
    current: bool


async def claim_places_in_uow(
    uow: UnitOfWork, claim_ids: list[uuid.UUID]
) -> dict[uuid.UUID, ClaimPlace]:
    """Each claim's place, in one query; a claim with no row is left out."""
    return {
        claim.id: ClaimPlace(
            claim_id=claim.id,
            section_id=section.id,
            section_name=section.section_name,
            section_version=section.version,
            span_start=claim.span_start,
            span_end=claim.span_end,
            position_status=claim.position_status,
            retired=claim.retired_at is not None,
            current=current,
        )
        for claim, section, current in await uow.proposal.list_claim_places(claim_ids)
    }


@dataclass(frozen=True)
class TracePerson:
    """PR 62 (D6): one person a claim cites or names, as the team check reads
    them now. `reason` is why they do not back the claim (not on the bid, not
    selected, or core/evidence_validity's missing, expired, withdrawn or
    unverified), None when they do. `cited` is False for a person found only
    by name in the text and not linked to the claim (someone matched to the
    bid since it was drafted). Name and title are what view_knowledge
    already shows every role that holds view_proposal_trace; no personal
    detail."""

    knowledge_item_id: uuid.UUID
    name: str | None
    current_title: str | None
    selected_roles: list[str]
    counts: bool
    reason: str | None
    cited: bool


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
    evidence: list[EvidenceSource]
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
    currently_in_scope_evidence: list[EvidenceSource]
    # False for "Company Overview" (SECTION_TEMPLATES' one template that's
    # deliberately never data-gated - KNOWN_LIMITATIONS.md's "[B9] Section
    # templates are an interpretation" entry) and for any section name that
    # doesn't match a known template. Lets the drawer render "this section
    # isn't data-gated" instead of an unexplained empty list.
    section_is_data_gated: bool
    # PR 58: the claim's position status (the history value for a retired
    # claim), when it was retired, and whether it is current (D7).
    position_status: str
    retired_at: datetime | None
    current: bool
    # PR 62 (D6): the people the claim cites or names, each judged now; whether
    # its words were checked against one person's record (record_checked);
    # and, for a factual claim, the words nothing backed. A record-grounded
    # claim has no evidence under it, so the drawer shows the people instead.
    people: list[TracePerson]
    record_checked: bool
    unbacked_words: list[str]


async def _trace_people_in_uow(
    uow: UnitOfWork, team: TeamCheck, people_on_bid: dict[uuid.UUID, TeamPerson]
) -> list[TracePerson]:
    """The trace's people, in the check's order. A cited person with no match
    on the bid is named from the employee record when there is one."""
    missing = [item_id for item_id in team.people if item_id not in people_on_bid]
    names = await uow.knowledge.employee_names(missing)
    failing = dict(team.failing_people)
    named_only = set(team.named_only)
    people: list[TracePerson] = []
    for item_id in team.people:
        person = people_on_bid.get(item_id)
        people.append(
            TracePerson(
                knowledge_item_id=item_id,
                name=person.name if person is not None else names.get(item_id),
                current_title=person.title if person is not None else None,
                selected_roles=list(person.selected_roles) if person is not None else [],
                counts=item_id not in failing,
                reason=failing.get(item_id),
                cited=item_id not in named_only,
            )
        )
    return people


async def get_proposal_trace(claim_id: uuid.UUID, *, access: TextAccess) -> ProposalClaimTrace:
    """B9's own build-list wording, walked literally: claim -> evidence ->
    source, plus the requirement(s) and employee(s) the claim cites. Same
    per-evidence-link resolution shape as get_compliance_trace.

    Also answers the question B9's own citation-correctness measurement
    couldn't: for an unsupported claim, was evidence thin, or did evidence
    exist and simply go uncited? currently_in_scope_evidence re-runs
    _build_grounded_context for the claim's own section - the exact
    function the drafting node called - rather than a parallel guess at
    what "available" should mean.

    PR 53 (decision 0149): `access` is the caller's, required. Both lists
    are read in one batch through cited_sources.evidence_sources_in_uow,
    the builder the compliance trace uses: each excerpt by the caller's
    role (a resolved pricing finding's note only for a pricing role), each
    item judged now (plan items 89 and 91, through item_validity there).
    _build_grounded_context itself is drafting's and is not changed.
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

        cited_ids = [link_row.evidence_link_id for link_row in evidence_links]
        cited = set(cited_ids)

        template = next((t for t in SECTION_TEMPLATES if t.name == section.section_name), None)
        section_is_data_gated = template is not None and template.name != "Company Overview"
        in_scope_ids: list[uuid.UUID] = []
        if template is not None:
            facts = await _build_grounded_context(uow, section.tender_id, template)
            # In the facts' own order, each link once, so the list reads the
            # same on every request.
            in_scope_ids = list(
                dict.fromkeys(
                    f.evidence_link_id
                    for f in facts
                    if f.kind == "evidence"
                    and f.evidence_link_id is not None
                    and f.evidence_link_id not in cited
                )
            )

        sources = await evidence_sources_in_uow(uow, [*cited_ids, *in_scope_ids], access=access)
        # A link with no row (deleted since it was cited) is left out.
        evidence_entries = [sources[link_id] for link_id in cited_ids if link_id in sources]
        currently_in_scope_entries = [
            sources[link_id] for link_id in in_scope_ids if link_id in sources
        ]
        place = (await claim_places_in_uow(uow, [claim.id]))[claim.id]

        # PR 62 (D6): the same reads and check regrounding uses, so the trace
        # says what the next regrounding would.
        people_on_bid = await _team_people_in_uow(uow, section.tender_id)
        team = await _persisted_claim_team_check(
            uow, claim, people_on_bid, await _counting_evidence_for_claim(uow, claim)
        )
        people = await _trace_people_in_uow(uow, team, people_on_bid)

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
        position_status=claim.position_status,
        retired_at=claim.retired_at,
        current=place.current,
        people=people,
        # Grounding checks the words of a factual claim only, so a narrative
        # claim reads as not checked, with no unbacked words.
        record_checked=team.record_checked if claim.is_factual else False,
        unbacked_words=list(team.unbacked_words) if claim.is_factual else [],
    )


# ----------------------------------------------------------------------
# Reanalysis (B14): re-grounding an already-persisted claim
# ----------------------------------------------------------------------


@dataclass(frozen=True)
class RegroundingResult:
    status: str
    reason: str
    evidence_link_ids_considered: list[uuid.UUID]
    # PR 63: whether this call wrote a new grounding_status (and so bumped
    # the bid). The claim_regrounding job counts its own bumps from it.
    changed: bool = False


async def _counting_evidence_for_claim(uow: UnitOfWork, claim: ProposalClaim) -> list[EvidenceLink]:
    """The claim's cited evidence links that count now, filtered by
    _prepare_evidence_facts (the one definition of offerable evidence), in
    its order. Regrounding and, since PR 62, the trace's team check read it.
    PR 62: the links are read in one statement (get_evidence_links), so the
    trace's statement count does not grow with the cited links; before, one
    read per link."""
    linked_evidence = await uow.proposal.list_evidence_for_claim(claim.id)
    candidate_links = await uow.compliance.get_evidence_links(
        [link_row.evidence_link_id for link_row in linked_evidence]
    )
    still_valid = await _prepare_evidence_facts(
        uow, candidate_links, seen_evidence_ids=set(), start_index=1
    )
    by_id = {link.id: link for link in candidate_links}
    return [by_id[fact.evidence_link_id] for fact in still_valid if fact.evidence_link_id in by_id]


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
    counting_links = await _counting_evidence_for_claim(uow, claim)
    resolved_evidence_link_ids = [link.id for link in counting_links]

    compliance_status = await _compliance_status_by_requirement(uow, tender_id)
    team = (
        await _persisted_claim_team_check(
            uow, claim, await _team_people_in_uow(uow, tender_id), counting_links
        )
        if claim.is_factual
        else NO_PEOPLE
    )

    grounding = enforce_claim_grounding(
        claim, resolved_requirement_ids, resolved_evidence_link_ids, compliance_status, team=team
    )
    return grounding, resolved_evidence_link_ids


async def _persisted_claim_team_check(
    uow: UnitOfWork,
    claim: ProposalClaim,
    people_on_bid: dict[uuid.UUID, TeamPerson],
    counting_links: list[EvidenceLink],
) -> TeamCheck:
    """PR 62 (D2.8): the team check for a stored claim, now: its stored text,
    the people it is linked to (cited, or named when drafted), the bid's
    people as _team_people_in_uow reads them now (a rename, a deselection, an
    archive or an unverified profile all change the answer) and the excerpts
    of its cited evidence that counts now. Shared by regrounding and the
    trace."""
    linked = await uow.proposal.list_employees_for_claim(claim.id)
    return check_team_claim(
        claim.claim_text,
        cited=[link.employee_knowledge_item_id for link in linked],
        people_on_bid=people_on_bid,
        evidence_excerpts=await _stored_excerpts(uow, counting_links),
    )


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

    changed = claim.grounding_status != grounding.status
    if changed:
        await uow.proposal.update_proposal_claim(claim_id, grounding_status=grounding.status)
        await uow.tenders.bump_state_version(section.tender_id)

    return RegroundingResult(
        status=grounding.status,
        reason=grounding.reason,
        evidence_link_ids_considered=resolved_evidence_link_ids,
        changed=changed,
    )
