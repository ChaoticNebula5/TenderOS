"""PR 54 (decision 0150): readiness says exactly what it said before its
"not read by extraction" loop was switched onto extraction_state().

Written and passed BEFORE the rewrite, on the old if-chain, then left
untouched: the document blockers (in order, word for word), the three
document counts, and so the report's content hash, which is a pure function
of the blockers and counts (readiness_service.report_content_hash).

One bid holds a document in each state extraction_state() names, with the
amendment wording for each state that has it:

- not_parsed: one failed, one still queued (blocker 9 only);
- not_a_requirement_source: a parsed price sheet (counted, never blocked);
- no_text: a parsed amendment with no text (no amendment sentence);
- read: the RFP, fully read;
- partly_read: an annexure and an amendment, each with one part of two read;
- not_read: a notice and an amendment uploaded after the extraction.

The bid is built in tests/six_state_bid.py, which the document reads' test
(tests/route/test_document_extraction_state.py) uses too. The expectation
below is the one written against the old loop. Every value is fake.
"""

import uuid

import pytest
from six_state_bid import build_six_state_bid
from tenderos_backend.domain.services import readiness_service

pytestmark = pytest.mark.asyncio

_NEW_RUN = (
    "Start a new run on the Upload page to extract its requirements. If a run is still open, "
    "first cancel it there or request changes at its gate."
)
_AMENDMENT = " Then review the requirements it changes."


def _doc_blocker(category: str, document_id: uuid.UUID, message: str) -> dict:
    return {
        "category": category,
        "target_type": "document",
        "target_id": str(document_id),
        "message": message,
    }


async def test_readiness_says_what_it_said_for_a_document_in_each_state(monkeypatch):
    _org_id, tender_id, ids = await build_six_state_bid(monkeypatch)

    result = await readiness_service.evaluate_readiness(tender_id)

    not_parsed = [
        b for b in result.blockers if b["category"] == readiness_service.DOCUMENT_NOT_PARSED
    ]
    not_extracted = [
        b for b in result.blockers if b["category"] == readiness_service.DOCUMENT_NOT_EXTRACTED
    ]
    assert not_parsed == [
        _doc_blocker(
            "document_not_parsed",
            ids["failed"],
            "Document 'scan.pdf' failed to parse. Retry it on the Upload page.",
        ),
        _doc_blocker(
            "document_not_parsed",
            ids["queued"],
            "Document 'late.pdf' has not finished processing (status: queued).",
        ),
    ]
    assert not_extracted == [
        _doc_blocker(
            "document_not_extracted",
            ids["partly_read"],
            "Document 'annexure_a.docx' changed after the last requirement extraction "
            "(1 of 2 parts not read). " + _NEW_RUN,
        ),
        _doc_blocker(
            "document_not_extracted",
            ids["partly_read_amendment"],
            "Document 'amendment_1.docx' changed after the last requirement extraction "
            "(1 of 2 parts not read). " + _NEW_RUN + _AMENDMENT,
        ),
        _doc_blocker(
            "document_not_extracted",
            ids["not_read"],
            "Document 'notice.docx' has not been read by requirement extraction. " + _NEW_RUN,
        ),
        _doc_blocker(
            "document_not_extracted",
            ids["not_read_amendment"],
            "Document 'amendment_2.docx' has not been read by requirement extraction. "
            + _NEW_RUN
            + _AMENDMENT,
        ),
        _doc_blocker(
            "document_not_extracted",
            ids["no_text"],
            "Document 'addendum_3.docx' has no readable text, so no requirements could be "
            "extracted from it. Check the file; a scan may not have been read.",
        ),
    ]
    assert result.counts["documents_not_parsed"] == 2
    assert result.counts["documents_not_extracted"] == 5
    assert result.counts["documents_skipped_by_kind"] == 1

    # The whole report, so the content hash is pinned and not only the
    # document part of it: the two other blockers this bare bid has, every
    # count, and the hash computed from the hand-written expectation
    # (report_content_hash sorts blockers itself, so their order is free).
    others = [
        {
            "category": "red_team_review_incomplete",
            "target_type": "tender",
            "target_id": str(tender_id),
            "message": "No red-team pass has been recorded for this bid. Run the red team.",
        },
        {
            "category": "stale_graph_projection",
            "target_type": "tender",
            "target_id": str(tender_id),
            "message": "Graph projection is stale.",
        },
    ]
    expected_counts = {
        "commercial_findings_open": 0,
        "compliance_decisions_awaiting_approval": 0,
        "compliance_decisions_predating_edit": 0,
        "compliance_decisions_reopened": 0,
        "critical_major_redteam_findings": 0,
        "documents_not_extracted": 5,
        "documents_not_parsed": 2,
        "documents_skipped_by_kind": 1,
        "mandatory_requirements_not_met": 0,
        "mandatory_requirements_unresolved": 0,
        "missing_submission_artefacts": 0,
        "open_clarifications": 0,
        "proposal_claims_needing_review": 0,
        "requirements_completed": 0,
        "requirements_lacking_valid_evidence": 0,
        "requirements_total": 0,
        "resource_gaps": 0,
        "selected_employees_removed": 0,
    }
    assert result.ready is False
    assert result.counts == expected_counts
    assert readiness_service.report_content_hash(
        result.ready, result.blockers, result.counts
    ) == readiness_service.report_content_hash(
        False, [*others, *not_parsed, *not_extracted], expected_counts
    )
