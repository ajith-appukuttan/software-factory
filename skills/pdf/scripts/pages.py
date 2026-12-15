#!/usr/bin/env python3
"""Merges, splits, picks and rotates PDF pages.

    python3 pages.py merge OUT.pdf A.pdf B.pdf[:1-3,5] ...   join files (optionally only some pages)
    python3 pages.py split IN.pdf OUTDIR                     one PDF per page: OUTDIR/<name>-p1.pdf …
    python3 pages.py pick IN.pdf "2-4,7" OUT.pdf             keep only these pages, in this order
    python3 pages.py rotate IN.pdf 90 OUT.pdf [PAGES]         rotate clockwise (all pages, or "1,3-4")

Pages are 1-based; ranges like 3-5; "end" means the last page (e.g. 5-end).
"""
import os
import sys

from pypdf import PdfReader, PdfWriter


def page_list(spec, n):
    if not spec:
        return list(range(n))
    out = []
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            a, b = part.split("-", 1)
            a, b = int(a), n if b == "end" else int(b)
        else:
            a = b = n if part == "end" else int(part)
        if not (1 <= a <= b <= n):
            raise SystemExit(f"page range {part} is outside 1-{n}")
        out.extend(range(a - 1, b))
    return out


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(2)
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == "merge":
        out, w = args[0], PdfWriter()
        for item in args[1:]:
            path, _, spec = item.partition(":") if not os.path.exists(item) else (item, "", "")
            r = PdfReader(path)
            for i in page_list(spec, len(r.pages)):
                w.add_page(r.pages[i])
        w.write(out)
        print(f"{out}: {len(w.pages)} pages")
    elif cmd == "split":
        src, outdir = args
        os.makedirs(outdir, exist_ok=True)
        r = PdfReader(src)
        base = os.path.splitext(os.path.basename(src))[0]
        for i, p in enumerate(r.pages, start=1):
            w = PdfWriter()
            w.add_page(p)
            w.write(os.path.join(outdir, f"{base}-p{i}.pdf"))
        print(f"{len(r.pages)} files in {outdir}")
    elif cmd == "pick":
        src, spec, out = args
        r, w = PdfReader(src), PdfWriter()
        for i in page_list(spec, len(r.pages)):
            w.add_page(r.pages[i])
        w.write(out)
        print(f"{out}: {len(w.pages)} pages")
    elif cmd == "rotate":
        src, deg, out = args[:3]
        r, w = PdfReader(src), PdfWriter(clone_from=src)
        which = set(page_list(args[3] if len(args) > 3 else "", len(r.pages)))
        for i, p in enumerate(w.pages):
            if i in which:
                p.rotate(int(deg))
        w.write(out)
        print(f"{out}: rotated {len(which)} page(s) by {deg}°")
    else:
        print(__doc__)
        sys.exit(2)


if __name__ == "__main__":
    main()
