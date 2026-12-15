#!/usr/bin/env python3
"""Checks a workbook for the mistakes that make spreadsheets wrong or hard to trust.

    python3 check_formulas.py FILE.xlsx [--json]

Run recalc.py first, so formula results are stored. Prints OK / WARN / FAIL lines; exit 1 on FAIL.
Checks: formula results with errors; formulas never calculated; numbers typed into a column of formulas
(a pasted value where a formula belongs); typed-in totals; numbers without a number format; long sheets
without a frozen header row.
"""
import json
import re
import sys

from openpyxl import load_workbook

ERRORS = {"#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A"}
TOTAL = re.compile(r"^\s*(grand\s+)?(sub)?total\b|^\s*sum\b", re.I)


def is_formula(v):
    return isinstance(v, str) and v.startswith("=")


def is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        sys.exit(2)
    path = args[0]
    results = []

    def add(status, name, detail=""):
        results.append({"status": status, "check": name, "detail": detail})

    wb = load_workbook(path)
    values = load_workbook(path, data_only=True)
    total_formulas = 0
    errors, uncalculated, pasted, typed_totals, unformatted, unfrozen = [], 0, [], [], 0, []

    for ws in wb.worksheets:
        vs = values[ws.title]
        cols = {}
        for row in ws.iter_rows():
            for c in row:
                if c.value is None:
                    continue
                cols.setdefault(c.column, []).append(c)
                if is_formula(c.value):
                    total_formulas += 1
                    v = vs[c.coordinate].value
                    if v is None:
                        uncalculated += 1
                    elif isinstance(v, str) and v in ERRORS:
                        errors.append(f"{ws.title}!{c.coordinate} {v} from {c.value}")
                if (is_number(c.value) or is_formula(c.value)) and c.number_format == "General" and not (is_number(c.value) and float(c.value).is_integer() and abs(c.value) < 3000):
                    unformatted += 1

        # A number with formulas directly above and below it in the same column was probably pasted.
        for col, cells in cols.items():
            by_row = {c.row: c for c in cells}
            for c in cells:
                if is_number(c.value):
                    above, below = by_row.get(c.row - 1), by_row.get(c.row + 1)
                    if above is not None and below is not None and is_formula(above.value) and is_formula(below.value):
                        pasted.append(f"{ws.title}!{c.coordinate}")

        # Rows labelled Total whose numbers are typed in.
        for row in ws.iter_rows():
            label = next((c.value for c in row if isinstance(c.value, str) and not is_formula(c.value)), None)
            if label and TOTAL.search(label):
                typed = [c.coordinate for c in row if is_number(c.value)]
                if typed:
                    typed_totals.append(f"{ws.title}!{','.join(typed[:4])}")

        if ws.max_row > 25 and ws.freeze_panes is None:
            unfrozen.append(ws.title)

    add("OK" if total_formulas else "WARN", "uses formulas", f"{total_formulas} formula cell(s)" if total_formulas else "no formulas: are derived numbers typed in?")
    add("FAIL" if errors else "OK", "no formula errors", "; ".join(errors[:10]) + (f" (+{len(errors) - 10} more)" if len(errors) > 10 else ""))
    add("WARN" if uncalculated else "OK", "results stored", f"{uncalculated} formula(s) have no stored result: run recalc.py" if uncalculated else "")
    add("WARN" if pasted else "OK", "no typed numbers among formulas", ", ".join(pasted[:10]))
    add("FAIL" if typed_totals else "OK", "totals are formulas", ", ".join(typed_totals[:10]))
    add("WARN" if unformatted else "OK", "numbers have a number format", f"{unformatted} cell(s) left as General" if unformatted else "")
    add("WARN" if unfrozen else "OK", "long sheets freeze their header row", ", ".join(unfrozen))

    if "--json" in sys.argv:
        print(json.dumps(results, indent=2))
    else:
        for r in results:
            print(f"{r['status']:4}  {r['check']}" + (f": {r['detail']}" if r["detail"] else ""))
    sys.exit(1 if any(r["status"] == "FAIL" for r in results) else 0)


if __name__ == "__main__":
    main()
