"""Writes calculator-reference.json: Unit Calculator cases with the text the
calculator must show, worked out with Python's decimal module and not with the
calculator's code.

Regenerate after a deliberate change to the calculator's wording or rules:

    python3 tests/calculator_reference.py

The rules restated here: an entry longer than 40 characters, once trimmed, is
refused; commas group thousands before an optional decimal point; a single
comma without a point that cannot group thousands is a decimal comma, and one
that could ("1,234") is a decimal comma only in a decimal-comma locale (each
case runs in both) or after a zero whole part ("0,123"); a field holding a
comma says how it was read, in plain digits with a point; every typed and shown number is 0 or has a size from 10^-15 to 10^15; a shown number is the exact value rounded once to 12
significant digits, ties away from zero (ROUND_HALF_UP); it reads in plain
digits with comma groups from 10^-6 up to below 10^12, else as "d.ddd × 10ⁿ",
in parentheses where it is a strength after "×" or "÷" in a formula. A formula
says "=" only when its shown numbers give its shown answer, else "≈".
"""

import decimal
import json
import pathlib
import re

D = decimal.Decimal
# Every operation names its context; the default one traps rounding, so an
# implicit 28-digit step (abs, unary +/-, ** or / on Decimals) fails loudly.
decimal.getcontext().traps[decimal.Rounded] = True
EXACT = decimal.Context(prec=2000, rounding=decimal.ROUND_HALF_UP, Emin=-999999, Emax=999999)
SHOWN = decimal.Context(prec=12, rounding=decimal.ROUND_HALF_UP, Emin=-999999, Emax=999999)
LIMIT = D("1e15")
SMALLEST = D("1e-15")
SUPERSCRIPT = str.maketrans("-0123456789", "⁻⁰¹²³⁴⁵⁶⁷⁸⁹")
FAMILIES = {
    "volume": {"nL": -9, "µL": -6, "mL": -3, "L": 0},
    "mass": {"ng": -9, "µg": -6, "mg": -3, "g": 0, "kg": 3},
    "amount": {"nmol": -9, "µmol": -6, "mmol": -3, "mol": 0},
    "concentration": {"nM": -9, "µM": -6, "mM": -3, "M": 0},
}
EXPONENT = {unit: power for family in FAMILIES.values() for unit, power in family.items()}
GROUPED = re.compile(r"[+-]?(\d{1,3}(,\d{3})+|\d*)(\.\d*)?([eE][+-]?\d+)?", re.ASCII)
DECIMAL_COMMA = re.compile(r"([+-]?)(\d*),(\d*)([eE][+-]?\d+)?", re.ASCII)


def power(text):
    return "10" + str(text).translate(SUPERSCRIPT)


def number_text(text, decimal_comma):
    """Returns the entry as Python decimal text, or None when it is not a number."""
    grouped, comma = GROUPED.fullmatch(text), DECIMAL_COMMA.fullmatch(text)
    if comma and (not grouped or decimal_comma or not comma[2].strip("0")):
        sign, whole, fraction, exponent = comma.groups()
        return f"{sign}{whole or '0'}.{fraction or '0'}{exponent or ''}" if whole + fraction else None
    if grouped and re.search(r"\d", grouped[1] + (grouped[3] or ""), re.ASCII):
        return text.replace(",", "")
    return None


def field(text, decimal_comma=False):
    """Returns (Decimal or None, problem or None) for a typed field."""
    text = text.strip()
    if not text:
        return None, None
    if len(text) > 40:
        return None, "Too long: use at most 40 characters"
    number = number_text(text, decimal_comma)
    if number is None:
        return None, "Enter a number like 2.5 or 1e-3"
    value = EXACT.create_decimal(number)
    if value and value.copy_abs() > LIMIT:
        return None, "Too large: use at most " + power(15)
    if value and value.copy_abs() < SMALLEST:
        return None, "Too small: use at least " + power(-15)
    return value, None


def reading(text, decimal_comma=False):
    """Returns "Read as …" in plain digits for a field holding a comma that reads as a number, else None."""
    value = field(text, decimal_comma)[0]
    if "," not in text or value is None:
        return None
    return "Read as " + ("0" if not value else format(value.normalize(EXACT), "f"))


def shown(value):
    return SHOWN.plus(value)


def fmt(value):
    value = shown(value)
    if not value:
        return "0"
    value = value.normalize(SHOWN)
    order = value.adjusted()
    if order >= 12 or order < -6:
        digits = "".join(map(str, value.as_tuple().digits))
        mantissa = digits[0] + ("." + digits[1:] if len(digits) > 1 else "")
        return ("-" if value < 0 else "") + mantissa + " × " + power(order)
    return f"{value:,f}"


