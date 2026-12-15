"""Golden output for xlsx-budget, following the xlsx skill."""
import csv
import sys

from openpyxl import Workbook
from openpyxl.formatting.rule import CellIsRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

src, out = sys.argv[1], sys.argv[2]
rows = list(csv.DictReader(open(src)))
months = ["jan", "feb", "mar", "apr", "may", "jun"]
MONEY = '"£"#,##0;[Red]-"£"#,##0'
HEADER, INPUT, BOLD = PatternFill("solid", fgColor="E8EDF2"), Font(name="Calibri", color="0000FF"), Font(name="Calibri", bold=True)

wb = Workbook()
ws = wb.active
ws.title = "Budget"
ws.append(["Category", *[m.title() for m in months], "Total", "Budget", "Variance", "% of budget"])
for i, r in enumerate(rows, start=2):
    ws.cell(i, 1, r["category"])
    for j, m in enumerate(months, start=2):
        c = ws.cell(i, j, float(r[m]))
        c.font, c.number_format = INPUT, MONEY
    ws.cell(i, 8, f"=SUM(B{i}:G{i})").number_format = MONEY
    b = ws.cell(i, 9, float(r["budget"]))
    b.font, b.number_format = INPUT, MONEY
    ws.cell(i, 10, f"=I{i}-H{i}").number_format = MONEY
    ws.cell(i, 11, f"=IF(I{i}=0,0,H{i}/I{i})").number_format = "0.0%"
last = len(rows) + 1
t = last + 1
ws.cell(t, 1, "Total").font = BOLD
for col in range(2, 11):
    L = get_column_letter(col)
    c = ws.cell(t, col, f"=SUM({L}2:{L}{last})")
    c.number_format, c.font = MONEY, BOLD
ws.cell(t, 11, f"=IF(I{t}=0,0,H{t}/I{t})").number_format = "0.0%"
for c in ws[1]:
    c.font, c.fill, c.border = BOLD, HEADER, Border(bottom=Side(style="thin", color="C9D2DC"))
    if c.column > 1:
        c.alignment = Alignment(horizontal="right")
ws.freeze_panes = "B2"
ws.page_setup.orientation = "landscape"
ws.page_setup.fitToWidth, ws.page_setup.fitToHeight = 1, 0
ws.sheet_properties.pageSetUpPr.fitToPage = True
ws.column_dimensions["A"].width = 16
for col in range(2, 12):
    ws.column_dimensions[get_column_letter(col)].width = 12
ws.conditional_formatting.add(f"J2:J{t}", CellIsRule(operator="lessThan", formula=["0"], fill=PatternFill("solid", fgColor="F8D7D7")))
ws.cell(t + 2, 1, "Blue cells are inputs. Variance = budget minus spend; negative (red) means over budget.").font = Font(name="Calibri", italic=True, color="5B6773")
wb.save(out)
