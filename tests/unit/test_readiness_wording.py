"""The words for each readiness blocker (domain/readiness_wording.py, PR 55,
decision 0151).

- One exact sentence per (category, reason): the table below is written by
  hand, and it must cover exactly what readiness_blockers.REASONS allows.
- No title or sentence shows a raw id, a code name or a status name, and
  none says "red team": the redesign calls it the final check.
- A code name the tables do not know (the model writes its own finding
  categories) reads as plain words, never as the raw value.
"""

import re
import uuid
from datetime import UTC, date, datetime
from pathlib import Path
from typing import get_args

import pytest
from tenderos_api.schemas.readiness import ReadinessBlocker
from tenderos_backend.core.document_kinds import NOT_REQUIREMENT_SOURCES
from tenderos_backend.db.models.commercial import PricingFinding
from tenderos_backend.domain import ingestion_failures
from tenderos_backend.domain import readiness_blockers as rb
from tenderos_backend.domain.readiness_blockers import blocker
from tenderos_backend.domain.readiness_wording import (
    FINDING_WORDS,
    KIND_WORDS,
    PRICING_WORDS,
    STATUS_WORDS,
    TITLES,
    UNKNOWN_FINDING,
    UNKNOWN_KIND,
    added_line,
    decision_line,
    render,
    when_ist,
)
from tenderos_backend.domain.services import graph_service, redteam_checks

_ID = uuid.UUID(int=1)
_REQ = {"requirement_code": "ELIG-001"}
_FILE = {"file_name": "Tender notice.pdf"}
_NEW_RUN = (
    "Start a new run on the Upload page to take them. If a run is still open, first cancel "
    "it there or request changes at its review."
)
_NOT_REFLECTED = "so compliance answers, approvals and the proposal's support may not reflect it."


def _b(category, target_type, reason=None, facts=None, labels=None):
    return blocker(category, target_type, _ID, reason=reason, facts=facts, labels=labels)


def _evidence(reason, items, expired_on=None):
    return _b(
        rb.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE,
        "compliance_entry",
        reason,
        {"status": "fully_compliant", "expired_on": expired_on},
        {**_REQ, "evidence": items},
    )


