#!/usr/bin/env python3
"""Checks a .docx for the structural problems that make Word files look amateur.

    python3 check_docx.py FILE.docx [--json]

Prints one line per check: OK, WARN or FAIL, with details. Exit code 1 if anything FAILs.
Checks: real heading styles; no fake headings (bold Normal paragraphs); no empty paragraphs or
manual line breaks used for spacing; tables have a header row; page numbers in the footer;
body text size; leftover placeholder text.
"""
import json
import re
import sys
import zipfile
from collections import Counter

from docx import Document
from docx.oxml.ns import qn

PLACEHOLDERS = re.compile(r"\b(lorem ipsum|TODO|TBD|XXX|\[insert[^\]]*\]|\{\{[^}]+\}\})", re.I)


def heading_level(p):
    name = (p.style.name if p.style is not None else "") or ""
    if name == "Title":
        return 0
    m = re.match(r"Heading (\d)", name)
    return int(m.group(1)) if m else None


def check(path):
    results = []

    def add(status, name, detail=""):
        results.append({"status": status, "check": name, "detail": detail})

    try:
        doc = Document(path)
    except Exception as e:  # noqa: BLE001
        add("FAIL", "opens", f"not a valid .docx: {e}")
        return results
    add("OK", "opens")

    paras = doc.paragraphs
    levels = Counter(heading_level(p) for p in paras if heading_level(p) is not None)
    n_headings = sum(v for k, v in levels.items() if k and k > 0)
    detail = ", ".join(f"{'Title' if k == 0 else f'Heading {k}'}: {v}" for k, v in sorted(levels.items()))
    if n_headings == 0 and len(paras) > 15:
        add("FAIL", "uses heading styles", "no Heading 1/2/3 paragraphs in a document this long")
    else:
        add("OK", "uses heading styles", detail or "short document")

    # Skipped levels (Heading 1 then Heading 3) break the navigation pane outline.
    prev, skipped = 0, []
    for p in paras:
        lvl = heading_level(p)
        if lvl and lvl > prev + 1 and prev != 0:
            skipped.append(p.text[:40])
        if lvl:
            prev = lvl
    add("WARN" if skipped else "OK", "heading levels in order", "; ".join(skipped))

    fake = []
    for p in paras:
        t = p.text.strip()
        in_list = p._p.pPr is not None and p._p.pPr.numPr is not None
        text_runs = [r for r in p.runs if r.text.strip()]
        if heading_level(p) is None and not in_list and t and len(t) < 80 and not t.endswith((".", ":", ";", ",")) \
                and text_runs and all(r.bold for r in text_runs):
            fake.append(t)
    add("WARN" if fake else "OK", "no bold paragraphs posing as headings", "; ".join(fake[:5]))

    # Empty paragraphs between content are spacing done by hand.
    body = doc.element.body
    empties, run = 0, 0
    for el in body.iterchildren():
        if el.tag == qn("w:p"):
            has_text = bool("".join(el.itertext()).strip())
            page_break = any(br.get(qn("w:type")) == "page" for br in el.iter(qn("w:br")))
            has_object = el.find(".//" + qn("w:drawing")) is not None or page_break
            has_sect = el.find(qn("w:pPr") + "/" + qn("w:sectPr")) is not None
            if not has_text and not has_object and not has_sect:
                run += 1
                continue
        if run:
            empties += run
        run = 0
    add("WARN" if empties else "OK", "no empty paragraphs for spacing", f"{empties} empty paragraph(s)" if empties else "")

    xml = zipfile.ZipFile(path).read("word/document.xml").decode("utf8", "replace")
    breaks = len(re.findall(r"<w:br/>|<w:br w:type=\"textWrapping\"/>", xml))
    add("WARN" if breaks > 3 else "OK", "few manual line breaks", f"{breaks} line break(s)")

    tables = doc.tables
    no_header = 0
    for t in tables:
        first = t.rows[0]._tr if t.rows else None
        trpr = first.find(qn("w:trPr")) if first is not None else None
        if trpr is None or trpr.find(qn("w:tblHeader")) is None:
            no_header += 1
    if tables:
        add("WARN" if no_header else "OK", "tables have a header row", f"{no_header} of {len(tables)} without a repeating header row" if no_header else f"{len(tables)} table(s)")

    z = zipfile.ZipFile(path)
    footers = "".join(z.read(n).decode("utf8", "replace") for n in z.namelist() if re.match(r"word/footer\d*\.xml", n))
    headers = "".join(z.read(n).decode("utf8", "replace") for n in z.namelist() if re.match(r"word/header\d*\.xml", n))
    has_page = re.search(r"PAGE\b", footers + headers) is not None
    add("OK" if has_page else "WARN", "page numbers", "" if has_page else "no PAGE field in the header or footer")

    sizes = Counter()
    for p in paras:
        if heading_level(p) is None:
            for r in p.runs:
                if r.font.size and r.text.strip():
                    sizes[r.font.size.pt] += len(r.text)
    default = doc.styles["Normal"].font.size
    base = default.pt if default else None
    if base is None:  # set in the document defaults instead of the Normal style
        sz = doc.styles.element.find(f"{qn('w:docDefaults')}/{qn('w:rPrDefault')}/{qn('w:rPr')}/{qn('w:sz')}")
        base = int(sz.get(qn("w:val"))) / 2 if sz is not None else None
    odd = {s: n for s, n in sizes.items() if s < 9 or s > 14}
    if base and not 10 <= base <= 12:
        odd[base] = 1
    add("WARN" if odd else "OK", "body text size", f"body {base or 'Word default'} pt" + (f"; direct sizes {sorted(odd)}" if odd else ""))

    text = "\n".join(p.text for p in paras) + "\n" + "\n".join(c.text for t in tables for row in t.rows for c in row.cells)
    left = sorted(set(m.group(0) for m in PLACEHOLDERS.finditer(text)))
    add("FAIL" if left else "OK", "no placeholder text", ", ".join(left))
    return results


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    results = check(sys.argv[1])
    if "--json" in sys.argv:
        print(json.dumps(results, indent=2))
    else:
        for r in results:
            print(f"{r['status']:4}  {r['check']}" + (f": {r['detail']}" if r["detail"] else ""))
    sys.exit(1 if any(r["status"] == "FAIL" for r in results) else 0)


if __name__ == "__main__":
    main()
