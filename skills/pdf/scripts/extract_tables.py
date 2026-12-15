#!/usr/bin/env python3
"""Finds tables in a PDF and saves each as a CSV.

    python3 extract_tables.py IN.pdf [OUTDIR] [--pages 1-3] [--text]

Writes OUTDIR/<name>-p<page>-t<n>.csv (default OUTDIR: scratch/tables) and prints each table's size and
header row, so you can check them. --text uses text alignment instead of ruling lines, for tables
drawn without borders. Scanned PDFs (images of pages) have no text to extract.
"""
import csv
import os
import sys

import pdfplumber


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        sys.exit(2)
    src = args[0]
    outdir = args[1] if len(args) > 1 and not args[1][0].isdigit() else "scratch/tables"
    pages = None
    if "--pages" in sys.argv:
        spec = sys.argv[sys.argv.index("--pages") + 1]
        a, _, b = spec.partition("-")
        pages = range(int(a), int(b or a) + 1)
    settings = {"vertical_strategy": "text", "horizontal_strategy": "text"} if "--text" in sys.argv else {}
    os.makedirs(outdir, exist_ok=True)
    base = os.path.splitext(os.path.basename(src))[0]
    found = 0
    with pdfplumber.open(src) as pdf:
        if not any((p.extract_text() or "").strip() for p in pdf.pages[:3]):
            print("No text on the first pages: this looks like a scanned PDF (images only).")
        for no, page in enumerate(pdf.pages, start=1):
            if pages and no not in pages:
                continue
            for t, table in enumerate(page.extract_tables(settings), start=1):
                rows = [[(c or "").replace("\n", " ").strip() for c in row] for row in table if any(c for c in row)]
                if len(rows) < 2:
                    continue
                found += 1
                path = os.path.join(outdir, f"{base}-p{no}-t{t}.csv")
                with open(path, "w", newline="") as fh:
                    csv.writer(fh).writerows(rows)
                print(f"{path}: {len(rows)} rows x {max(len(r) for r in rows)} cols; header: {rows[0]}")
    if not found:
        print("No tables found." + ("" if "--text" in sys.argv else " Try --text for tables without ruling lines."))


if __name__ == "__main__":
    main()