# (category, reason) -> (the blocker, its title, its sentence)
ROWS = {
    (rb.UNRESOLVED_MANDATORY_REQUIREMENT, "not_checked"): (
        _b(rb.UNRESOLVED_MANDATORY_REQUIREMENT, "requirement", "not_checked", labels=_REQ),
        "Mandatory requirement has no answer",
        "ELIG-001 is mandatory and has not been checked for compliance yet. Check it on the "
        "Requirements page, or start a new run.",
    ),
    (rb.UNRESOLVED_MANDATORY_REQUIREMENT, "not_reviewed"): (
        _b(rb.UNRESOLVED_MANDATORY_REQUIREMENT, "requirement", "not_reviewed", labels=_REQ),
        "Mandatory requirement has no answer",
        "ELIG-001 is mandatory and has no compliance answer yet. Decide it on the Compliance page.",
    ),
    (rb.UNRESOLVED_MANDATORY_REQUIREMENT, "needs_clarification"): (
        _b(rb.UNRESOLVED_MANDATORY_REQUIREMENT, "requirement", "needs_clarification", labels=_REQ),
        "Mandatory requirement has no answer",
        "ELIG-001 is mandatory and is waiting on a clarification. Decide it on the Compliance "
        "page when the answer is in.",
    ),
    (rb.UNRESOLVED_MANDATORY_REQUIREMENT, "no_evidence"): (
        _b(rb.UNRESOLVED_MANDATORY_REQUIREMENT, "requirement", "no_evidence", labels=_REQ),
        "Mandatory requirement has no answer",
        "ELIG-001 is mandatory and no evidence was found for it. Add evidence, or decide it on "
        "the Compliance page.",
    ),
    (rb.MANDATORY_REQUIREMENT_NOT_MET, None): (
        _b(
            rb.MANDATORY_REQUIREMENT_NOT_MET,
            "requirement",
            facts={"answered_by": "reviewer", "approved": True},
            labels=_REQ,
        ),
        "Mandatory requirement marked Not met",
        "ELIG-001 is mandatory and marked Not met. If that is wrong, change it on the "
        "Compliance page. To submit without meeting it, sign off with a waiver and give the "
        "reason.",
    ),
    (rb.COMPLIANCE_DECISION_PREDATES_EDIT, None): (
        _b(
            rb.COMPLIANCE_DECISION_PREDATES_EDIT,
            "compliance_entry",
            facts={
                "status": "fully_compliant",
                "requirement_changed_at": datetime(2026, 12, 1, tzinfo=UTC),
                "analysed_for_new_wording": False,
            },
            labels=_REQ,
        ),
        "Wording changed after its answer",
        "The wording of ELIG-001 changed after its compliance answer was given. Analyse it "
        "again, or check the answer against the new wording, then approve it or change it on "
        "the Compliance page.",
    ),
    (rb.REOPENED_COMPLIANCE_DECISION, None): (
        _b(
            rb.REOPENED_COMPLIANCE_DECISION,
            "compliance_entry",
            facts={"status": "fully_compliant", "automated_status": "non_compliant"},
            labels=_REQ,
        ),
        "Compliance answer reopened",
        "TenderOS now says Not met for ELIG-001; the reviewer's answer is Met. Approve the "
        "answer again or change it on the Compliance page.",
    ),
    (rb.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE, "none_valid"): (
        _evidence("none_valid", []),
        "Answer without valid evidence",
        "ELIG-001 is marked Met but has no verified, currently valid evidence.",
    ),
    (rb.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE, "expired"): (
        _evidence(
            "expired",
            [
                {"title": "ISO 27001 certificate", "expired_on": "2026-03-03"},
                {"title": "ISO 9001 certificate", "expired_on": None},
            ],
            [date(2026, 3, 3)],
        ),
        "Answer without valid evidence",
        "ELIG-001 is marked Met but its evidence 'ISO 27001 certificate' expired on 3 Mar 2026 "
        "and 'ISO 9001 certificate' expired.",
    ),
    (rb.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE, "unverified"): (
        _evidence("unverified", [{"title": "Asha Rao", "expired_on": None}]),
        "Answer without valid evidence",
        "ELIG-001 is marked Met but its evidence 'Asha Rao' is not verified.",
    ),
    (rb.COMPLIANT_DECISION_WITHOUT_VALID_EVIDENCE, "withdrawn"): (
        _evidence("withdrawn", [{"title": "Harbour dredging", "expired_on": None}]),
        "Answer without valid evidence",
        "ELIG-001 is marked Met but its evidence 'Harbour dredging' was withdrawn.",
    ),
    (rb.CRITICAL_REDTEAM_FINDING, None): (
        _b(
            rb.CRITICAL_REDTEAM_FINDING,
            "redteam_finding",
            labels={"finding_category": "deselected_fact_in_use"},
        ),
        "Critical problem open in the proposal",
        "Open problem: a deselected knowledge item that is still used. Resolve it on the "
        "Final check page.",
    ),
    (rb.MISSING_MANDATORY_SUBMISSION_ITEM, None): (
        _b(
            rb.MISSING_MANDATORY_SUBMISSION_ITEM,
            "submission_item",
            labels={"item_name": "Bid security"},
        ),
        "Required submission document missing",
        "'Bid security' is required and missing.",
    ),
    (rb.SUBMISSION_ITEM_NEEDS_REVIEW, "replaced"): (
        _b(
            rb.SUBMISSION_ITEM_NEEDS_REVIEW,
            "submission_item",
            "replaced",
            labels={"item_name": "Bid security"},
        ),
        "Required submission document needs another look",
        "The file chosen for 'Bid security' has a newer version. Choose its file again.",
    ),
    (rb.SUBMISSION_ITEM_NEEDS_REVIEW, "marked"): (
        _b(
            rb.SUBMISSION_ITEM_NEEDS_REVIEW,
            "submission_item",
            "marked",
            labels={"item_name": "Bid security"},
        ),
        "Required submission document needs another look",
        "'Bid security' is required and needs another look.",
    ),
    (rb.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM, None): (
        _b(
            rb.UNAPPROVED_REQUIRED_COMMERCIAL_ITEM,
            "pricing_finding",
            facts={"finding_type": "wrong_total", "severity": "critical"},
        ),
        "Serious pricing issue open",
        "A total that does not add up in the price workbook is not resolved.",
    ),
    (rb.ROLE_WITH_NO_SELECTED_CANDIDATE, None): (
        _b(
            rb.ROLE_WITH_NO_SELECTED_CANDIDATE,
            "role_requirement",
            labels={"role_name": "Project Manager"},
        ),
        "Role with nobody selected",
        "'Project Manager' has nobody selected.",
    ),
    (rb.SELECTED_EMPLOYEE_REMOVED, None): (
        _b(
            rb.SELECTED_EMPLOYEE_REMOVED,
            "role_match",
            facts={"employee_item_id": uuid.UUID(int=9)},
            labels={"role_name": "Project Manager", "person_name": "Ravi Menon"},
        ),
        "Selected person left the roster",
        "Ravi Menon, selected for 'Project Manager', has left the roster. Select someone else.",
    ),
    (rb.RED_TEAM_REVIEW_INCOMPLETE, "never_run"): (
        _b(rb.RED_TEAM_REVIEW_INCOMPLETE, "tender", "never_run"),
        "Final check not complete",
        "The final check has not run for this bid. Run the final check.",
    ),
    (rb.RED_TEAM_REVIEW_INCOMPLETE, "last_pass_failed"): (
        _b(rb.RED_TEAM_REVIEW_INCOMPLETE, "tender", "last_pass_failed"),
        "Final check not complete",
        "The last final check failed. Run the final check again.",
    ),
    (rb.RED_TEAM_REVIEW_INCOMPLETE, "graph_not_checked"): (
        _b(rb.RED_TEAM_REVIEW_INCOMPLETE, "tender", "graph_not_checked"),
        "Final check not complete",
        "The last final check could not read the links between requirements, evidence and the "
        "proposal. Run the final check again.",
    ),
    (rb.RED_TEAM_REVIEW_INCOMPLETE, "older_version"): (
        _b(rb.RED_TEAM_REVIEW_INCOMPLETE, "tender", "older_version", {"checked_version": 7}),
        "Final check not complete",
        "The bid changed after the last final check. Run the final check again.",
    ),
    (rb.DOCUMENT_NOT_PARSED, "no_documents"): (
        _b(rb.DOCUMENT_NOT_PARSED, "tender", "no_documents"),
        "Document not read",
        "The bid has no documents.",
    ),
    (rb.DOCUMENT_NOT_PARSED, "failed"): (
        _b(
            rb.DOCUMENT_NOT_PARSED,
            "document",
            "failed",
            {"parse_status": "failed", "failure_code": "FILE_PROTECTED"},
            _FILE,
        ),
        "Document not read",
        "'Tender notice.pdf' could not be read. The file is password-protected. Upload a copy "
        "without a password.",
    ),
    (rb.DOCUMENT_NOT_PARSED, "not_finished"): (
        _b(rb.DOCUMENT_NOT_PARSED, "document", "not_finished", {"parse_status": "queued"}, _FILE),
        "Document not read",
        "'Tender notice.pdf' has not been read yet. If this does not change, process the "
        "document again.",
    ),
    (rb.DOCUMENT_NOT_EXTRACTED, "no_text"): (
        _b(rb.DOCUMENT_NOT_EXTRACTED, "document", "no_text", {"amendment": False}, _FILE),
        "Requirements not taken from a document",
        "'Tender notice.pdf' has no readable text, so no requirements could be taken from it. "
        "Check the file; a scan may not have been read.",
    ),
    (rb.DOCUMENT_NOT_EXTRACTED, "not_read"): (
        _b(rb.DOCUMENT_NOT_EXTRACTED, "document", "not_read", {"amendment": False}, _FILE),
        "Requirements not taken from a document",
        f"Requirements have not been taken from 'Tender notice.pdf'. {_NEW_RUN}",
    ),
    (rb.DOCUMENT_NOT_EXTRACTED, "partly_read"): (
        _b(
            rb.DOCUMENT_NOT_EXTRACTED,
            "document",
            "partly_read",
            {"parts_unread": 4, "parts_total": 12, "amendment": True},
            _FILE,
        ),
        "Requirements not taken from a document",
        "'Tender notice.pdf' changed after requirements were taken: 4 of 12 parts have not "
        f"been read. {_NEW_RUN} Then review the requirements it changes.",
    ),
    (rb.REANALYSIS_NOT_APPLIED, "item_selected"): (
        _b(
            rb.REANALYSIS_NOT_APPLIED,
            "knowledge_item",
            "item_selected",
            labels={"item_title": "ISO 27001 certificate"},
        ),
        "Knowledge change not applied",
        f"The change to 'ISO 27001 certificate' was not applied to this bid, {_NOT_REFLECTED} "
        "It is selected for this bid. Apply the change again on the Knowledge selections page.",
    ),
    (rb.REANALYSIS_NOT_APPLIED, "item_deselected"): (
        _b(
            rb.REANALYSIS_NOT_APPLIED,
            "knowledge_item",
            "item_deselected",
            labels={"item_title": "Past project: harbour dredging"},
        ),
        "Knowledge change not applied",
        "The change to 'Past project: harbour dredging' was not applied to this bid, "
        f"{_NOT_REFLECTED} It is not selected for this bid. Apply the change again on the "
        "Knowledge selections page.",
    ),
    (rb.REANALYSIS_NOT_APPLIED, "item_gone"): (
        _b(rb.REANALYSIS_NOT_APPLIED, "knowledge_item", "item_gone", labels={"item_title": None}),
        "Knowledge change not applied",
        "A change to a knowledge item that no longer exists was not applied to this bid, "
        f"{_NOT_REFLECTED} It cannot be applied again. To go on, sign off with a waiver and "
        "give the reason.",
    ),
    # PR 57: requirements whose document is of a kind that is not read.
    # PR 57b: and the two reasons migration 060 made true.
    (rb.REQUIREMENT_SOURCE_NEEDS_REVIEW, "not_a_source"): (
        _b(
            rb.REQUIREMENT_SOURCE_NEEDS_REVIEW,
            "document",
            "not_a_source",
            {"requirement_count": 3, "document_kind": "pricing_workbook"},
            _FILE,
        ),
        "Requirements to check against their file",
        "TenderOS took 3 requirements from 'Tender notice.pdf', which is a pricing workbook. "
        "Requirements are not taken from that kind of file. Confirm, edit or set aside each one.",
    ),
    (rb.REQUIREMENT_SOURCE_NEEDS_REVIEW, "replaced"): (
        _b(
            rb.REQUIREMENT_SOURCE_NEEDS_REVIEW,
            "document",
            "replaced",
            {"requirement_count": 38, "document_kind": None},
            _FILE,
        ),
        "Requirements to check against their file",
        "TenderOS took 38 requirements from 'Tender notice.pdf', which has been replaced by a "
        "newer version. A new run keeps any it finds again in the newer version, word for "
        "word. Confirm, edit or set aside the others.",
    ),
    (rb.REQUIREMENT_SOURCE_NEEDS_REVIEW, "text_gone"): (
        _b(
            rb.REQUIREMENT_SOURCE_NEEDS_REVIEW,
            "document",
            "text_gone",
            {"requirement_count": 4, "document_kind": None},
            _FILE,
        ),
        "Requirements to check against their file",
        "TenderOS took 4 requirements from text it no longer finds in 'Tender notice.pdf'. "
        "Confirm, edit or set aside each one.",
    ),
    (rb.STALE_GRAPH_PROJECTION, "behind"): (
        _b(rb.STALE_GRAPH_PROJECTION, "tender", "behind"),
        "Links out of date",
        "The links between requirements, evidence and the proposal are behind the bid. A run "
        "rebuilds them, and so does opening a trace on the Graph page. Then check readiness "
        "again.",
    ),
    (rb.STALE_GRAPH_PROJECTION, "unreachable"): (
        _b(rb.STALE_GRAPH_PROJECTION, "tender", "unreachable"),
        "Links out of date",
        "The links between requirements, evidence and the proposal could not be checked: the "
        "graph store did not answer. Check readiness again.",
    ),
    # PR 63: not waivable, so the sentence names only its remedy.
    (rb.CLAIMS_NOT_REGROUNDED, "failed"): (
        _b(rb.CLAIMS_NOT_REGROUNDED, "tender", "failed"),
        "Claims not checked again",
        "A compliance answer changed, and the proposal's claims could not be checked against it "
        "again, so whether each is still supported is not known. Check them again on this page.",
    ),
}


