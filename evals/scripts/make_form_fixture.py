#!/usr/bin/env python3
"""Makes evals/tasks/pdf-form/inputs/leave_form.pdf: a fillable leave request form. Deterministic."""
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.pdfgen import canvas

OUT = Path(__file__).resolve().parent.parent / "tasks/pdf-form/inputs/leave_form.pdf"

c = canvas.Canvas(str(OUT), pagesize=A4, invariant=1)
c.setTitle("Leave request form")
w, h = A4
c.setFont("Helvetica-Bold", 18)
c.drawString(50, h - 60, "Leave request")
c.setFont("Helvetica", 10)
c.setFillColor(HexColor("#5B6773"))
c.drawString(50, h - 78, "Fields marked * are required. Return to HR at least two weeks before your leave.")
c.setFillColor(HexColor("#1F2933"))
f = c.acroForm
y = h - 120
style = dict(borderColor=HexColor("#8896A5"), fillColor=HexColor("#F4F6F8"), textColor=HexColor("#1F2933"), forceBorder=True, fontSize=10)


def row(label, name, width=260, required=True):
    global y
    c.setFont("Helvetica", 11)
    c.drawString(50, y + 5, label + (" *" if required else ""))
    f.textfield(name=name, tooltip=label, x=210, y=y, width=width, height=20, fieldFlags="required" if required else "", **style)
    y -= 36


row("Employee name", "employee_name")
row("Employee number", "employee_number", 140)
row("Team", "team", 200)
c.setFont("Helvetica", 11)
c.drawString(50, y + 5, "Type of leave *")
f.choice(name="leave_type", tooltip="Type of leave", value="Annual", options=["Annual", "Sick", "Parental", "Unpaid", "Other"], x=210, y=y, width=140, height=20, fieldFlags="combo required", **style)
y -= 36
row("First day of leave", "start_date", 140)
row("Last day of leave", "end_date", 140)
row("Working days", "working_days", 60)
c.drawString(50, y + 5, "Paid leave")
f.checkbox(name="paid", tooltip="Paid leave", x=210, y=y + 2, size=16, buttonStyle="check", fieldFlags="", borderColor=HexColor("#8896A5"), fillColor=HexColor("#F4F6F8"), forceBorder=True)
y -= 36
row("Manager", "manager", 200)
c.drawString(50, y + 5, "Manager has approved")
f.checkbox(name="manager_approved", tooltip="Manager has approved", x=210, y=y + 2, size=16, buttonStyle="check", fieldFlags="", borderColor=HexColor("#8896A5"), fillColor=HexColor("#F4F6F8"), forceBorder=True)
y -= 36
row("Cover arranged with", "cover", 200, required=False)
row("Notes", "notes", 300, required=False)
c.save()
print(OUT)
