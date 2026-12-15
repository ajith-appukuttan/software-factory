#!/usr/bin/env python3
"""Calculates every formula in an .xlsx with LibreOffice and stores the results in the file.

    python3 recalc.py FILE.xlsx [--no-write]

openpyxl writes formulas without results, so until something calculates them, previews, Quick Look and
Python (data_only=True) see empty cells. This script:
  1. has LibreOffice (headless) open a copy and calculate it;
  2. writes each formula's result into the original file as its cached value. The formulas, styles,
     charts and everything else stay exactly as they were (LibreOffice's own copy is thrown away,
     because it rewrites some formulas);
  3. sets the workbook to recalculate when Excel opens it;
  4. prints the formula count and every cell whose result is an error (#DIV/0!, #REF!, #NAME?, …).

Exit code 1 if any formula results in an error. --no-write only reports.
"""
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

from lxml import etree
from openpyxl import load_workbook

NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
ERRORS = {"#NULL!", "#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#GETTING_DATA", "#SPILL!", "#CALC!"}


def calculate(path):
    """Returns {sheet name: {cell ref: value}} as calculated by LibreOffice."""
    tmp = tempfile.mkdtemp(prefix="recalc-")
    try:
        src = os.path.join(tmp, "in.xlsx")
        shutil.copy(path, src)
        out = os.path.join(tmp, "out")
        cmd = ["soffice", f"-env:UserInstallation=file://{tmp}/profile", "--headless", "--calc",
               "--convert-to", "xlsx:Calc MS Excel 2007 XML", "--outdir", out, src]
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
        calc = os.path.join(out, "in.xlsx")
        if not os.path.exists(calc):
            raise SystemExit(f"LibreOffice could not calculate {path}: {r.stderr.strip() or r.stdout.strip()}")
        wb = load_workbook(calc, data_only=True)
        return {ws.title: {c.coordinate: c.value for row in ws.iter_rows() for c in row if c.value is not None} for ws in wb.worksheets}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def sheet_files(z):
    """{sheet name: path of its XML in the zip}."""
    wb = etree.fromstring(z.read("xl/workbook.xml"))
    rels = etree.fromstring(z.read("xl/_rels/workbook.xml.rels"))
    target = {r.get("Id"): r.get("Target") for r in rels.iter(f"{{{PKG_REL_NS}}}Relationship")}
    out = {}
    for s in wb.iter(f"{{{NS}}}sheet"):
        t = target[s.get(f"{{{REL_NS}}}id")]
        out[s.get("name")] = t.lstrip("/") if t.startswith("/") else "xl/" + t
    return out


def set_cached(c, value):
    """Puts value into cell element c as its cached result, with the matching type."""
    v = c.find(f"{{{NS}}}v")
    if v is None:
        v = etree.SubElement(c, f"{{{NS}}}v")
    if isinstance(value, bool):
        c.set("t", "b")
        v.text = "1" if value else "0"
    elif isinstance(value, (int, float)):
        c.attrib.pop("t", None)
        v.text = repr(float(value)) if isinstance(value, float) else str(value)
    elif isinstance(value, str) and value in ERRORS:
        c.set("t", "e")
        v.text = value
    elif value is None:
        c.remove(v)
        c.attrib.pop("t", None)
    else:
        c.set("t", "str")
        v.text = str(value)


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if not args:
        print(__doc__)
        sys.exit(2)
    path = args[0]
    write = "--no-write" not in sys.argv
    values = calculate(path)

    errors, count = [], 0
    with zipfile.ZipFile(path) as z:
        files = sheet_files(z)
        names = z.namelist()
        contents = {n: z.read(n) for n in names}
        infos = {n: z.getinfo(n) for n in names}

    for sheet, xml_path in files.items():
        root = etree.fromstring(contents[xml_path])
        calc = values.get(sheet, {})
        for c in root.iter(f"{{{NS}}}c"):
            f = c.find(f"{{{NS}}}f")
            if f is None:
                continue
            count += 1
            ref = c.get("r")
            val = calc.get(ref)
            if isinstance(val, str) and val in ERRORS:
                formula = f.text or "(shared formula)"
                errors.append(f"{sheet}!{ref}: {val} from ={formula}")
            set_cached(c, val)
        contents[xml_path] = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)

    # Ask Excel to recalculate on open as well.
    wb = etree.fromstring(contents["xl/workbook.xml"])
    calc_pr = wb.find(f"{{{NS}}}calcPr")
    if calc_pr is None:
        calc_pr = etree.SubElement(wb, f"{{{NS}}}calcPr")
    calc_pr.set("fullCalcOnLoad", "1")
    contents["xl/workbook.xml"] = etree.tostring(wb, xml_declaration=True, encoding="UTF-8", standalone=True)
    # A stale calculation chain can make Excel report the file as damaged.
    names = [n for n in names if n != "xl/calcChain.xml"]
    if "xl/calcChain.xml" in contents:
        ct = contents["[Content_Types].xml"].decode("utf8")
        contents["[Content_Types].xml"] = re.sub(r'<Override[^>]*PartName="/xl/calcChain.xml"[^>]*/>', "", ct).encode("utf8")
        rels = contents["xl/_rels/workbook.xml.rels"].decode("utf8")
        contents["xl/_rels/workbook.xml.rels"] = re.sub(r'<Relationship[^>]*Target="[^"]*calcChain.xml"[^>]*/>', "", rels).encode("utf8")

    if write:
        tmp = path + ".tmp"
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as out:
            for n in names:
                out.writestr(infos[n], contents[n], compress_type=zipfile.ZIP_DEFLATED)
        os.replace(tmp, path)

    print(f"{count} formula(s) calculated" + ("" if write else " (not written: --no-write)"))
    if errors:
        print(f"{len(errors)} error(s):")
        for e in errors:
            print("  " + e)
        sys.exit(1)
    print("no errors")


if __name__ == "__main__":
    main()
