"""Every text the pack writes into a generated file goes through one Cleaner
(PR 61, D14).

- Characters XML cannot hold (the control characters openpyxl's
  ILLEGAL_CHARACTERS_RE matches) are stripped, for the .docx as for the
  .xlsx: both libraries refuse them, openpyxl with IllegalCharacterError.
  Each text that lost one is counted, and the about file gives the count.
- A spreadsheet cell holding text is always a string, never a formula:
  openpyxl stores a string starting with "=" as a formula unless the cell's
  data_type is set to "s" (probed 12 Dec). Text starting with "+", "-" or
  "@" is a string either way, and stays one. No apostrophe is added: it
  would change what a reader sees.

Counted on the development data on 12 Dec: no stored text starts with any
of those four characters, so this is a guard, not a fix.
"""

from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE, Cell


class Cleaner:
    """Cleans text for one build and counts what it changed."""

    def __init__(self) -> None:
        self.stripped = 0

    def text(self, value: str) -> str:
        cleaned = ILLEGAL_CHARACTERS_RE.sub("", value)
        if cleaned != value:
            self.stripped += 1
        return cleaned

    def write(self, cell: Cell, value: str | int | float | None) -> None:
        """Put one value in a cell: a number as a number, nothing as an
        empty cell, and text as a string."""
        if value is None:
            return
        if isinstance(value, bool):
            raise TypeError("a pack cell holds text or a number, not a flag")
        if isinstance(value, int | float):
            cell.value = value
            return
        cell.value = self.text(value)
        cell.data_type = "s"