def test_the_table_covers_exactly_what_can_be_stored():
    allowed = {(category, reason) for category, reasons in rb.REASONS.items() for reason in reasons}
    assert set(ROWS) == allowed
    # PR 57: one more category with one reason (31 and 15 before it).
    # PR 57b: two more reasons for it.
    # One more category with two reasons (35 and 17 before it).
    assert len(ROWS) == 37
    assert set(TITLES) == set(rb.REASONS), "a title per category"
    assert len(rb.REASONS) == 18


def test_the_api_answers_with_every_category_that_can_be_stored():
    """The response schema writes the categories out again. One missing there
    is a 500 on the report that holds it, so the two lists are held together
    here."""
    served = get_args(ReadinessBlocker.model_fields["category"].annotation)
    assert sorted(served) == sorted(rb.REASONS)


@pytest.mark.parametrize("key", sorted(ROWS, key=str), ids=lambda key: f"{key[0]}:{key[1]}")
def test_the_title_and_the_sentence(key):
    stored, title, sentence = ROWS[key]
    assert (stored["category"], stored["reason"]) == key
    assert render(stored) == (title, sentence)


def _predates_edit(**facts):
    return _b(
        rb.COMPLIANCE_DECISION_PREDATES_EDIT,
        "compliance_entry",
        facts={
            "status": "fully_compliant",
            "requirement_changed_at": datetime(2026, 12, 1, tzinfo=UTC),
            **facts,
        },
        labels=_REQ,
    )


