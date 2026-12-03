"""pricing_checks.workbook_total and sheet_currency (PR 50, item 66's B4,
decision 0146): the total a pricing read serves, and the currency beside it.

workbook_total and check_grand_total share line_total_factors, so the total
served and the total checked cannot read the lines differently;
check_grand_total keeps summing floats (its findings and fingerprints are
test_pricing_checks.py's), workbook_total sums the same numbers in Decimal.
"""

from decimal import Decimal
from pathlib import Path

from tenderos_backend.agents.commercial.parse_pricing_workbook import (
    ParsedPricingCell,
    parse_pricing_workbook,
)
from tenderos_backend.domain.services.pricing_checks import (
    LogicalRow,
    check_grand_total,
    group_rows,
    sheet_currency,
    workbook_total,
)

FIXTURES_DIR = Path(__file__).resolve().parent.parent.parent / "data" / "synthetic" / "tender_a"
SHEET = "Pricing"


def _cell(ref: str, role: str, value: float | None, formula: str | None = None, currency=None):
    return ParsedPricingCell(
        sheet_name=SHEET,
        cell_ref=ref,
        row_number=int(ref[1:]),
        role=role,
        description=None,
        raw_value=formula if formula else (None if value is None else str(value)),
        numeric_value=value,
        formula=formula,
        currency=currency,
    )


def _line(row: int, unit: float, quantity: float, *, literal: float | None = None, currency="INR"):
    """A line priced with the supported =B*C formula, or with a literal
    total when one is given."""
    formula = None if literal is not None else f"=B{row}*C{row}"
    return LogicalRow(
        row_number=row,
        description=f"Line {row}",
        unit_cost=_cell(f"B{row}", "unit_cost", unit, currency=currency),
        quantity=_cell(f"C{row}", "quantity", quantity, currency=currency),
        line_total=_cell(f"D{row}", "line_total", literal, formula, currency=currency),
        currency=None
        if currency is None
        else _cell(f"E{row}", "currency", None, currency=currency),
    )


def _sum(last_row: int) -> ParsedPricingCell:
    return _cell(f"D{last_row + 1}", "grand_total", None, f"=SUM(D2:D{last_row})")


def test_a_supported_sum_is_the_lines_added_exactly_in_decimal():
    # 0.1 + 0.2 is 0.30000000000000004 in floats; the served total is 0.3.
    rows = [_line(2, 0.1, 1), _line(3, 0.2, 1)]
    total = workbook_total(rows, _sum(3))
    assert total.value == Decimal("0.3")
    assert str(total.value) == "0.3"
    assert total.source == "sum_of_lines"


def test_lines_with_literal_totals_and_formulas_sum_together():
    rows = [_line(2, 1250.5, 4), _line(3, 999.99, 3, literal=2999.97), _line(4, 12.345, 100)]
    total = workbook_total(rows, _sum(4))
    assert total.value == Decimal("5002") + Decimal("2999.97") + Decimal("1234.5")
    assert total.source == "sum_of_lines"


def test_a_number_in_the_total_row_is_served_as_the_sheet_shows_it_even_when_wrong():
    rows = [_line(2, 100, 10), _line(3, 250, 4)]
    written = _cell("D4", "grand_total", 1800.75)
    total = workbook_total(rows, written)
    assert (total.value, total.source) == (Decimal("1800.75"), "cell")
    # The disagreement is check_grand_total's finding, not a hidden total.
    finding = check_grand_total(rows, written)
    assert finding is not None and finding.finding_type == "wrong_total"


def test_a_whole_number_has_no_trailing_point_zero():
    total = workbook_total([_line(2, 100, 10)], _cell("D3", "grand_total", 1000.0))
    assert str(total.value) == "1000"


def test_no_total_is_served_when_it_cannot_be_read():
    rows = [_line(2, 100, 10), _line(3, 250, 4)]
    assert workbook_total(rows, None).value is None, "no Total row"
    unsupported = _cell("D4", "grand_total", None, "=SUM(D2:D3)*1.18")
    assert workbook_total(rows, unsupported).value is None, "another formula"
    wrong_range = _cell("D4", "grand_total", None, "=SUM(D2:D2)")
    assert workbook_total(rows, wrong_range).value is None, "a range short of the lines"
    unresolvable = [*rows, _line(4, 50, 20, literal=None)]
    unresolvable[-1] = LogicalRow(
        row_number=4,
        description="Line 4",
        unit_cost=unresolvable[-1].unit_cost,
        quantity=unresolvable[-1].quantity,
        line_total=_cell("D4", "line_total", None, "=B4*C4*1.1"),
        currency=unresolvable[-1].currency,
    )
    total = workbook_total(unresolvable, _sum(4))
    assert (total.value, total.source) == (None, None), "a line that cannot be resolved"


def test_the_synthetic_workbooks():
    # Schedule 1: its Total row holds a literal (a seeded wrong total);
    # its lines are in USD and EUR. Schedule 2: a =SUM total over a line
    # with a missing cell and an unsupported formula, so no total.
    rows, grand_total = group_rows(
        parse_pricing_workbook((FIXTURES_DIR / "pricing_schedule_1.xlsx").read_bytes())
    )
    assert workbook_total(rows, grand_total).source == "cell"
    assert sheet_currency(rows) is None
    rows, grand_total = group_rows(
        parse_pricing_workbook((FIXTURES_DIR / "pricing_schedule_2.xlsx").read_bytes())
    )
    assert workbook_total(rows, grand_total).value is None
    assert sheet_currency(rows) == "USD"


def test_the_currency_is_the_one_every_line_carries():
    assert sheet_currency([_line(2, 1, 1), _line(3, 1, 1)]) == "INR"
    assert sheet_currency([_line(2, 1, 1, currency="USD"), _line(3, 1, 1)]) is None, (
        "two currencies"
    )
    assert sheet_currency([_line(2, 1, 1), _line(3, 1, 1, currency=None)]) is None, "a line without"
    assert sheet_currency([]) is None


def test_a_unit_word_in_the_currency_cell_is_still_just_its_currency():
    # "INR Lakhs" says the scale, but the unit is never read from a
    # workbook (decision 0146): the currency is the cell's text, and the
    # response's amount_unit stays null.
    rows = [_line(2, 1, 1, currency="INR Lakhs"), _line(3, 1, 1, currency="INR Lakhs")]
    assert sheet_currency(rows) == "INR Lakhs"
