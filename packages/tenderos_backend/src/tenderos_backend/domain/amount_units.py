"""PR 57: a pricing workbook's unit, and its total in rupees.

A workbook's header row cannot say whether its figures are rupees, lakhs or
crores, so a person says so (document_service.set_amount_unit) and the unit
is stored on the document. This module is the one place that knows what a
unit multiplies by, and the only code that multiplies a sheet's total: the
screen compares the result with the bid's estimated value and never
multiplies money itself.

Pure: no database, no I/O. The pricing sheets' read calls it per sheet.
"""

from decimal import Decimal, localcontext

# The bid's estimated value is in rupees (core/bid_facts.py), so a total is
# comparable with it only in this currency, as the workbook writes it. Any
# other spelling gives no figure, never a guessed one.
RUPEE_CURRENCY = "INR"

# How many rupees one of each unit is. Integers, so the multiplication can
# only move the decimal point and add zeros. The keys are the units the
# database allows (db.models.document.AMOUNT_UNITS); a unit test holds the
# two lists together.
RUPEES_PER_UNIT: dict[str, int] = {
    "rupees": 1,
    "lakhs": 100_000,
    "crores": 10_000_000,
}

# The longest factor's digit count: how many digits a multiplication can add.
_FACTOR_DIGITS = max(len(str(factor)) for factor in RUPEES_PER_UNIT.values())


def total_in_rupees(
    total: Decimal | None, currency: str | None, amount_unit: str | None
) -> Decimal | None:
    """A sheet's total multiplied out to rupees, exactly, or None when it
    cannot be said: no total, no unit set, a unit this code does not know,
    or a currency that is not INR.

    Exact for a total of any size: Decimal multiplication rounds to the
    context's precision (28 digits by default), so the precision is raised
    here, for this one multiplication, to the total's own digits plus the
    digits the factor can add.
    """
    if total is None or amount_unit is None or currency != RUPEE_CURRENCY:
        return None
    if not total.is_finite():
        return None
    factor = RUPEES_PER_UNIT.get(amount_unit)
    if factor is None:
        return None
    with localcontext() as context:
        context.prec = len(total.as_tuple().digits) + _FACTOR_DIGITS
        return total * factor
