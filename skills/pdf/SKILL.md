---
name: pdf
description: Read, extract tables from, create, fill in, merge, split or rotate PDF files. Load before any work that reads or produces a PDF.
---

# PDF files

## When to use

The person gave you a PDF to read, extract from, fill in or rearrange, or the deliverable is a PDF.

## Tools

- `pdftotext -layout FILE -` (quick text, keeps columns) and `pdfplumber` (Python) for text with positions.
- `python3 $SF_SKILLS/pdf/scripts/extract_tables.py FILE` tables → CSV files.
- `python3 $SF_SKILLS/pdf/scripts/fill_form.py list|fill …` fillable forms.
- `python3 $SF_SKILLS/pdf/scripts/pages.py merge|split|pick|rotate …` page operations (pypdf).
- `reportlab` to draw a PDF from scratch; or build a `.docx` (load the `docx` skill) and convert it.
- `bash $SF_SKILLS/shared/render_check.sh FILE [PAGES]` pages to PNG, to look at.

## Reading

```bash
pdfinfo uploads/report.pdf                 # pages, size, whether it's encrypted
pdftotext -layout uploads/report.pdf scratch/report.txt
python3 $SF_SKILLS/pdf/scripts/extract_tables.py uploads/report.pdf scratch/tables
```

- Read long PDFs from the text file in parts, not all at once.
- Check extracted tables against the rendered page (`render_check.sh`, then Read the PNG): merged
  cells, wrapped lines and multi-page tables often come out wrong. Fix the CSV in Python before using it.
- Tables without ruling lines: add `--text`. A table split over pages: join the CSVs and drop repeated
  header rows.
- **Scanned PDFs** (pages are images; `pdftotext` returns nothing): there is no OCR here. Look at the pages
  with `render_check.sh` and Read, and tell the person if the text can't be extracted reliably.
- Quote numbers exactly as printed; note the page you took them from.

## Filling a form

```bash
python3 $SF_SKILLS/pdf/scripts/fill_form.py list uploads/form.pdf          # field names, types, options, required
# write scratch/values.json: {"full_name": "Dana Ortiz", "paid": true, "leave_type": "Sick"}
python3 $SF_SKILLS/pdf/scripts/fill_form.py fill uploads/form.pdf scratch/values.json outputs/form_filled.pdf
bash $SF_SKILLS/shared/render_check.sh outputs/form_filled.pdf 2
```

- Use the exact field names from `list`; checkboxes take `true`/`false`; choices take one of their options.
- The script says which required fields are still empty: fill them, or ask the person for the missing
  information rather than inventing it.
- `--flatten` makes the result non-editable; only do that if the person wants a final copy.
- **A form with no fields** (a flat, printed form): draw the answers onto the page. Make an overlay with
  reportlab at the right coordinates (measure them from `pdfplumber` word positions) and merge it with
  `page.merge_page(overlay_page)` in pypdf. Render and check the alignment.
- Never sign on the person's behalf or fill in identity numbers they haven't given you.

## Creating a PDF

For a document (report, letter, handout), build a `.docx` with the `docx` skill, then:

```bash
soffice --headless --convert-to pdf --outdir outputs outputs/report.docx
```

For something laid out by hand (a certificate, a label sheet, a one-page summary with exact positions),
use reportlab:

```python
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle
from reportlab.lib import colors

styles = getSampleStyleSheet()
doc = SimpleDocTemplate("outputs/summary.pdf", pagesize=A4, leftMargin=2*cm, rightMargin=2*cm, topMargin=2*cm, bottomMargin=2*cm,
                        title="Q3 summary")
table = Table([["Region", "Revenue"], ["UK", "$820k"], ["Germany", "$1.2M"]], colWidths=[8*cm, 4*cm])
table.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E8EDF2")),
                           ("ALIGN", (1, 0), (1, -1), "RIGHT"), ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#C9D2DC"))]))
doc.build([Paragraph("Q3 summary", styles["Title"]), Paragraph("Revenue grew 18%.", styles["BodyText"]), Spacer(1, 12), table])
```

Set the PDF's title (as above); it shows in viewers' title bars.

## Merging, splitting, rotating

```bash
python3 $SF_SKILLS/pdf/scripts/pages.py merge outputs/pack.pdf uploads/cover.pdf uploads/report.pdf:2-end
python3 $SF_SKILLS/pdf/scripts/pages.py split uploads/scans.pdf scratch/pages
python3 $SF_SKILLS/pdf/scripts/pages.py pick uploads/report.pdf "1,4-6" outputs/excerpt.pdf
python3 $SF_SKILLS/pdf/scripts/pages.py rotate uploads/scan.pdf 90 outputs/scan_rotated.pdf 3
```

Encrypted PDFs: `qpdf --decrypt --password=… in.pdf out.pdf`, only with a password the person gave you.

## Self-check

Render what you made (`render_check.sh`) and Read the PNGs: text where it belongs, nothing cut off,
the right pages in the right order and orientation. For extracted data, spot-check a few values against
the page image.

## Common mistakes

- Trusting extracted tables without looking at the page.
- Filling a field with a guess when the information is missing.
- Rebuilding a PDF by hand when merging or picking pages would keep the original quality.
- Changing the person's original: write results to `outputs/`.
