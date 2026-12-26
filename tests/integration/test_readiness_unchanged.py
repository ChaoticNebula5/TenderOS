"""PR 54 (decision 0150): readiness blocks exactly the documents it blocked
before its "not read by extraction" loop was switched onto
extraction_state(), in the same order and for the same causes.

Written and passed BEFORE that rewrite, on the old if-chain. PR 55
(decision 0151) changed what a report stores for a blocker: facts in place
of a sentence. So the expectation below moved from each blocker's old
sentence to its reason and facts, one for one; which documents block, their
order, the three document counts and every other count are as PR 54 pinned
them. (PR 55 added one count, requirements_not_checked.) The sentences a
person reads are pinned in tests/unit/test_readiness_wording.py.

One bid holds a document in each state extraction_state() names, with the
amendment flag for each state that has it:

- not_parsed: one failed, one still queued (blocker 9 only);
- not_a_requirement_source: a parsed price sheet (counted, never blocked);
- no_text: a parsed amendment with no text (never flagged as an amendment);
- read: the RFP, fully read;
- partly_read: an annexure and an amendment, each with one part of two read;
- not_read: a notice and an amendment uploaded after the extraction.

The bid is built in tests/six_state_bid.py, which the document reads' test
(tests/route/test_document_extraction_state.py) uses too. Every value is
fake.
"""

import uuid

import pytest
from readiness_facts import blockers_of
from six_state_bid import build_six_state_bid
from tenderos_backend.domain import readiness_blockers as rb
from tenderos_backend.domain.services import readiness_service

pytestmark = pytest.mark.asyncio


def _doc_blocker(
    category: str, document_id: uuid.UUID, reason: str, file_name: str, **facts
) -> dict:
    """A document blocker as the report stores it, written by hand with no
    uploader and no upload time: neither is part of a report's identity."""
    return rb.blocker(
        category,
        "document",
        document_id,
        reason=reason,
        facts=facts,
        labels={"file_name": file_name},
    )


def _identity(stored: dict) -> dict:
    """What the hash reads of a blocker, plus its labels."""
    return {key: stored[key] for key in (*rb.HASHED_KEYS, "labels")}


def _not_extracted(
    document_id: uuid.UUID, reason: str, file_name: str, *, amendment: bool, parts=(None, None)
) -> dict:
    unread, total = parts
    return _doc_blocker(
        "document_not_extracted",
        document_id,
        reason,
        file_name,
        parts_unread=unread,
        parts_total=total,
        amendment=amendment,
    )


async def test_readiness_says_what_it_said_for_a_document_in_each_state(monkeypatch):
    _org_id, tender_id, ids = await build_six_state_bid(monkeypatch)

    result = await readiness_service.evaluate_readiness(tender_id)

    not_parsed = blockers_of(result, readiness_service.DOCUMENT_NOT_PARSED)
    not_extracted = blockers_of(result, readiness_service.DOCUMENT_NOT_EXTRACTED)
    expected_not_parsed = [
        _doc_blocker(
            "document_not_parsed",
            ids["failed"],
            "failed",
            "scan.pdf",
            parse_status="failed",
            # This bid's failed document has no ingestion run, so no code.
            failure_code=None,
        ),
        _doc_blocker(
            "document_not_parsed",
            ids["queued"],
            "not_finished",
            "late.pdf",
            parse_status="queued",
            failure_code=None,
        ),
    ]
    expected_not_extracted = [
        _not_extracted(
            ids["partly_read"], "partly_read", "annexure_a.docx", amendment=False, parts=(1, 2)
        ),
        _not_extracted(
            ids["partly_read_amendment"],
            "partly_read",
            "amendment_1.docx",
            amendment=True,
            parts=(1, 2),
        ),
        _not_extracted(ids["not_read"], "not_read", "notice.docx", amendment=False),
        _not_extracted(ids["not_read_amendment"], "not_read", "amendment_2.docx", amendment=True),
        # An amendment with no text is not flagged: it has no requirements
        # to review.
        _not_extracted(ids["no_text"], "no_text", "addendum_3.docx", amendment=False),
    ]
    assert [_identity(b) for b in not_parsed] == [_identity(b) for b in expected_not_parsed]
    assert [_identity(b) for b in not_extracted] == [_identity(b) for b in expected_not_extracted]
    # Every document blocker says when its file was added; that time is the
    # document's own and is not compared here.
    assert all(b["added_at"] for b in [*not_parsed, *not_extracted])
    assert result.counts["documents_not_parsed"] == 2
    assert result.counts["documents_not_extracted"] == 5
    assert result.counts["documents_skipped_by_kind"] == 1

    # The whole report, so the content hash is pinned and not only the
    # document part of it: the two other blockers this bare bid has, every
    # count, and the hash computed from the hand-written expectation
    # (report_content_hash sorts blockers itself, so their order is free).
    # The hand-written blockers carry no uploader and no upload time, and the
    # stored ones do: the two hashes being equal is the end-to-end proof that
    # neither is content.
    others = [
        # The service always stores this fact, None unless the reason is
        # older_version; a missing key and a None are different content.
        rb.blocker(
            "red_team_review_incomplete",
            "tender",
            tender_id,
            reason="never_run",
            facts={"checked_version": None},
        ),
        rb.blocker("stale_graph_projection", "tender", tender_id, reason="behind"),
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
        # PR 58 (D9): a new count, 0 on this bid; like PR 57's, it moves the
        # content hash of every bid's next report (KNOWN_LIMITATIONS, PR 58).
        "proposal_claims_unchecked_since_edit": 0,
        "requirements_completed": 0,
        "requirements_lacking_valid_evidence": 0,
        "requirements_not_checked": 0,
        # PR 57: a new count, 0 on this bid. The counts are report content,
        # so this key moves the content hash of every bid's next report
        # (KNOWN_LIMITATIONS, PR 57); every other value here is as it was.
        "requirements_source_needs_review": 0,
        "requirements_total": 0,
        "resource_gaps": 0,
        "selected_employees_removed": 0,
        # A new count again, 0 on this bid: it too moves the content hash of
        # every bid's next report (KNOWN_LIMITATIONS).
        "submission_items_need_review": 0,
    }
    assert result.ready is False
    assert result.counts == expected_counts
    assert readiness_service.report_content_hash(
        result.ready, result.blockers, result.counts
    ) == readiness_service.report_content_hash(
        False, [*others, *expected_not_parsed, *expected_not_extracted], expected_counts
    )