def test_a_wording_change_reads_differently_once_the_new_wording_is_analysed():
    """PR 56 (D6): one (category, reason), two sentences, by the fact. Once
    TenderOS has analysed the wording the requirement has now, the person
    is told to approve or change that answer, not to analyse again."""
    analysed = render(_predates_edit(analysed_for_new_wording=True))
    not_analysed = render(_predates_edit(analysed_for_new_wording=False))
    assert analysed == (
        "Wording changed after its answer",
        "The wording of ELIG-001 changed, and TenderOS has analysed the new wording. Approve "
        "its answer on the Compliance page, or change it.",
    )
    assert not_analysed.message.startswith(
        "The wording of ELIG-001 changed after its compliance answer was given. Analyse it again"
    )
    # A blocker stored before the fact existed has none: not analysed.
    assert render(_predates_edit()) == not_analysed


# No raw id, code name or status name, and never "red team".

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_SNAKE = re.compile(r"[A-Za-z0-9]+_[A-Za-z0-9_]+")


def _code_names() -> set[str]:
    """Every code name a sentence could leak: the categories and reasons,
    the statuses, the finding categories and types, the failure codes, and
    every fact value used in the table above."""
    names = set(rb.REASONS) | {r for reasons in rb.REASONS.values() for r in reasons if r}
    names |= set(STATUS_WORDS) | set(FINDING_WORDS) | set(PRICING_WORDS)
    names |= set(ingestion_failures.CODES) | set(rb.DECISION_KINDS)
    for stored, _, _ in ROWS.values():
        names |= {v for v in stored["facts"].values() if isinstance(v, str)}
    return {name for name in names if "_" in name}


