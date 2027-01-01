"""Every word the pack writes for a stored code (PR 61, section 3 of the plan).

The pack is read outside TenderOS, so no stored code ("fully_compliant",
"needs_review") reaches a file: each is written as a word from here. These
words are never in the basis (basis.py hashes stored values), so changing
one here changes the files and not their sign-off state (D6).

A code with no word here is written as "Other": the check constraints hold
each list today, and the tests hold every list against them.
"""

from datetime import date

from tenderos_backend.domain.readiness_wording import STATUS_WORDS

OTHER = "Other"

# Written out, not strftime's %b, which follows the process's locale.
_MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")

# Compliance answers. The first three are readiness's own words; the other
# three say more than readiness's short forms, for a reader with no screen.
COMPLIANCE: dict[str, str] = {
    "fully_compliant": STATUS_WORDS["fully_compliant"],
    "partially_compliant": STATUS_WORDS["partially_compliant"],
    "non_compliant": STATUS_WORDS["non_compliant"],
    "clarification_required": "Needs clarification",
    "evidence_unavailable": "No evidence found",
    "not_reviewed": "Not reviewed",
}
# B11's deviations: the answers that say the bid does not fully meet one.
DEVIATIONS = frozenset({"partially_compliant", "non_compliant"})
NOT_CHECKED = "Not checked"


def decided_by(decided_by: str, human_approved: bool) -> str:
    """Who gave the answer: the analysis alone, the analysis with a person's
    approval, or a person (a reviewer's override)."""
    if decided_by == "reviewer":
        return "A person"
    return "TenderOS, approved by a person" if human_approved else "TenderOS"


CATEGORY: dict[str, str] = {
    "technical": "Technical",
    "staffing": "Staffing",
    "experience": "Experience",
    "commercial": "Commercial",
    "eligibility": "Eligibility",
    "submission": "Submission",
    "legal": "Legal",
    "security": "Security",
    "other": "Other",
}

# requirements.source_mark_reason (domain/requirement_source.py).
SOURCE_MARK: dict[str, str] = {
    "replaced": "Source document replaced",
    "not_a_source": "Not from a source document",
    "text_gone": "Source text gone",
}
WORDING_CHANGED = "Wording changed after this answer"

AVAILABILITY: dict[str, str] = {
    "available": "Available",
    "partially_available": "Partly available",
    "unavailable": "Not available",
    "unknown": "Not known",
}

GROUNDING: dict[str, str] = {
    "grounded": "Supported by evidence",
    "unsupported": "Not supported",
    "needs_review": "Needs review",
    "not_required": "No evidence needed",
}

ITEM_STATUS: dict[str, str] = {
    "missing": "Missing",
    "present": "Present",
    "needs_review": "Needs review",
    "not_applicable": "Not applicable",
}

DOCUMENT_KIND: dict[str, str] = {
    "rfp": "Tender document",
    "amendment": "Amendment",
    "clarification": "Clarification",
    "annexure": "Annexure",
    "unclassified": "Not classified",
    "pricing_workbook": "Pricing workbook",
    "employee_master": "Employee list",
    "certification_documents": "Certifications",
    "resume": "Résumé",
    "capability_statement": "Capability statement",
    "bidder_document": "Bidder's document",
    "company_registration": "Registration",
    "company_certificate": "Company certificate",
    "company_policy": "Policy",
    "completion_certificate": "Completion certificate",
    "audited_accounts": "Audited accounts",
    "turnover_certificate": "Turnover certificate",
    "bank_guarantee": "Bank guarantee or bank letter",
    "tax_paper": "Tax paper",
    "company_unsorted": "Not sorted yet",
}

EVIDENCE_KIND: dict[str, str] = {
    "employee": "employee",
    "certification": "certification",
    "past_project": "past project",
    "capability": "capability",
    "company_document": "company document",
    "client_reference": "client reference",
    "partner": "partner",
    "document_excerpt": "document excerpt",
}

YES, NO = "Yes", "No"

# Missing values (section 3's "When missing" columns).
NOT_STATED = "Not stated"
NONE_STATED = "None stated"
NOT_RECORDED = "Not recorded"
NO_ONE_SELECTED = "No one selected"
NO_RESUME = "No résumé on file"
NONE_LINKED = "None linked"
NO_LOCATION = "No location recorded"
NO_EVIDENCE_LINKED = "No evidence linked"
NO_SOURCE = "No source recorded"
NO_DEVIATIONS = "No requirement is partly met or not met."
NO_ITEMS = "TenderOS found no required documents."

# Notes.
ARCHIVED = "Archived in the library"
ALSO_SELECTED = "Also selected for {role}"
NO_LONGER_IN_FILE = "(no longer in the file)"
OLDER_VERSION = "(an older version)"
MATCH_OLDER_VERSION = "Matched to an older version of a document; match it again"
MATCH_NOT_ON_BID = "Matched file is not one of this bid's documents; left out"

REQUIREMENT_SOURCE = "Requirement source"
COMPLIANCE_EVIDENCE = "Compliance evidence"


def word(words: dict[str, str], code: str | None) -> str:
    if code is None:
        return ""
    return words.get(code, OTHER)


def yes_no(value: bool) -> str:
    return YES if value else NO


def day_text(day: date) -> str:
    """A date as the pack writes it everywhere: 12 Dec 2026."""
    return f"{day.day} {_MONTHS[day.month - 1]} {day.year}"
