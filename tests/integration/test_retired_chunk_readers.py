"""PR 57b: every reader that lists or searches chunks skips a retired one.

A re-parse that no longer produces a paragraph retires its chunk instead of
deleting it (the reconcile). Each reader that gathers chunks to read, count
or search must then leave it out, or a retired paragraph would be extracted
again, block readiness as "not read", be read as an overlap neighbour, feed
a library import, or be found by retrieval. One document parsed into A to
F, then again into A to E: F is retired, numbered 5, next to E at 4.

- extraction's chunk list and its coverage;
- the neighbour lookup the overlap rule uses (F sits next to E);
- a document's parsed chunks (the library imports' read), unless the
  reconcile asks for retired ones too;
- the lexical search (on a library document: both searches are the
  organization's).

The vector search states the same condition, but a retired chunk has no
vector (migration 060's ck_document_chunk_retired_no_vector), so the search's
own "has a vector" condition already leaves it out; its test is the check
constraint's, in test_migration_060_document_versions.py.

A citation of a retired chunk is still served, with no_longer_in_file:
tests/integration/test_replace_flags_pointers.py.
"""

import uuid

import pytest
import review_world
from document_versions import TEXT, chunks, drafts, install_parser, parse, parsed_document
from tenderos_backend.db.unit_of_work import UnitOfWork
from tenderos_backend.domain.services import document_service

pytestmark = pytest.mark.asyncio


async def _retired_f(monkeypatch, world) -> tuple[uuid.UUID, dict]:
    current = install_parser(monkeypatch)
    document = await parsed_document(world, uuid.uuid4().hex)
    current["drafts"] = drafts("ABCDE")
    await parse(document)
    parts = await chunks(document)
    assert parts["F"].retired_at is not None and parts["F"].chunk_index == 5
    assert parts["E"].retired_at is None and parts["E"].chunk_index == 4
    return document, parts


async def test_extraction_and_its_coverage_skip_a_retired_chunk(monkeypatch):
    world = await review_world.bid()
    # review_world's own document holds one chunk that no extraction read.
    document, parts = await _retired_f(monkeypatch, world)

    async with UnitOfWork() as uow:
        listed = await uow.documents.list_chunks_for_tender(world["tender"], [document])
        coverage = await uow.documents.extraction_coverage_for_tender(world["tender"])

    assert [chunk.id for chunk in listed] == [parts[n].id for n in "ABCDE"]
    assert coverage[document] == (5, 5)


async def test_the_neighbour_lookup_skips_a_retired_chunk(monkeypatch):
    world = await review_world.bid()
    _, parts = await _retired_f(monkeypatch, world)

    async with UnitOfWork() as uow:
        neighbours = await uow.documents.list_adjacent_parsed_chunks(parts["E"])

    assert [chunk.id for chunk in neighbours] == [parts["D"].id]


async def test_a_documents_parsed_chunks_skip_a_retired_one_unless_asked(monkeypatch):
    world = await review_world.bid()
    document, parts = await _retired_f(monkeypatch, world)

    async with UnitOfWork() as uow:
        live = await uow.documents.list_chunks_for_document(document)
        every = await uow.documents.list_chunks_for_document(document, include_retired=True)

    assert [chunk.id for chunk in live] == [parts[n].id for n in "ABCDE"]
    assert {chunk.id for chunk in every} == {parts[n].id for n in "ABCDEF"}


async def test_the_lexical_search_skips_a_retired_chunk(monkeypatch):
    world = await review_world.bid()
    current = install_parser(monkeypatch)
    library, _ = await document_service.create_document(
        tender_id=None,
        organization_id=world["org"],
        actor_user_id=world["actor"],
        filename="capability.pdf",
        content=uuid.uuid4().bytes,
        mime_type="application/pdf",
        side="company",
        doc_type="capability_statement",
    )
    await parse(library.id)
    async with UnitOfWork() as uow:
        found = await uow.documents.search_chunks_lexical_for_org(world["org"], "unopened", 10)
    assert [chunk.chunk_text for chunk, _ in found] == [TEXT["F"]], "the control finds F"

    current["drafts"] = drafts("ABCDE")
    await parse(library.id)

    async with UnitOfWork() as uow:
        found = await uow.documents.search_chunks_lexical_for_org(world["org"], "unopened", 10)
        vector = await uow.documents.search_chunks_vector_for_org(world["org"], [0.25] * 384, 10)
    assert found == []
    assert TEXT["F"] not in {chunk.chunk_text for chunk, _ in vector}
