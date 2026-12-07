"""PR 57b: a pricing finding's identity on a later version of a workbook.

A finding's fingerprint is its identity on the bid: a re-validation that
meets the same fault on the same cells finds the stored finding, keeps its
state and asks for no new explanation. A corrected workbook (a replacement)
has the same cell names as the one it replaced, so without its document in
the identity, its same-cell fault would be met as the old finding, already
resolved. So:

- on a version 1 workbook the fingerprint is exactly today's value
  (the SHA-256 of the text written out below, taken with hashlib and not
  with the code's own helper), and no finding stored before PR 57b moves;
- when any sheet the draft names is on a later version, the workbook ids
  join the hashed text: the same fault on v1 and on v2 has two identities;
- a cross-sheet draft names two sheets; either on a later version is
  enough.
"""

import hashlib
import uuid

from tenderos_backend.core.hashing import sha256_hex
from tenderos_backend.domain.services.pricing_checks import (
    PricingFindingDraft,
    draft_sheet_ids,
    finding_fingerprint,
)

TENDER = "00000000-0000-0000-0000-000000000001"
SHEET_V1 = uuid.UUID(int=11)
SHEET_V2 = uuid.UUID(int=12)
DOCUMENT_V1 = str(uuid.UUID(int=21))
DOCUMENT_V2 = str(uuid.UUID(int=22))
SHEETS = {str(SHEET_V1): (DOCUMENT_V1, 1), str(SHEET_V2): (DOCUMENT_V2, 2)}


def _draft(sheet: uuid.UUID | None, **refs) -> PricingFindingDraft:
    return PricingFindingDraft(
        finding_type="wrong_total",
        cell_refs=["D4", "B4", "C4"],
        expected_value=20.0,
        actual_value=21.0,
        delta=1.0,
        note="The line total is not the unit cost times the quantity.",
        default_severity="major",
        pricing_document_id=sheet,
        **refs,
    )


def test_a_version_1_workbook_hashes_as_before():
    value = finding_fingerprint(TENDER, _draft(SHEET_V1), SHEETS)
    # Today's text, hashed here by hashlib: the bid, the finding's type and
    # its cells in order, and no word about the workbook.
    text = "00000000-0000-0000-0000-000000000001|wrong_total|B4,C4,D4"
    assert value == hashlib.sha256(text.encode()).hexdigest()
    # Without the sheets' documents (every caller before PR 57b), the same.
    assert finding_fingerprint(TENDER, _draft(SHEET_V1)) == value


def test_the_same_fault_on_a_later_version_is_another_finding():
    on_v1 = finding_fingerprint(TENDER, _draft(SHEET_V1), SHEETS)
    on_v2 = finding_fingerprint(TENDER, _draft(SHEET_V2), SHEETS)
    assert on_v1 != on_v2
    assert on_v2 == sha256_hex(f"{TENDER}|wrong_total|B4,C4,D4|{DOCUMENT_V2}".encode())


def test_a_cross_sheet_draft_on_a_later_version_takes_both_workbooks():
    cross = _draft(
        None,
        item_a_ref={"pricing_document_id": str(SHEET_V1), "cell_ref": "D4"},
        item_b_ref={"pricing_document_id": str(SHEET_V2), "cell_ref": "D4"},
    )
    assert draft_sheet_ids(cross) == {str(SHEET_V1), str(SHEET_V2)}
    both = ",".join(sorted([DOCUMENT_V1, DOCUMENT_V2]))
    assert finding_fingerprint(TENDER, cross, SHEETS) == sha256_hex(
        f"{TENDER}|wrong_total|B4,C4,D4|{both}".encode()
    )
    # Both on version 1: today's value.
    first_only = {str(SHEET_V1): (DOCUMENT_V1, 1), str(SHEET_V2): (DOCUMENT_V2, 1)}
    assert finding_fingerprint(TENDER, cross, first_only) == finding_fingerprint(TENDER, cross)