def convert(text, source, target, decimal_comma=False):
    value, problem = field(text, decimal_comma)
    if value is None:
        return {"problem": "Enter a number"}
    shift = EXPONENT[source] - EXPONENT[target]
    result = shown(EXACT.scaleb(value, shift))
    if result and result.copy_abs() > LIMIT:
        return {"problem": f"More than {power(15)} {target}. Choose a larger unit."}
    if result and result.copy_abs() < SMALLEST:
        return {"problem": f"Less than {power(-15)} {target}. Choose a smaller unit."}
    answer = f"{fmt(result)} {target}"
    if shift == 0:
        return {"result": answer, "formula": [f"{fmt(value)} {source} = {answer}", "Same unit, nothing to convert."]}
    size = abs(shift)
    factor = fmt(D(1).scaleb(size, EXACT)) if size <= 6 else power(size)
    larger, smaller = (source, target) if shift > 0 else (target, source)
    sign = "×" if shift > 0 else "÷"
    return {"result": answer, "formula": [f"{fmt(value)} {source} {sign} {factor} = {answer}", f"1 {larger} = {factor} {smaller}"]}


def dilution(stock, final, total, unit, decimal_comma=False):
    s, f, t = (field(text, decimal_comma)[0] for text in (stock, final, total))
    if s is None or f is None or t is None or min(s, f, t) <= 0:
        return {"problem": "Enter a stock strength, a final strength and a total volume above zero."}
    if f > s:
        return {"problem": f"A {fmt(s)}× stock cannot make a {fmt(f)}× solution. The final strength must be at most the stock strength."}
    part = SHOWN.divide(EXACT.multiply(t, f), s)
    diluent = SHOWN.divide(EXACT.multiply(t, EXACT.subtract(s, f)), s)
    for what, value in (("stock volume", part), ("diluent volume", diluent)):
        if value and value.copy_abs() < SMALLEST:
            return {"problem": f"The {what} would be less than {power(-15)} {unit}, outside the calculator's range."}
    S, F, T = shown(s), shown(f), shown(t)
    volumes = sorted(FAMILIES["volume"], key=lambda u: EXPONENT[u], reverse=True)
    best = next((u for u in volumes if shown(EXACT.scaleb(part, EXPONENT[unit] - EXPONENT[u])).copy_abs() >= 1), volumes[-1])
    stock_text = f"{fmt(EXACT.scaleb(part, EXPONENT[unit] - EXPONENT[best]))} {best}"
    first = "=" if SHOWN.divide(EXACT.multiply(T, F), S) == part else "≈"
    second = "=" if shown(EXACT.subtract(T, part)) == diluent else "≈"
    also = "" if best == unit else f" = {stock_text}"

    def operand(value):
        return f"({fmt(value)})" if "×" in fmt(value) else fmt(value)

    return {
        "result": f"= {stock_text} of {fmt(S)}× stock",
        "detail": f"plus {fmt(diluent)} {unit} diluent, for {fmt(T)} {unit} at {fmt(F)}×",
        "formula": [
            "stock volume = total volume × final ÷ stock",
            f"{fmt(T)} {unit} × {operand(F)} ÷ {operand(S)} {first} {fmt(part)} {unit}{also}",
            f"diluent = {fmt(T)} {unit} − {fmt(part)} {unit} {second} {fmt(diluent)} {unit}",
        ],
    }