@pytest.mark.parametrize("key", sorted(ROWS, key=str), ids=lambda key: f"{key[0]}:{key[1]}")
def test_no_title_or_sentence_shows_an_id_a_code_or_a_status_name(key):
    stored, _, _ = ROWS[key]
    wording = render(stored)
    for text in wording:
        assert not _UUID.search(text), text
        assert not _SNAKE.search(text), text
        for name in _code_names():
            assert name not in text, (name, text)
        assert "red team" not in text.lower() and "red-team" not in text.lower(), text
        assert "{" not in text and "None" not in text, text
        assert str(_ID) not in text


@pytest.mark.parametrize("key", sorted(ROWS, key=str), ids=lambda key: f"{key[0]}:{key[1]}")
def test_a_blocker_with_no_labels_still_reads_as_a_sentence(key):
    # The row a label named can be gone (a requirement not in the live
    # list, an item deleted). The sentence then uses plain words, never an
    # id and never the word None.
    stored, _, _ = ROWS[key]
    message = render({**stored, "labels": {}}).message
    assert message and message.endswith(".")
    # A sentence opens with a capital letter, every one (PR 57b: the
    # source-mark sentences open with "TenderOS" again, so PR 57's one
    # exception is gone).
    assert message[0].isupper(), message
    assert not _UUID.search(message) and "None" not in message and "''" not in message


