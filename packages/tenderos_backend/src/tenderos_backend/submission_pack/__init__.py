"""The bid's submission pack (PR 61, item 66's B11).

- inputs: what the build reads, as plain frozen values.
- reader: reads those values in one REPEATABLE READ READ ONLY snapshot.
- basis: what the pack was built from, hashed per file, and its comparison
  with the sign-off's (the pack's state).
- text, names, words: one rule each for cell text, entry names and the
  words a stored code is written as.
- ooxml: fixed bytes for every generated file and for the zip.
- documents: the five generated files; about: the internal about file.
- build: the entries in their order, and the zip.

Nothing here calls a model or writes to the database; the operation's
service (domain/services/submission_pack_service.py) reads, copies the
files, uploads and publishes.
"""