FIELD_CASES = [
    "500", "1,000.5", ".5", "5.", "-0.75", "0", "0e-99999", "1e15", "-1e15", "1e-15", "1.000000000000001e15",
    "9.99999999999999e-16", "1e308", "1e-99999", "5e-324", "1.5.2", "٥", "1,5", "e5", "abc", "",
    "12,345,678", "1,000e3", "1,000,000", "1,000,000,000,000,000", "0,123,456", "0,25", "12,5", "1,50", "1,2345", "1234,5", "1,5e-3",
    " -0,25 ", "1,234", "12,345", "123,456", "-1,234", "1,000", "0,123", "00,123", "-0,123", ",5", "5,", "-,5e3", "12,5E-3",
    "1.234,5", "1,234.5", "1,2,3", "1,23,456", "1234,567", ",123", ",", "1,,5", "1.5,", "1,5.", "+1,5", "1,5e", "1٫5",
    "0,000000000000001", "0,0000000000000009", "1,000,000,000,000,001",
    "1." + "0" * 37 + "1", "1." + "0" * 38 + "1", "1000000000000000.00000000000000000000001", " " * 50 + "5", "1e-" + "9" * 310, "1e" + "9" * 310, "0." + "0" * 1000 + "1",
]
CONVERT_VALUES = ["1", "500", "2.5", "0.001234", "123456789", "-0.75", "0"]
CONVERT_EXTRA = [
    ("0.1", "mL", "µL"), ("0.30000000000000004", "L", "L"), ("1234567890123.5", "µL", "µL"),
    ("999999999999.5", "ng", "ng"), ("0.0000009999999999995", "M", "M"),
    ("1e15", "mL", "L"), ("1e15", "mL", "nL"), ("1e15", "ng", "kg"), ("1e15", "kg", "ng"),
    ("1e-15", "L", "nL"), ("1e-15", "nL", "L"), ("1e-15", "kg", "mg"), ("1e-9", "mL", "L"),
    ("1e308", "L", "nL"), ("1e-99999", "L", "nL"), ("5e-324", "L", "nL"), ("1.5.2", "mL", "L"),
    ("1e-" + "9" * 310, "mL", "L"), ("1." + "0" * 37 + "1", "L", "mL"),
    ("1.234567890125", "mL", "mL"), ("-1.234567890125", "L", "mL"), ("1.234567890135", "µg", "mg"),
    ("1,000", "mL", "L"), ("2,500", "µL", "mL"),
]
# Each runs with a point locale and a decimal-comma locale.
CONVERT_COMMA = [
    ("1,5", "mL", "µL"), ("1,234", "L", "mL"), ("123,456", "µg", "g"), ("0,001", "g", "g"), (",5", "µM", "nM"),
    ("1,234.5", "mL", "L"), ("1,2345678901234", "mL", "mL"), ("1,000e3", "nL", "mL"), ("1.234,5", "mL", "L"),
]
DILUTION_CASES = [
    ("50", "1", "500", "mL"), ("3", "1", "100", "µL"), ("10", "2", "25", "mL"), ("5", "5", "25", "mL"),
    ("1000", "1", "1", "L"), ("1000", "999.5", "1", "mL"), ("2", "1", "1.999999999999", "mL"),
    ("1000", "1", "0.5", "µL"), ("1", "1", "5000", "L"), ("100", "99.9999", "500", "mL"),
    ("1", "0.999999999999", "1", "mL"), ("3", "1", "1.0000000000049", "mL"), ("7", "2.5", "0.35", "L"),
    ("1e15", "1e-15", "1e-15", "nL"), ("1", "0.999999999999999", "1e-15", "nL"), ("1e15", "1e15", "1e15", "L"),
    ("1e308", "5e-16", "1e308", "L"), ("50", "100", "500", "mL"), ("50", "0", "500", "mL"), ("50", "1", "", "mL"),
    ("2", "1", "2.46913578025", "mL"), ("50", "1e-" + "9" * 310, "500", "mL"), ("1e-" + "9" * 310, "1", "500", "mL"),
]
DILUTION_COMMA = [
    ("50", "1", "12,5", "mL"), ("2,5", "0,5", "10", "mL"), ("1,000", "1", "1,500", "µL"), ("2,5", "1,234.5", "10", "mL"),
    ("50", "1,234", "500", "mL"), ("1,000", "2", "1,234", "mL"),
]


def main():
    cases = {
        "field": [{"value": v, "decimalComma": c, "problem": field(v, c)[1], "reading": reading(v, c)}
                  for v in FIELD_CASES for c in (False, True)],
        "convert": [
            {"value": v, "from": a, "to": b, **convert(v, a, b)}
            for family in FAMILIES.values() for a in family for b in family for v in CONVERT_VALUES
        ] + [{"value": v, "from": a, "to": b, **convert(v, a, b)} for v, a, b in CONVERT_EXTRA]
          + [{"value": v, "from": a, "to": b, "decimalComma": c, **convert(v, a, b, c)} for v, a, b in CONVERT_COMMA for c in (False, True)],
        "dilution": [{"stock": s, "final": f, "total": t, "unit": u, **dilution(s, f, t, u)} for s, f, t, u in DILUTION_CASES]
          + [{"stock": s, "final": f, "total": t, "unit": u, "decimalComma": c, **dilution(s, f, t, u, c)}
             for s, f, t, u in DILUTION_COMMA for c in (False, True)],
    }
    path = pathlib.Path(__file__).with_name("calculator-reference.json")
    path.write_text(json.dumps(cases, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