def test_the_statuses_are_the_redesigns_words():
    assert STATUS_WORDS == {
        "fully_compliant": "Met",
        "partially_compliant": "Partly met",
        "non_compliant": "Not met",
        "not_reviewed": "Not reviewed",
        "clarification_required": "Needs clarification",
        "evidence_unavailable": "No evidence",
    }


def _finding_sentence(category) -> str:
    return render(
        _b(rb.CRITICAL_REDTEAM_FINDING, "redteam_finding", labels={"finding_category": category})
    ).message


def test_every_finding_category_the_code_writes_has_words():
    # The deterministic checks' categories, read from their source, and the
    # graph's own.
    source = Path(redteam_checks.__file__).read_text(encoding="utf-8")
    written = set(re.findall(r'finding_category="([a-z_]+)"', source))
    written.add(redteam_checks.ARCHIVED_EMPLOYEE_SELECTED)
    written |= set(graph_service.GRAPH_CONTRADICTION_CATEGORIES)
    assert len(written) >= 9
    assert written <= set(FINDING_WORDS), written - set(FINDING_WORDS)
    for words in FINDING_WORDS.values():
        assert words == words.lower() or "'" in words, "lower case after the colon"
        assert words[0].islower()


@pytest.mark.parametrize("category", ["tone_too_casual", "Some Free Text", "", None, "x" * 300])
def test_a_category_the_model_invented_reads_as_plain_words(category):
    sentence = _finding_sentence(category)
    assert sentence == f"Open problem: {UNKNOWN_FINDING}. Resolve it on the Final check page."
    if category:
        assert category not in sentence


def test_every_pricing_finding_type_has_words():
    constraint = next(
        c
        for c in PricingFinding.__table_args__
        if getattr(c, "name", "") == "ck_pricing_finding_type"
    )
    allowed = set(re.findall(r"'([a-z_]+)'", str(constraint.sqltext)))
    assert len(allowed) == 8
    assert set(PRICING_WORDS) == allowed


def _source_sentence(count, kind, reason="not_a_source", labels=_FILE) -> str:
    return render(
        _b(
            rb.REQUIREMENT_SOURCE_NEEDS_REVIEW,
            "document",
            reason,
            {"requirement_count": count, "document_kind": kind},
            labels,
        )
    ).message


def test_every_kind_that_is_not_read_has_words():
    """PR 57: a kind is named in words, written out here. A kind added to
    the kinds that are not read fails until it has words."""
    assert set(KIND_WORDS) == set(NOT_REQUIREMENT_SOURCES)
    assert KIND_WORDS == {
        "pricing_workbook": "a pricing workbook",
        "resume": "a resume",
        "certification_documents": "a certificates file",
        "employee_master": "an employee file",
        "capability_statement": "a capability statement",
        "bidder_document": "one of your own documents",
        "company_registration": "a registration",
        "company_certificate": "a company certificate",
        "company_policy": "a policy",
        "completion_certificate": "a completion certificate",
        "audited_accounts": "a set of audited accounts",
        "turnover_certificate": "a turnover certificate",
        "bank_guarantee": "a bank guarantee or bank letter",
        "tax_paper": "a tax paper",
        "company_unsorted": "a company paper that is not sorted yet",
    }
    for kind, words in KIND_WORDS.items():
        sentence = _source_sentence(2, kind)
        assert sentence == (
            f"TenderOS took 2 requirements from 'Tender notice.pdf', which is {words}. "
            "Requirements are not taken from that kind of file. Confirm, edit or set aside "
            "each one."
        )
        assert not _SNAKE.search(sentence), sentence


