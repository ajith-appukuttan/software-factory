---
name: xlsx
description: Make or edit Excel workbooks (.xlsx) with live formulas, clear inputs, number formats and native charts — budgets, models, trackers, cleaned data. Load before creating or changing any .xlsx.
---

# Excel workbooks (.xlsx)

## When to use

The deliverable is an `.xlsx`, or you're changing one the person gave you. For a plain data export a CSV
may be enough; use a workbook when there are calculations, several tables, formatting or charts.

## Tools

- `openpyxl` (Python) to build and edit. pandas is fine for preparing data, but write the workbook with
  openpyxl so you control formulas and formats.
- `python3 $SF_SKILLS/xlsx/scripts/recalc.py FILE` calculates every formula with LibreOffice and stores
  the results in the file (otherwise previews show empty cells). It lists any formula errors.
- `python3 $SF_SKILLS/xlsx/scripts/check_formulas.py FILE` finds typed-in totals, pasted values among
  formulas, missing number formats and more.
- `bash $SF_SKILLS/shared/render_check.sh FILE` renders the sheets to PNG for a look.

## The rule that matters most

**Anything derived is a formula.** Totals, growth, ratios, lookups: write `=SUM(C2:C13)`, never the
number you worked out in Python. The person must be able to change an input and see everything update.
Python may prepare *source* data; the workbook does the *calculation*.

## Steps

1. Get the data right first: load the person's files, clean them, check counts and totals in Python.
2. Plan the sheets: one idea per sheet. A model usually has **Assumptions** (inputs), **Model**
   (calculations), and maybe **Summary** (the answer, with a chart). A tracker has one table.
3. Build it in a script in `scratch/`:

```python
from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.chart import BarChart, LineChart, Reference
from openpyxl.utils import get_column_letter

HEADER = PatternFill("solid", fgColor="E8EDF2")
INPUT = Font(name="Calibri", color="0000FF")   # blue = a value the person can change (always name the font,
BOLD = Font(name="Calibri", bold=True)        # or bold cells fall back to a different one)
THIN = Border(bottom=Side(style="thin", color="C9D2DC"))
MONEY, PCT, COUNT = '"$"#,##0;[Red]-"$"#,##0', "0.0%", "#,##0"

wb = Workbook()
a = wb.active
a.title = "Assumptions"
a.append(["Input", "Value", "Note"])
rows = [("Price per seat", 40, MONEY, "From the pricing page"),
        ("Monthly growth", 0.05, PCT, "Last 6 months' average"),
        ("Starting seats", 1200, COUNT, "December 2026")]
for name, value, fmt, note in rows:
    a.append([name, value, note])
    a.cell(a.max_row, 2).number_format = fmt
    a.cell(a.max_row, 2).font = INPUT

m = wb.create_sheet("Model")
m.append(["Month", "Seats", "Revenue"])
for i in range(12):
    r = i + 2
    m.cell(r, 1, f"Month {i + 1}")
    m.cell(r, 2, "=Assumptions!$B$4" if i == 0 else f"=B{r - 1}*(1+Assumptions!$B$3)").number_format = COUNT
    m.cell(r, 3, f"=B{r}*Assumptions!$B$2").number_format = MONEY
m.append(["Total", None, "=SUM(C2:C13)"])
m.cell(m.max_row, 3).number_format = MONEY

for ws in (a, m):
    for c in ws[1]:
        c.font, c.fill, c.border = BOLD, HEADER, THIN
        if c.column > 1:
            c.alignment = Alignment(horizontal="right")   # headers line up with their numbers
    ws.freeze_panes = "A2"
    ws.page_setup.orientation = "landscape"               # prints on one page wide
    ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    for col in range(1, ws.max_column + 1):
        width = max(len(str(c.value or "")) for c in ws[get_column_letter(col)])
        ws.column_dimensions[get_column_letter(col)].width = min(max(10, width + 2), 50)
for c in m[m.max_row]:
    c.font = BOLD

chart = LineChart()
chart.title, chart.y_axis.title = "Revenue by month", "Revenue ($)"
chart.add_data(Reference(m, min_col=3, min_row=1, max_row=13), titles_from_data=True)
chart.set_categories(Reference(m, min_col=1, min_row=2, max_row=13))
chart.width, chart.height = 18, 9
m.add_chart(chart, "E2")

wb.save("outputs/revenue_model.xlsx")
```

4. `recalc.py`, then `check_formulas.py`, then `render_check.sh`. Fix, repeat. Then send the file.

## Style rules

- **Inputs** in one clearly marked place, in **blue** font; calculations in black. Label every input and
  give its source or unit.
- **Number formats on every number:** currency, `0.0%`, `#,##0`, dates as dates (`yyyy-mm-dd` or the
  person's format). Never leave money as `General`.
- **Header row** bold with a light fill, **frozen** (`freeze_panes = "A2"`); headers of number columns
  right-aligned like their numbers; column widths set so nothing shows `####` or is cut off.
- **Prints sensibly:** landscape and fit to one page wide for anything wider than ~6 columns.
- Absolute references (`$B$3`) for inputs used down a column. Prefer `SUM`, `SUMIFS`, `XLOOKUP`/`INDEX`
  `MATCH` over long `+` chains. No hard-coded numbers inside formulas (`=B2*1.05`): put the 5% in an input.
- **Charts are native** (`openpyxl.chart`), next to the data, with a title and axis titles. Pick the plain
  type: line for time, bar for comparison.
- Tables of records: one row per record, one column per field, no merged cells, no blank rows inside.
- Sheet names short and meaningful ("Assumptions", not "Sheet1").

## Changing a workbook the person gave you

Copy it to `outputs/` first and edit the copy with `load_workbook(path)` (not `data_only=True`, which
throws the formulas away on save). Keep their layout, styles and sheet names. openpyxl drops things it
doesn't understand (pivot tables, slicers, some charts); macros need `.xlsm` and `keep_vba=True`. If the
file has those, tell the person what may be lost, or make your change in a new sheet.

## Self-check

```bash
python3 $SF_SKILLS/xlsx/scripts/recalc.py outputs/revenue_model.xlsx
python3 $SF_SKILLS/xlsx/scripts/check_formulas.py outputs/revenue_model.xlsx
bash $SF_SKILLS/shared/render_check.sh outputs/revenue_model.xlsx 3
```

Fix every error and FAIL. Read the PNGs: headers visible, numbers formatted, nothing cut off, the chart
readable. Then check the numbers themselves: read back the key results with
`load_workbook(path, data_only=True)` and compare them with what you computed in Python. If they differ,
one of them is wrong; find out which.

## Common mistakes

- Pasting computed values instead of formulas (the most common, and the worst).
- Formulas pointing at the wrong row after inserting a header; check a few by hand.
- Percentages stored as 5 instead of 0.05.
- Opening with `data_only=True` and saving: every formula is gone.
- Forgetting `recalc.py`, so the file opens with empty cells in previews.
- Charts that refer to the header row as data, or with no axis titles.
