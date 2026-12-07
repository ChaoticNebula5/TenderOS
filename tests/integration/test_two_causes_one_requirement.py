"""PR 57b: one requirement, two causes, through the writers that start and
end them.

A requirement holds one source mark, whatever number of causes hold for
its source: its file is not a requirement source (not_a_source), has been
replaced (replaced), or no longer holds its text (text_gone). Each writer
settles the requirements it touches (settle_source_marks): a stored reason
that still holds is kept; one that no longer holds moves to another that
does, or clears when none does; a cause that began moves the mark to it
only when the row was clear. These four cases walk the writers through
these orders:

- (a) the reconcile retires the source; a kind change away and back; the
  reconcile brings the text back;
- (b) the kind change away first, then the text goes, then the kind comes
  back: the mark moves to text_gone, and clears when the text returns;
- (c1) the kind change away, a replace, the replacement removed, the kind
  back: not_a_source is kept throughout, then clears;
- (c2) the kind change away, a person's confirm (which clears the mark),
  a replace (a cause began on a clear row: replaced), the replacement
  removed (replaced ended; not_a_source holds).

The writers are the services the routes call (document_service,
requirement_service) and the real ingestion job, with the parser's output
substituted as test_chunk_reconcile.py does. The kind away is
bidder_document, not pricing_workbook, which a PDF cannot be given; both
are not_a_source, which is the cause under test.

After every step: the stored reason; source_marked_at kept while the row
stays marked (a move included) and null when clear; the readiness blocker
for the source's document with the same reason, or none. Every value is
fake.
"""

import uuid
from collections.abc import Awaitable, Callable

import pytest
import review_world
from document_versions import (
    chunks,
    drafts,
    install_parser,
    parsed_document,
    remove,
    replace,
)
from document_versions import parse as run_ingestion
from tenderos_backend.domain.services import (
    document_service,
    readiness_service,
    requirement_service,
)

pytestmark = pytest.mark.asyncio

NEEDS_REVIEW = "requirement_source_needs_review"


class _Bid:
    def __init__(self, monkeypatch) -> None:
        self.monkeypatch = monkeypatch

    async def start(self) -> None:
        self.world = await review_world.bid()
        self.parser = install_parser(self.monkeypatch)
        self.document = await parsed_document(self.world, uuid.uuid4().hex, kind="rfp")
        self.source = (await chunks(self.document))["B"].id
        self.requirement = await review_world.requirement(
            {**self.world, "chunk": self.source}, "The bidder shall hold a valid licence."
        )
        self.replacement: uuid.UUID | None = None
        self.marked_at = None

    async def kind(self, kind: str) -> None:
        changed = await document_service.set_document_kind(
            self.document, self.world["org"], self.world["actor"], kind, may_leave=lambda _: True
        )
        assert changed is not None and changed.doc_type == kind

    async def parse(self, names: str) -> None:
        self.parser["drafts"] = drafts(names)
        await run_ingestion(self.document)

    async def text_gone(self) -> None:
        await self.parse("ACDEF")

    async def text_back(self) -> None:
        await self.parse("ABCDEF")

    async def confirm(self) -> None:
        await requirement_service.patch_requirement(
            self.requirement, self.world["org"], self.world["actor"], action="confirm"
        )

    async def replace(self) -> None:
        new, is_new = await replace(self.world, self.document, uuid.uuid4().hex)
        assert is_new
        self.replacement = new.id

    async def remove_replacement(self) -> None:
        assert self.replacement is not None
        assert await remove(self.world, self.replacement) is True
        self.replacement = None

    async def check(self, step: str, expected: str | None) -> None:
        row = await review_world.stored(self.requirement)
        assert row.source_mark_reason == expected, step
        if expected is None:
            assert row.source_marked_at is None, step
        else:
            assert row.source_marked_at is not None, step
            if self.marked_at is not None:
                assert row.source_marked_at == self.marked_at, f"{step}: the time moved"
        self.marked_at = row.source_marked_at

        result = await readiness_service.evaluate_readiness(self.world["tender"])
        blockers = [
            (b["target_id"], b["reason"], b["facts"]["requirement_count"])
            for b in result.blockers
            if b["category"] == NEEDS_REVIEW
        ]
        assert blockers == ([] if expected is None else [(str(self.document), expected, 1)]), step


Step = tuple[str, Callable[[_Bid], Awaitable[None]], str | None]

CASES: dict[str, list[Step]] = {
    "a": [
        ("the text goes", _Bid.text_gone, "text_gone"),
        ("kind away", lambda b: b.kind("bidder_document"), "text_gone"),
        ("kind back", lambda b: b.kind("rfp"), "text_gone"),
        ("the text comes back", _Bid.text_back, None),
    ],
    "b": [
        ("kind away", lambda b: b.kind("bidder_document"), "not_a_source"),
        ("the text goes", _Bid.text_gone, "not_a_source"),
        ("kind back", lambda b: b.kind("rfp"), "text_gone"),
        ("the text comes back", _Bid.text_back, None),
    ],
    "c1": [
        ("kind away", lambda b: b.kind("bidder_document"), "not_a_source"),
        ("replace", _Bid.replace, "not_a_source"),
        ("remove the replacement", _Bid.remove_replacement, "not_a_source"),
        ("kind back", lambda b: b.kind("rfp"), None),
    ],
    "c2": [
        ("kind away", lambda b: b.kind("bidder_document"), "not_a_source"),
        ("a person confirms", _Bid.confirm, None),
        ("replace", _Bid.replace, "replaced"),
        ("remove the replacement", _Bid.remove_replacement, "not_a_source"),
    ],
}


@pytest.mark.parametrize("case", sorted(CASES))
async def test_two_causes_settle_to_the_one_that_holds(monkeypatch, case):
    bid = _Bid(monkeypatch)
    await bid.start()
    await bid.check("start", None)
    for step, act, expected in CASES[case]:
        await act(bid)
        await bid.check(f"({case}) {step}", expected)