@pytest.mark.parametrize("kind", ["site_photographs", "a_kind_added_later", None])
def test_a_kind_the_code_does_not_know_reads_as_plain_words(kind):
    """Readiness sends None for a kind that is not a known one. A report
    stored with a code that has no words (a kind added later) still never
    shows the raw value. A value that is not a code at all cannot be stored:
    readiness_blockers.blocker refuses it."""
    sentence = _source_sentence(4, kind)
    assert sentence == (
        f"TenderOS took 4 requirements from 'Tender notice.pdf', which is {UNKNOWN_KIND}. "
        "Requirements are not taken from that kind of file. Confirm, edit or set aside each one."
    )
    if kind:
        assert kind not in sentence
    assert "None" not in sentence


def test_one_requirement_reads_in_the_singular():
    assert _source_sentence(1, "bidder_document") == (
        "TenderOS took 1 requirement from 'Tender notice.pdf', which is one of your own "
        "documents. Requirements are not taken from that kind of file. Confirm, edit or set "
        "it aside."
    )
    # PR 57b: the two new reasons, each in the singular.
    assert _source_sentence(1, None, "replaced") == (
        "TenderOS took 1 requirement from 'Tender notice.pdf', which has been replaced by a "
        "newer version. A new run keeps it if it finds it again in the newer version, word "
        "for word. Otherwise confirm, edit or set it aside."
    )
    assert _source_sentence(1, None, "text_gone") == (
        "TenderOS took 1 requirement from text it no longer finds in 'Tender notice.pdf'. "
        "Confirm, edit or set it aside."
    )
    # No word in either form says anything changed: a requirement can hold
    # the mark with nobody having changed a kind (migration 059's rows).
    for count in (1, 2):
        sentence = _source_sentence(count, "pricing_workbook").lower()
        for word in ("chang", "now", "no longer", "was a", "used to"):
            assert not re.search(rf"\b{word}", sentence), (word, sentence)


def test_a_failed_document_uses_its_failure_codes_own_sentence():
    for code in sorted(ingestion_failures.CODES):
        stored = _b(
            rb.DOCUMENT_NOT_PARSED,
            "document",
            "failed",
            {"parse_status": "failed", "failure_code": code},
            _FILE,
        )
        assert render(stored).message == (
            f"'Tender notice.pdf' could not be read. {ingestion_failures.MESSAGES[code]}"
        )
    no_code = _b(rb.DOCUMENT_NOT_PARSED, "document", "failed", {"parse_status": "failed"}, _FILE)
    assert render(no_code).message == (
        "'Tender notice.pdf' could not be read. Process the document again."
    )


def test_a_removed_person_with_no_name_at_hand():
    stored = _b(
        rb.SELECTED_EMPLOYEE_REMOVED,
        "role_match",
        facts={"employee_item_id": uuid.UUID(int=9)},
        labels={"role_name": "Project Manager", "person_name": None},
    )
    assert render(stored).message == (
        "The person selected for 'Project Manager' has left the roster. Select someone else."
    )


def test_a_blocker_stored_before_pr_55_keeps_its_sentence():
    old = {
        "category": "critical_redteam_finding",
        "target_type": "redteam_finding",
        "target_id": str(_ID),
        "message": "Unresolved critical red-team finding: deselected_fact_in_use.",
    }
    assert render(old) == (
        "Critical problem open in the proposal",
        "Unresolved critical red-team finding: deselected_fact_in_use.",
    )
    unknown = {**old, "category": "a_category_since_removed"}
    assert render(unknown).title == "Readiness blocker"


# Who and when.

_PERSON = uuid.UUID(int=77)
_AT = datetime(2026, 12, 3, 8, 35, tzinfo=UTC)  # 14:05 IST


def _decided(kind, **extra):
    return blocker(
        rb.MANDATORY_REQUIREMENT_NOT_MET,
        "requirement",
        _ID,
        facts={"answered_by": "reviewer", "approved": True},
        decision_kind=kind,
        **extra,
    )


def test_an_instant_is_written_in_ist():
    assert when_ist(_AT) == "3 Dec 2026, 14:05 IST"
    assert when_ist("2026-12-03T08:35:00+00:00") == "3 Dec 2026, 14:05 IST"
    # 20:00 UTC on the 31st is already the 1st in India.
    assert when_ist(datetime(2026, 12, 31, 20, 0, tzinfo=UTC)) == "1 Jan 2027, 01:30 IST"


@pytest.mark.parametrize(
    ("kind", "line"),
    [
        ("decided", "Decided by Asha Rao on 3 Dec 2026, 14:05 IST."),
        ("approved", "Approved by Asha Rao on 3 Dec 2026, 14:05 IST."),
        ("changed_wording", "Wording changed by Asha Rao on 3 Dec 2026, 14:05 IST."),
        ("selected", "Selected by Asha Rao on 3 Dec 2026, 14:05 IST."),
        ("deselected", "Deselected by Asha Rao on 3 Dec 2026, 14:05 IST."),
        ("marked_missing", "Marked missing by Asha Rao on 3 Dec 2026, 14:05 IST."),
    ],
)
def test_the_decision_line(kind, line):
    stored = _decided(kind, decided_by=_PERSON, decided_at=_AT)
    assert decision_line(stored, "Asha Rao") == line


def test_every_decision_kind_has_a_line():
    for kind in rb.DECISION_KINDS - {rb.ANALYSED}:
        stored = _decided(kind, decided_by=_PERSON, decided_at=_AT)
        assert decision_line(stored, "Asha Rao"), kind


def test_a_decision_by_an_account_that_is_gone_shows_no_id():
    stored = _decided("decided", decided_by=_PERSON, decided_at=_AT)
    line = decision_line(stored, None)
    assert line == "Decided on 3 Dec 2026, 14:05 IST."
    assert str(_PERSON) not in line


def test_tenderos_own_answer_names_tenderos():
    stored = _decided(rb.ANALYSED, analysed_at=_AT)
    assert decision_line(stored, None) == "Answered by TenderOS on 3 Dec 2026, 14:05 IST."


def test_no_decision_no_line():
    assert decision_line(_b(rb.STALE_GRAPH_PROJECTION, "tender", "behind"), None) is None
    assert added_line(_b(rb.STALE_GRAPH_PROJECTION, "tender", "behind"), None) is None


def test_the_added_line_is_not_a_decision():
    stored = blocker(
        rb.DOCUMENT_NOT_PARSED,
        "document",
        _ID,
        reason="not_finished",
        labels=_FILE,
        added_by=_PERSON,
        added_at=_AT,
    )
    assert added_line(stored, "Asha Rao") == "Added by Asha Rao on 3 Dec 2026, 14:05 IST."
    assert added_line(stored, None) == "Added on 3 Dec 2026, 14:05 IST."
    assert decision_line(stored, "Asha Rao") is None


@pytest.mark.parametrize("reason", ["replaced", "text_gone"])
def test_the_new_reasons_never_name_the_kind_and_read_without_a_file_name(reason):
    """PR 57b: replaced and text_gone are about the file's text and
    versions, not its kind, so no kind's words are in them whatever kind is
    stored; and with the file name gone the sentence still reads."""
    for kind in [*KIND_WORDS, None]:
        sentence = _source_sentence(2, kind, reason)
        for words in KIND_WORDS.values():
            assert words not in sentence, (kind, sentence)
    plain = _source_sentence(2, None, reason, labels={})
    assert plain.startswith("TenderOS took 2 requirements ") and "a document" in plain
